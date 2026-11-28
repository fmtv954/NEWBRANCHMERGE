import crypto from 'node:crypto';
import type { Router, Response } from 'express';
import { z } from 'zod';
import {
  applySurgicalSelectionPatch,
  applyTableCellMerge,
  computeTableCellThreeWayDiff,
  computeThreeWayDiff,
  computeUndoMerge,
  detectAnchorConflictOrRelocate,
  isUncensoredModel,
  parseMarkdownTableCells,
  parseMarkdownToCanonicalBlocks,
  placeMergeText,
} from '@librechat/workspace-core';
import type {
  ItemMergeBaseline,
  MergeResolutionDecision,
  PlacementStrategy,
  SelectionBlockRange,
} from '@librechat/workspace-core';
import { getWorkspacePrisma } from '@librechat/workspace-db';
import { executeUnifiedModelCall } from './llm-execution-service.js';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

function parsePriorBaselines(raw: unknown): Map<string, ItemMergeBaseline> {
  const map = new Map<string, ItemMergeBaseline>();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, ItemMergeBaseline>)) {
      if (v && typeof v === 'object') {
        map.set(k, v);
      }
    }
  }
  return map;
}

export function mountMergeAndArenaRoutes(router: Router, deps: LibreChatBridgeDeps): void {
  // 1. Preview 3-Way Block or Cell-Level Table Diff
  router.post('/merges/preview', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      branchId: z.string().optional(),
      mode: z.enum(['blocks', 'table_cells']).default('blocks'),
      blockId: z.string().default('tbl_0'),
      baseMarkdown: z.string().default(''),
      mainMarkdown: z.string().default(''),
      branchMarkdown: z.string(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid merge preview payload' });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      let priorBaselines = new Map<string, ItemMergeBaseline>();

      if (parsed.data.branchId) {
        const branch = await prisma.workspaceBranch.findFirst({
          where: { id: parsed.data.branchId, userId },
        });
        if (branch?.priorMergeBaselinesJson) {
          priorBaselines = parsePriorBaselines(branch.priorMergeBaselinesJson);
        }
      }

      if (parsed.data.mode === 'table_cells') {
        const tableDiff = computeTableCellThreeWayDiff({
          blockId: parsed.data.blockId,
          baseTableMarkdown: parsed.data.baseMarkdown || parsed.data.mainMarkdown,
          mainTableMarkdown: parsed.data.mainMarkdown,
          branchTableMarkdown: parsed.data.branchMarkdown,
        });
        if (!tableDiff) {
          res.status(400).json({ error: 'Inputs do not contain valid GFM Markdown tables' });
          return;
        }
        res.status(200).json({ diff: tableDiff });
        return;
      }

      const baseBlocks = parseMarkdownToCanonicalBlocks(parsed.data.baseMarkdown, {
        seedPrefix: 'merge',
      });
      const mainBlocks = parseMarkdownToCanonicalBlocks(parsed.data.mainMarkdown, {
        seedPrefix: 'merge',
      });
      const branchBlocks = parseMarkdownToCanonicalBlocks(parsed.data.branchMarkdown, {
        seedPrefix: 'merge',
      });

      const toEntities = (blocks: ReturnType<typeof parseMarkdownToCanonicalBlocks>) =>
        blocks.map((b, idx) => ({
          itemId: `slot_${idx}_${b.blockType}`,
          targetKind: 'block' as const,
          label: `${b.blockType.toUpperCase()} #${idx + 1}`,
          text: b.canonicalText,
        }));

      const diff = computeThreeWayDiff({
        baseEntities: baseBlocks.length > 0 ? toEntities(baseBlocks) : toEntities(mainBlocks),
        mainEntities: toEntities(mainBlocks),
        branchEntities: toEntities(branchBlocks),
        priorBaselines,
      });

      res.status(200).json({ diff });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /merges/preview error:', error);
      res.status(500).json({ error: 'Failed to compute merge preview' });
    }
  });

  // 2. Bring to Main Chat (chains cleanly onto LibreChat MongoDB active leaf parentMessageId!)
  router.post('/merges/main-chat', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      projectId: z.string().min(1),
      branchId: z.string().optional(),
      targetConversationId: z.string().min(1),
      activeLeafMessageId: z.string().optional(),
      mergedMarkdown: z.string().min(1),
      sourceEvidenceIds: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid main-chat merge payload' });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const { activeLeafMessageId, targetConversationId } = parsed.data;
      const [project, parentMessage] = await Promise.all([
        prisma.workspaceProject.findFirst({ where: { id: parsed.data.projectId, userId } }),
        activeLeafMessageId
          ? deps.getMessageById(userId, activeLeafMessageId)
          : deps
              .getMessagesByConversation(userId, targetConversationId)
              .then((messages) => messages.at(-1)),
      ]);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      if (!parentMessage || parentMessage.conversationId !== targetConversationId) {
        res.status(404).json({ error: 'Target chat message not found' });
        return;
      }
      if (parentMessage.isTemporary) {
        res.status(400).json({ error: 'Cannot merge into a temporary chat' });
        return;
      }
      const parentMessageId = parentMessage.messageId;

      const newMessageId = crypto.randomUUID();
      const formattedText = `**Merged from Side Branch**\n\n${parsed.data.mergedMarkdown.trim()}`;

      const savedMsg = await deps.saveBranchMergeMessage(userId, {
        messageId: newMessageId,
        conversationId: parsed.data.targetConversationId,
        parentMessageId,
        text: formattedText,
        isCreatedByUser: false,
        sender: 'Branch Merge',
        endpoint: 'agents',
      });
      if (!savedMsg) {
        res.status(500).json({ error: 'Failed to save merged message' });
        return;
      }

      const mergeRecord = await prisma.$transaction(async (tx) => {
        const rec = await tx.mergeRecord.create({
          data: {
            projectId: project.id,
            branchId: parsed.data.branchId ?? null,
            userId,
            mergeTarget: 'main_chat',
            targetConversationId: parsed.data.targetConversationId,
            targetMessageId: newMessageId,
            appliedItemsJson: [
              {
                itemId: newMessageId,
                previousMainText: null,
                resolvedText: formattedText,
                choice: 'use_branch',
              },
            ],
            previousSnapshotJson: {
              previousLeafMessageId: parentMessageId,
            },
          },
        });

        for (const evidenceId of parsed.data.sourceEvidenceIds) {
          await tx.evidenceLink.create({
            data: {
              evidenceItemId: evidenceId,
              messageId: newMessageId,
              relationship: 'supports',
              note: 'Carried over via Bring to Main Chat',
            },
          });
        }

        if (parsed.data.branchId) {
          await tx.workspaceBranch.updateMany({
            where: { id: parsed.data.branchId, userId },
            data: { status: 'merged' },
          });
        }

        return rec;
      });

      res.status(201).json({
        mergeRecord,
        savedMessage: savedMsg,
        newLeafMessageId: newMessageId,
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /merges/main-chat error:', error);
      res.status(500).json({ error: 'Failed to merge into Main Chat' });
    }
  });

  // 3. Place on Canvas / Cell-Level Table Merge onto Deliverable Canvas + Provenance Carry-Over
  router.post('/merges/canvas', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      projectId: z.string().min(1),
      canvasId: z.string().min(1),
      branchId: z.string().optional(),
      sourceMessageId: z.string().optional(),
      mergeMode: z.enum(['append_blocks', 'table_cell_merge']).default('append_blocks'),
      targetCanvasBlockId: z.string().optional(),
      baseTableMarkdown: z.string().optional(),
      branchMarkdown: z.string().min(1),
      resolutions: z
        .array(
          z.object({
            itemId: z.string(),
            choice: z.enum(['use_branch', 'keep_main', 'keep_both', 'edit_result', 'defer']),
            editedText: z.string().optional(),
          }),
        )
        .default([]),
      evidenceAttachments: z
        .array(
          z.object({
            evidenceItemId: z.string(),
            cellPath: z.string().optional(),
            inlineCitationId: z.string().optional(),
          }),
        )
        .default([]),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: 'Invalid canvas merge payload', details: parsed.error.flatten() });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const canvas = await prisma.canvasDocument.findFirst({
        where: { id: parsed.data.canvasId, projectId: parsed.data.projectId, userId },
        include: { blocks: { orderBy: { orderIndex: 'asc' } } },
      });
      if (!canvas) {
        res.status(404).json({ error: 'Canvas not found' });
        return;
      }

      // Mode A: Cell-level 3-way table merge (e.g. $29 -> $19 while preserving adjacent cells)
      if (parsed.data.mergeMode === 'table_cell_merge') {
        const targetBlock = parsed.data.targetCanvasBlockId
          ? canvas.blocks.find((b) => b.id === parsed.data.targetCanvasBlockId)
          : canvas.blocks.find((b) => b.blockType === 'table');

        if (!targetBlock) {
          res.status(404).json({ error: 'Target table block not found on Canvas' });
          return;
        }

        const baseMd = parsed.data.baseTableMarkdown ?? targetBlock.canonicalText;
        const diff = computeTableCellThreeWayDiff({
          blockId: targetBlock.stableBlockId,
          baseTableMarkdown: baseMd,
          mainTableMarkdown: targetBlock.canonicalText,
          branchTableMarkdown: parsed.data.branchMarkdown,
        });
        if (!diff) {
          res.status(400).json({ error: 'Unable to parse table cells for 3-way merge' });
          return;
        }

        const effectiveResolutions: MergeResolutionDecision[] =
          parsed.data.resolutions.length > 0
            ? parsed.data.resolutions
            : diff.items
                .filter((i) => i.diffKind === 'ready_to_apply')
                .map((i) => ({ itemId: i.itemId, choice: 'use_branch' as const }));

        const mergedResult = applyTableCellMerge({
          blockId: targetBlock.stableBlockId,
          baseTableMarkdown: baseMd,
          mainTableMarkdown: targetBlock.canonicalText,
          branchTableMarkdown: parsed.data.branchMarkdown,
          resolutions: effectiveResolutions,
        });

        if (!mergedResult) {
          res.status(400).json({ error: 'Table merge failed' });
          return;
        }

        const parsedCells = parseMarkdownTableCells(mergedResult.mergedTableMarkdown);

        const result = await prisma.$transaction(async (tx) => {
          const previousText = targetBlock.canonicalText;
          const previousCells = targetBlock.tableCellsJson;

          const updatedBlock = await tx.canvasBlock.update({
            where: { id: targetBlock.id },
            data: {
              canonicalText: mergedResult.mergedTableMarkdown,
              tableCellsJson: parsedCells
                ? { headers: parsedCells.headers, rows: parsedCells.rows }
                : undefined,
              sourceBranchId: parsed.data.branchId ?? targetBlock.sourceBranchId,
            },
          });

          const mergeRec = await tx.mergeRecord.create({
            data: {
              projectId: canvas.projectId,
              branchId: parsed.data.branchId ?? null,
              userId,
              mergeTarget: 'table_cells',
              targetCanvasId: canvas.id,
              appliedItemsJson: mergedResult.mergeOutput.appliedItems,
              previousSnapshotJson: {
                canvasBlockId: targetBlock.id,
                previousText,
                previousCells,
              },
            },
          });

          const revCount = await tx.canvasBlockRevision.count({
            where: { blockId: targetBlock.id },
          });
          await tx.canvasBlockRevision.create({
            data: {
              blockId: targetBlock.id,
              revisionNumber: revCount + 1,
              previousText,
              nextText: mergedResult.mergedTableMarkdown,
              actorUserId: userId,
              mergeRecordId: mergeRec.id,
            },
          });

          for (const att of parsed.data.evidenceAttachments) {
            await tx.evidenceLink.create({
              data: {
                evidenceItemId: att.evidenceItemId,
                canvasBlockId: targetBlock.id,
                cellPath: att.cellPath ?? null,
                inlineCitationId:
                  att.inlineCitationId ?? `cit_${crypto.randomBytes(4).toString('hex')}`,
                relationship: 'supports',
              },
            });
          }

          // Mark downstream DerivedDocument sections stale
          const derivedDocs = await tx.derivedDocument.findMany({
            where: { projectId: canvas.projectId },
          });
          const staleMarkedIds: string[] = [];
          for (const doc of derivedDocs) {
            const sections = Array.isArray(doc.sectionsJson)
              ? (doc.sectionsJson as Array<{ id?: string; upstreamBlockIds?: string[] }>)
              : [];
            const staleSet = new Set(doc.staleSectionIds);
            for (const sec of sections) {
              if (sec.id && sec.upstreamBlockIds?.includes(targetBlock.id)) {
                staleSet.add(sec.id);
                staleMarkedIds.push(sec.id);
              }
            }
            if (staleSet.size !== doc.staleSectionIds.length) {
              await tx.derivedDocument.update({
                where: { id: doc.id },
                data: { staleSectionIds: [...staleSet] },
              });
            }
          }

          await tx.canvasDocument.update({
            where: { id: canvas.id },
            data: { version: { increment: 1 } },
          });

          return { updatedBlock, mergeRec, staleMarkedIds };
        });

        res.status(200).json({
          mergedTableMarkdown: mergedResult.mergedTableMarkdown,
          block: result.updatedBlock,
          mergeRecord: result.mergeRec,
          staleSectionIds: result.staleMarkedIds,
        });
        return;
      }

      // Mode B: Append / Promote selected branch blocks onto Deliverable Canvas
      const parsedBlocks = parseMarkdownToCanonicalBlocks(parsed.data.branchMarkdown, {
        seedPrefix: `mrg_${Date.now().toString(36)}`,
      });
      const baseOrder = canvas.blocks.length;

      const appended = await prisma.$transaction(async (tx) => {
        const createdBlocks = [];
        for (let idx = 0; idx < parsedBlocks.length; idx++) {
          const blk = parsedBlocks[idx]!;
          const parsedTable =
            blk.blockType === 'table' ? parseMarkdownTableCells(blk.canonicalText) : null;
          const created = await tx.canvasBlock.create({
            data: {
              canvasId: canvas.id,
              stableBlockId: blk.stableBlockId,
              blockType: blk.blockType,
              orderIndex: baseOrder + idx,
              canonicalText: blk.canonicalText,
              ...(parsedTable
                ? { tableCellsJson: { headers: parsedTable.headers, rows: parsedTable.rows } }
                : {}),
              sourceBranchId: parsed.data.branchId ?? null,
              sourceMessageId: parsed.data.sourceMessageId ?? null,
            },
          });
          createdBlocks.push(created);
        }

        const mergeRec = await tx.mergeRecord.create({
          data: {
            projectId: canvas.projectId,
            branchId: parsed.data.branchId ?? null,
            userId,
            mergeTarget: 'canvas',
            targetCanvasId: canvas.id,
            appliedItemsJson: createdBlocks.map((b) => ({
              itemId: b.id,
              previousMainText: null,
              resolvedText: b.canonicalText,
              choice: 'use_branch',
            })),
            previousSnapshotJson: {
              createdBlockIds: createdBlocks.map((b) => b.id),
            },
          },
        });

        if (createdBlocks[0]) {
          for (const att of parsed.data.evidenceAttachments) {
            await tx.evidenceLink.create({
              data: {
                evidenceItemId: att.evidenceItemId,
                canvasBlockId: createdBlocks[0].id,
                cellPath: att.cellPath ?? null,
                inlineCitationId:
                  att.inlineCitationId ?? `cit_${crypto.randomBytes(4).toString('hex')}`,
                relationship: 'supports',
              },
            });
          }
        }

        await tx.canvasDocument.update({
          where: { id: canvas.id },
          data: { version: { increment: 1 } },
        });

        return { createdBlocks, mergeRec };
      });

      res.status(201).json({
        createdBlocks: appended.createdBlocks,
        mergeRecord: appended.mergeRec,
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /merges/canvas error:', error);
      res.status(500).json({ error: 'Failed to merge onto Canvas' });
    }
  });

  // 4. Replace Selected Material (Surgical UTF-16 grapheme-safe replacement on Message or Canvas Block)
  router.post(
    '/merges/replace-selection',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        projectId: z.string().min(1),
        branchId: z.string().optional(),
        targetKind: z.enum(['message', 'canvas_block']),
        targetId: z.string().min(1),
        utf16Start: z.number().int().nonnegative(),
        utf16End: z.number().int().nonnegative(),
        replacementText: z.string(),
        mode: z.enum(['use_branch', 'keep_main', 'keep_both', 'edit_result']).default('use_branch'),
        editedText: z.string().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid replace-selection payload' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;

        if (parsed.data.targetKind === 'canvas_block') {
          const block = await prisma.canvasBlock.findFirst({
            where: { id: parsed.data.targetId, canvas: { userId } },
          });
          if (!block) {
            res.status(404).json({ error: 'Canvas block not found' });
            return;
          }
          const nextText = applySurgicalSelectionPatch({
            originalText: block.canonicalText,
            utf16Start: parsed.data.utf16Start,
            utf16End: parsed.data.utf16End,
            replacementText: parsed.data.replacementText,
            mode: parsed.data.mode,
            editedText: parsed.data.editedText,
          });

          const result = await prisma.$transaction(async (tx) => {
            const updated = await tx.canvasBlock.update({
              where: { id: block.id },
              data: { canonicalText: nextText },
            });
            const mergeRec = await tx.mergeRecord.create({
              data: {
                projectId: parsed.data.projectId,
                branchId: parsed.data.branchId ?? null,
                userId,
                mergeTarget: 'replace_selection',
                targetCanvasId: block.canvasId,
                appliedItemsJson: [
                  {
                    itemId: block.id,
                    previousMainText: block.canonicalText,
                    previousMainArtifactId: null,
                    resolvedText: nextText,
                    resolvedArtifactId: null,
                    choice: parsed.data.mode,
                  },
                ],
                previousSnapshotJson: {
                  canvasBlockId: block.id,
                  previousText: block.canonicalText,
                },
              },
            });
            return { updated, mergeRec };
          });

          res.status(200).json({
            patchedText: nextText,
            block: result.updated,
            mergeRecord: result.mergeRec,
          });
          return;
        }

        const msg = await deps.getMessageById(userId, parsed.data.targetId);
        if (!msg) {
          res.status(404).json({ error: 'Target message not found' });
          return;
        }
        const originalText = msg.text ?? '';
        const nextText = applySurgicalSelectionPatch({
          originalText,
          utf16Start: parsed.data.utf16Start,
          utf16End: parsed.data.utf16End,
          replacementText: parsed.data.replacementText,
          mode: parsed.data.mode,
          editedText: parsed.data.editedText,
        });

        await deps.updateMessageText(userId, parsed.data.targetId, nextText);
        const mergeRecord = await prisma.mergeRecord.create({
          data: {
            projectId: parsed.data.projectId,
            branchId: parsed.data.branchId ?? null,
            userId,
            mergeTarget: 'replace_selection',
            targetMessageId: parsed.data.targetId,
            appliedItemsJson: [
              {
                itemId: parsed.data.targetId,
                previousMainText: originalText,
                previousMainArtifactId: null,
                resolvedText: nextText,
                resolvedArtifactId: null,
                choice: parsed.data.mode,
              },
            ],
            previousSnapshotJson: {
              messageId: parsed.data.targetId,
              previousText: originalText,
            },
          },
        });

        res.status(200).json({ patchedText: nextText, mergeRecord });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /merges/replace-selection error:', error);
        res.status(500).json({ error: 'Failed to replace selected material' });
      }
    },
  );

  // 5. Persistent Conflict-Safe Undo Merge
  router.post(
    '/merges/:mergeId/undo',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const mergeRec = await prisma.mergeRecord.findFirst({
          where: { id: String(req.params.mergeId), userId },
        });
        if (!mergeRec) {
          res.status(404).json({ error: 'Merge record not found' });
          return;
        }
        if (mergeRec.undoneAt) {
          res.status(409).json({ error: 'Merge has already been undone' });
          return;
        }

        const snapshot = (mergeRec.previousSnapshotJson ?? {}) as {
          canvasBlockId?: string;
          previousText?: string;
          previousCells?: unknown;
          createdBlockIds?: string[];
          messageId?: string;
        };

        if (mergeRec.mergeTarget === 'table_cells' && snapshot.canvasBlockId) {
          const block = await prisma.canvasBlock.findUnique({
            where: { id: snapshot.canvasBlockId },
          });
          if (!block) {
            res.status(404).json({ error: 'Target block no longer exists' });
            return;
          }
          const currentCells = parseMarkdownTableCells(block.canonicalText);
          const appliedItems = Array.isArray(mergeRec.appliedItemsJson)
            ? (mergeRec.appliedItemsJson as Array<{
                itemId: string;
                previousMainText: string | null;
                previousMainArtifactId: string | null;
                resolvedText: string | null;
                resolvedArtifactId: string | null;
                choice: 'use_branch';
              }>)
            : [];
          const currentEntities = (currentCells?.cells ?? []).map((c) => ({
            itemId: `${block.stableBlockId}:${c.cellPath}`,
            targetKind: 'table_cell' as const,
            label: c.headerLabel,
            text: c.value,
          }));
          const undoCheck = computeUndoMerge({
            appliedItems,
            currentMainEntities: currentEntities,
          });
          if (undoCheck.interveningConflicts.length > 0 && req.body?.force !== true) {
            res.status(409).json({
              error: 'Intervening edits detected on merged cells since merge was applied',
              conflicts: undoCheck.interveningConflicts,
            });
            return;
          }

          await prisma.$transaction([
            prisma.canvasBlock.update({
              where: { id: block.id },
              data: {
                canonicalText: snapshot.previousText ?? block.canonicalText,
                tableCellsJson: (snapshot.previousCells as object) ?? undefined,
              },
            }),
            prisma.mergeRecord.update({
              where: { id: mergeRec.id },
              data: { undoneAt: new Date(), undoneByUserId: userId },
            }),
          ]);
          res.status(200).json({ undone: true, restoredBlockId: block.id });
          return;
        }

        if (mergeRec.mergeTarget === 'canvas' && Array.isArray(snapshot.createdBlockIds)) {
          await prisma.$transaction([
            prisma.canvasBlock.deleteMany({
              where: { id: { in: snapshot.createdBlockIds } },
            }),
            prisma.mergeRecord.update({
              where: { id: mergeRec.id },
              data: { undoneAt: new Date(), undoneByUserId: userId },
            }),
          ]);
          res.status(200).json({ undone: true, removedBlockIds: snapshot.createdBlockIds });
          return;
        }

        if (
          mergeRec.mergeTarget === 'replace_selection' ||
          mergeRec.mergeTarget === 'in_place_strategy'
        ) {
          if (snapshot.canvasBlockId && typeof snapshot.previousText === 'string') {
            await prisma.$transaction([
              prisma.canvasBlock.update({
                where: { id: snapshot.canvasBlockId },
                data: { canonicalText: snapshot.previousText },
              }),
              prisma.mergeRecord.update({
                where: { id: mergeRec.id },
                data: { undoneAt: new Date(), undoneByUserId: userId },
              }),
            ]);
            res.status(200).json({ undone: true });
            return;
          }
          if (snapshot.messageId && typeof snapshot.previousText === 'string') {
            await deps.updateMessageText(userId, snapshot.messageId, snapshot.previousText);
            await prisma.mergeRecord.update({
              where: { id: mergeRec.id },
              data: { undoneAt: new Date(), undoneByUserId: userId },
            });
            const revCount = await prisma.messageRevision.count({
              where: { messageId: snapshot.messageId, userId },
            });
            await prisma.messageRevision.create({
              data: {
                projectId: mergeRec.projectId,
                conversationId: mergeRec.targetConversationId ?? '',
                messageId: snapshot.messageId,
                userId,
                versionNumber: revCount + 1,
                previousMarkdown: null,
                contentMarkdown: snapshot.previousText,
                sourceAction: 'undo',
                mergeRecordId: mergeRec.id,
              },
            });
            res.status(200).json({
              undone: true,
              restoredMessageId: snapshot.messageId,
              restoredText: snapshot.previousText,
            });
            return;
          }
        }

        await prisma.mergeRecord.update({
          where: { id: mergeRec.id },
          data: { undoneAt: new Date(), undoneByUserId: userId },
        });
        res.status(200).json({ undone: true });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /merges/:mergeId/undo error:', error);
        res.status(500).json({ error: 'Failed to undo merge' });
      }
    },
  );

  // 6. Face/Off (Custom-Criteria Honest AI Judge) & Mind/Meld (Multi-Model Synthesis Preserving Tracks)
  router.post('/arena/evaluate', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      projectId: z.string().min(1),
      branchId: z.string().optional(),
      kind: z.enum(['FACE_OFF', 'MIND_MELD']),
      promptText: z.string().min(1),
      criteria: z
        .array(
          z.object({
            name: z.string().min(1),
            weight: z.number().min(1).max(10).default(5),
            description: z.string().optional(),
          }),
        )
        .min(1)
        .default([
          { name: 'Evidence Grounding', weight: 5, description: 'Cites verifiable facts & URLs' },
          { name: 'Decision Clarity', weight: 5, description: 'Actionable trade-offs & numbers' },
        ]),
      judgeModel: z.string().default('gpt-4o-mini'),
      candidates: z
        .array(
          z.object({
            trackId: z.string().min(1),
            modelName: z.string().min(1),
            responseText: z.string().min(1),
          }),
        )
        .min(2)
        .max(5),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: 'Invalid arena evaluation payload', details: parsed.error.flatten() });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const project = await prisma.workspaceProject.findFirst({
        where: { id: parsed.data.projectId, userId },
      });
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      // Honest AI Judge via OpenAI/OpenRouter compatible key if configured; NEVER fake length-based scores!
      let scoresJson: unknown = null;
      let synthesizedMarkdown: string | null = null;
      let judgeMode: 'llm_judge' | 'unjudged_no_api_key' = 'unjudged_no_api_key';

      const openAiKey = process.env.OPENAI_API_KEY?.trim() || process.env.OPENROUTER_KEY?.trim();
      const apiBase = process.env.OPENAI_API_KEY?.trim()
        ? 'https://api.openai.com/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';

      if (openAiKey && !openAiKey.startsWith('user_provided')) {
        try {
          const rubricPrompt =
            parsed.data.kind === 'FACE_OFF'
              ? [
                  'You are an impartial, rigorous evaluation judge. Score each candidate ONLY against the user criteria below.',
                  `Prompt: ${parsed.data.promptText}`,
                  `Criteria: ${JSON.stringify(parsed.data.criteria)}`,
                  `Candidates:\n${parsed.data.candidates
                    .map((c) => `--- Track ${c.trackId} (${c.modelName}) ---\n${c.responseText}`)
                    .join('\n\n')}`,
                  'Return strict JSON: { "winnerTrackId": string, "rationale": string, "trackScores": [{ "trackId": string, "overall": number, "criterionScores": Record<string, number>, "strengths": string, "gaps": string }] }',
                ].join('\n\n')
              : [
                  'You are a Mind/Meld synthesis engine. Combine the verified strengths, tables, and unique insights of every candidate track into one cohesive client-ready response while explicitly flagging any unresolved contradictions between models.',
                  `Prompt: ${parsed.data.promptText}`,
                  `Criteria: ${JSON.stringify(parsed.data.criteria)}`,
                  `Candidates:\n${parsed.data.candidates
                    .map((c) => `--- Track ${c.trackId} (${c.modelName}) ---\n${c.responseText}`)
                    .join('\n\n')}`,
                ].join('\n\n');

          const llmRes = await fetch(apiBase, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${openAiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: parsed.data.judgeModel,
              messages: [{ role: 'user', content: rubricPrompt }],
              ...(parsed.data.kind === 'FACE_OFF'
                ? { response_format: { type: 'json_object' } }
                : {}),
              temperature: 0.1,
            }),
          });

          if (llmRes.ok) {
            const payload = (await llmRes.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            const content = payload.choices?.[0]?.message?.content?.trim() ?? '';
            if (content) {
              judgeMode = 'llm_judge';
              if (parsed.data.kind === 'FACE_OFF') {
                scoresJson = JSON.parse(content);
              } else {
                synthesizedMarkdown = content;
              }
            }
          }
        } catch (llmErr) {
          deps.logger?.warn?.(
            '[workspace] Arena LLM judge call failed, returning transparent unjudged state:',
            llmErr,
          );
        }
      }

      if (parsed.data.kind === 'FACE_OFF' && !scoresJson) {
        // Honest unjudged state — never fabricate scores from string length!
        scoresJson = {
          judgeStatus: 'unjudged_no_api_key',
          notice:
            'Configure an OpenAI or OpenRouter API key to run automated AI Judge scoring. All candidate tracks are preserved side-by-side for manual selection.',
          criteria: parsed.data.criteria,
          trackScores: [],
        };
      }

      if (parsed.data.kind === 'MIND_MELD' && !synthesizedMarkdown) {
        // Structured deterministic multi-track synthesis preserving attribution when no LLM key is set
        synthesizedMarkdown = [
          '## Mind/Meld Structured Track Comparison',
          '> *Automated LLM synthesis requires an active model API key; attributed candidate findings are preserved below for selective promotion.*',
          ...parsed.data.candidates.map(
            (c) => `### Track ${c.trackId} — \`${c.modelName}\`\n\n${c.responseText.trim()}`,
          ),
        ].join('\n\n');
      }

      const evaluation = await prisma.evaluationRun.create({
        data: {
          projectId: project.id,
          branchId: parsed.data.branchId ?? null,
          userId,
          kind: parsed.data.kind,
          promptText: parsed.data.promptText,
          criteriaJson: parsed.data.criteria,
          judgeModel: judgeMode === 'llm_judge' ? parsed.data.judgeModel : null,
          candidatesJson: parsed.data.candidates,
          ...(scoresJson ? { scoresJson: scoresJson as object } : {}),
          synthesizedMarkdown,
        },
      });

      res.status(201).json({
        evaluation,
        judgeMode,
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /arena/evaluate error:', error);
      res.status(500).json({ error: 'Failed to run Face/Off or Mind/Meld evaluation' });
    }
  });

  // 7. Rakazo 6-Mode In-Place Merge Strategy Engine (`previewOnly: true | false`)
  // Updates Main's target message IN PLACE (v1 -> v2) with 3-way relocation, inline conflict diff,
  // optional AI Blend, and 1-click inline Undo — zero appended clutter messages!
  router.post(
    '/merges/execute-strategy',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        projectId: z.string().min(1),
        branchId: z.string().optional(),
        targetConversationId: z.string().min(1),
        targetMessageId: z.string().min(1),
        strategy: z.enum([
          'replace',
          'insert_before',
          'insert_after',
          'append',
          'manual',
          'ai_assisted',
        ]),
        incomingMarkdown: z.string().min(1),
        manualDraftMarkdown: z.string().optional(),
        baseMainMarkdown: z.string().optional(),
        selectionRange: z
          .object({
            startBlockId: z.string().default('b0'),
            endBlockId: z.string().default('b0'),
            startUtf16: z.number().int().nonnegative(),
            endUtf16: z.number().int().nonnegative(),
            quoteText: z.string(),
            textDigest: z.string().default(''),
          })
          .nullable()
          .optional(),
        conflictResolution: z
          .object({
            choice: z.enum(['keep_main', 'use_branch', 'edit_result']),
            editedText: z.string().optional(),
          })
          .optional(),
        archiveBranch: z.boolean().default(false),
        previewOnly: z.boolean().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json({ error: 'Invalid execute-strategy payload', details: parsed.error.flatten() });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const [project, branch, targetMsg] = await Promise.all([
          prisma.workspaceProject.findFirst({ where: { id: parsed.data.projectId, userId } }),
          parsed.data.branchId
            ? prisma.workspaceBranch.findFirst({ where: { id: parsed.data.branchId, userId } })
            : Promise.resolve(null),
          deps.getMessageById(userId, parsed.data.targetMessageId),
        ]);
        if (!project) {
          res.status(404).json({ error: 'Project not found' });
          return;
        }
        if (!targetMsg) {
          res.status(404).json({ error: 'Target Main message not found' });
          return;
        }

        const currentMainMarkdown = targetMsg.text ?? '';
        const storedRange = (branch?.selectionRangeJson ?? null) as SelectionBlockRange | null;
        const effectiveSelection: SelectionBlockRange | null =
          parsed.data.selectionRange ??
          storedRange ??
          (branch?.selectedQuoteText
            ? {
                startBlockId: 'b0',
                endBlockId: 'b0',
                startUtf16: 0,
                endUtf16: branch.selectedQuoteText.length,
                quoteText: branch.selectedQuoteText,
                textDigest: '',
              }
            : null);

        let check = detectAnchorConflictOrRelocate({
          baseMarkdown: parsed.data.baseMainMarkdown,
          currentMainMarkdown,
          incomingBranchMarkdown: parsed.data.incomingMarkdown,
          strategy: parsed.data.strategy as PlacementStrategy,
          selection: effectiveSelection,
        });

        let resolvedMarkdown = check.previewMarkdown;

        if (parsed.data.strategy === 'manual' && parsed.data.manualDraftMarkdown !== undefined) {
          resolvedMarkdown = parsed.data.manualDraftMarkdown;
        } else if (parsed.data.strategy === 'ai_assisted') {
          const blendEndpoint = branch?.modelEndpoint ?? 'openAI';
          const blendModel = branch?.modelName ?? 'gpt-4.1';
          const blendOut = await executeUnifiedModelCall({
            deps,
            userId,
            endpoint: blendEndpoint,
            modelId: blendModel,
            systemPrompt:
              'You are a precision document editor. Seamlessly integrate the Incoming Branch Material into the Original Main Response around the highlighted anchor without losing surrounding sections, tables, or citations. Return ONLY the complete updated Markdown document.',
            messages: [
              {
                role: 'user',
                content: [
                  `Original Main Response:\n${currentMainMarkdown}`,
                  effectiveSelection?.quoteText
                    ? `Highlighted Anchor:\n${effectiveSelection.quoteText}`
                    : '',
                  `Incoming Branch Material:\n${parsed.data.incomingMarkdown}`,
                ]
                  .filter(Boolean)
                  .join('\n\n---\n\n'),
              },
            ],
          });
          resolvedMarkdown = blendOut.keyMissing
            ? placeMergeText(
                currentMainMarkdown,
                parsed.data.incomingMarkdown,
                'insert_after',
                effectiveSelection,
              )
            : blendOut.text;
        } else if (check.status === 'conflict' && parsed.data.conflictResolution) {
          const resChoice = parsed.data.conflictResolution;
          if (resChoice.choice === 'keep_main') {
            resolvedMarkdown = currentMainMarkdown;
          } else if (resChoice.choice === 'edit_result' && resChoice.editedText !== undefined) {
            resolvedMarkdown = resChoice.editedText;
          } else {
            resolvedMarkdown = check.previewMarkdown;
          }
          check = { ...check, status: 'relocated_clean', conflictItem: null };
        } else if (parsed.data.manualDraftMarkdown !== undefined && !parsed.data.previewOnly) {
          // User further refined the preview inside MergeBranchModal's 92vh BlockNote Studio before clicking Merge!
          resolvedMarkdown = parsed.data.manualDraftMarkdown;
        }

        if (parsed.data.previewOnly) {
          res.status(200).json({
            status: check.status,
            originalMainMarkdown: currentMainMarkdown,
            previewMarkdown: resolvedMarkdown,
            conflictItem: check.conflictItem,
          });
          return;
        }

        await deps.updateMessageText(userId, parsed.data.targetMessageId, resolvedMarkdown);

        const branchUncensored = branch
          ? isUncensoredModel(branch.modelEndpoint ?? 'openAI', branch.modelName ?? '')
          : false;

        const applied = await prisma.$transaction(async (tx) => {
          const existingRevCount = await tx.messageRevision.count({
            where: { messageId: parsed.data.targetMessageId, userId },
          });
          if (existingRevCount === 0 && currentMainMarkdown.trim()) {
            await tx.messageRevision.create({
              data: {
                projectId: project.id,
                conversationId: parsed.data.targetConversationId,
                messageId: parsed.data.targetMessageId,
                userId,
                versionNumber: 1,
                contentMarkdown: currentMainMarkdown,
                sourceAction: 'user_edit',
              },
            });
          }

          const mergeRec = await tx.mergeRecord.create({
            data: {
              projectId: project.id,
              branchId: branch?.id ?? null,
              userId,
              mergeTarget: 'in_place_strategy',
              targetConversationId: parsed.data.targetConversationId,
              targetMessageId: parsed.data.targetMessageId,
              appliedItemsJson: [
                {
                  itemId: parsed.data.targetMessageId,
                  previousMainText: currentMainMarkdown,
                  resolvedText: resolvedMarkdown,
                  strategy: parsed.data.strategy,
                },
              ],
              previousSnapshotJson: {
                messageId: parsed.data.targetMessageId,
                previousText: currentMainMarkdown,
              },
            },
          });

          const nextVer =
            (await tx.messageRevision.count({
              where: { messageId: parsed.data.targetMessageId, userId },
            })) + 1;

          const rev = await tx.messageRevision.create({
            data: {
              projectId: project.id,
              conversationId: parsed.data.targetConversationId,
              messageId: parsed.data.targetMessageId,
              userId,
              versionNumber: nextVer,
              previousMarkdown: currentMainMarkdown,
              contentMarkdown: resolvedMarkdown,
              sourceAction: 'branch_merge',
              sourceBranchId: branch?.id ?? null,
              mergeRecordId: mergeRec.id,
              modelEndpoint: branch?.modelEndpoint ?? null,
              modelName: branch?.modelName ?? null,
              isUncensored: branchUncensored,
            },
          });

          if (branch) {
            await tx.workspaceBranch.update({
              where: { id: branch.id },
              data: { status: parsed.data.archiveBranch ? 'archived' : 'merged' },
            });
          }

          // Mark other active sibling branches forked from this same Main message with `originUpdated: true`
          await tx.workspaceBranch.updateMany({
            where: {
              projectId: project.id,
              parentMessageId: parsed.data.targetMessageId,
              status: 'active',
              ...(branch ? { id: { not: branch.id } } : {}),
            },
            data: { originUpdated: true },
          });

          return { mergeRec, rev };
        });

        res.status(200).json({
          status: check.status,
          updatedMarkdown: resolvedMarkdown,
          mergeRecord: applied.mergeRec,
          revision: applied.rev,
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /merges/execute-strategy error:', error);
        res.status(500).json({ error: 'Failed to execute merge strategy' });
      }
    },
  );
}
