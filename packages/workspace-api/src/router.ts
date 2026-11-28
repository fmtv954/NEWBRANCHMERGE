import express from 'express';
import type { Response, NextFunction, RequestHandler } from 'express';
import { z } from 'zod';
import {
  buildAdaptiveBranchContext,
  executeContextPullTool,
  parseMarkdownToCanonicalBlocks,
} from '@librechat/workspace-core';
import type { MainConversationTurn } from '@librechat/workspace-core';
import {
  ensureBillingAccountAndWallet,
  ensureSampleWorkspaceProject,
  ensureWorkspacePostgresSchema,
  generateCompanionDeviceToken,
  getWorkspacePrisma,
  seedPricingRateCards,
  signWorkspaceRunToken,
  verifyWorkspaceRunToken,
} from '@librechat/workspace-db';
import { defaultCompanionHub } from './companion-hub.js';
import { mountBillingRoutes } from './services/billing-service.js';
import { mountChatGPTPlanRoutes } from './services/chatgpt-plan-service.js';
import { mountEvidenceAndTransparencyRoutes } from './services/evidence-service.js';
import { mountExportRoutes } from './services/export-service.js';
import { mountLlmExecutionRoutes } from './services/llm-execution-service.js';
import { mountMergeAndArenaRoutes } from './services/merge-service.js';
import { mountResearchRouterRoutes } from './services/research-router.js';
import { buildOrderedMainTurns } from './turn-utils.js';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from './types.js';

export { buildOrderedMainTurns } from './turn-utils.js';

export function createWorkspaceAuthMiddleware(deps: LibreChatBridgeDeps): RequestHandler {
  return (req: AuthenticatedWorkspaceRequest, res: Response, next: NextFunction) => {
    const runTokenHeader = req.headers['x-workspace-run-token'];
    const rawRunToken = Array.isArray(runTokenHeader) ? runTokenHeader[0] : runTokenHeader;
    if (typeof rawRunToken === 'string' && rawRunToken.startsWith('wsrt_')) {
      const verified = verifyWorkspaceRunToken(rawRunToken);
      if (!verified) {
        res.status(401).json({ error: 'Invalid or expired Workspace Run Token' });
        return;
      }
      req.workspaceUser = {
        id: verified.sub,
        emailVerified: true,
        viaRunToken: true,
      };
      next();
      return;
    }

    deps.requireJwtAuth(req, res, (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }
      const userObj = (
        req as unknown as {
          user?: { id?: string; _id?: unknown; emailVerified?: boolean; provider?: string };
        }
      ).user;
      const userId = userObj?.id ?? String(userObj?._id ?? '');
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      req.workspaceUser = {
        id: userId,
        emailVerified: Boolean(
          userObj?.emailVerified || (userObj?.provider && userObj.provider !== 'local'),
        ),
        viaRunToken: false,
      };
      next();
    });
  };
}

export {
  createWorkspaceWebhookHandler,
  registerStripeWebhookDelegate,
} from './webhook-registry.js';

export interface WorkspaceSubRouters {
  mountAdditionalRoutes?: (router: express.Router, deps: LibreChatBridgeDeps) => void;
}

export function createWorkspaceRouter(
  deps: LibreChatBridgeDeps,
  ext?: WorkspaceSubRouters,
): express.Router {
  const router = express.Router();
  const auth = createWorkspaceAuthMiddleware(deps);

  router.get('/health', (_req, res) => {
    res.status(200).json({ ok: true, schema: 'workspace' });
  });

  router.use(auth);

  // Mint a 1-hour Workspace Run Token so long-running `Work` branches survive 15m JWT rotation
  router.post('/auth/run-token', (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const bodySchema = z.object({
      projectId: z.string().optional(),
      branchId: z.string().optional(),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid run token request' });
      return;
    }
    const token = signWorkspaceRunToken({
      sub: req.workspaceUser!.id,
      scope: 'workspace_work_run',
      projectId: parsed.data.projectId,
      branchId: parsed.data.branchId,
    });
    res.status(200).json({ runToken: token, expiresInSeconds: 3600 });
  });

  // List user projects (auto-seeding the Sample Competitive Brief on first visit)
  router.get('/projects', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const count = await prisma.workspaceProject.count({ where: { userId } });
      if (count === 0 && req.query.skipSample !== 'true') {
        await ensureSampleWorkspaceProject(prisma, userId);
      }
      const projects = await prisma.workspaceProject.findMany({
        where: { userId, archivedAt: null },
        orderBy: { updatedAt: 'desc' },
        include: {
          _count: {
            select: { branches: true, canvases: true, evidenceItems: true, mergeRecords: true },
          },
        },
      });
      res.status(200).json({ projects });
    } catch (error) {
      deps.logger?.error?.('[workspace] GET /projects error:', error);
      res.status(500).json({ error: 'Failed to load workspace projects' });
    }
  });

  router.post('/projects', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      title: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      instructions: z.string().max(8000).optional(),
      mainConversationId: z.string().optional(),
      defaultResearchMode: z.enum(['standard', 'research_plus', 'byok']).optional(),
      defaultContextMode: z.enum(['smart', 'full', 'minimal']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid project payload', details: parsed.error.flatten() });
      return;
    }
    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const project = await prisma.workspaceProject.create({
        data: {
          userId,
          title: parsed.data.title,
          description: parsed.data.description,
          instructions: parsed.data.instructions,
          mainConversationId: parsed.data.mainConversationId,
          defaultResearchMode: parsed.data.defaultResearchMode ?? 'standard',
          defaultContextMode: parsed.data.defaultContextMode ?? 'smart',
        },
      });
      await prisma.canvasDocument.create({
        data: {
          projectId: project.id,
          userId,
          title: `${project.title} — Deliverable Canvas`,
          version: 1,
        },
      });
      res.status(201).json({ project });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /projects error:', error);
      res.status(500).json({ error: 'Failed to create project' });
    }
  });

  router.get('/projects/:projectId', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      const prisma = getWorkspacePrisma();
      const project = await prisma.workspaceProject.findFirst({
        where: { id: String(req.params.projectId), userId: req.workspaceUser!.id },
        include: {
          branches: { orderBy: { updatedAt: 'desc' } },
          canvases: {
            orderBy: { updatedAt: 'desc' },
            include: {
              blocks: {
                orderBy: { orderIndex: 'asc' },
                include: { evidenceLinks: { include: { evidenceItem: true } } },
              },
            },
          },
          annotations: { orderBy: { createdAt: 'desc' } },
          evidenceItems: { orderBy: { retrievedAt: 'desc' } },
          derivedDocuments: { orderBy: { updatedAt: 'desc' } },
          mergeRecords: { orderBy: { createdAt: 'desc' }, take: 25 },
        },
      });
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      res.status(200).json({ project });
    } catch (error) {
      deps.logger?.error?.('[workspace] GET /projects/:projectId error:', error);
      res.status(500).json({ error: 'Failed to fetch project' });
    }
  });

  // Ensure isolated WorkspaceProject bound strictly to a single Main Conversation (zero cross-chat context bleed!)
  router.post(
    '/projects/ensure-for-conversation',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        conversationId: z.string().min(1),
        title: z.string().max(200).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid ensure-for-conversation payload' });
        return;
      }
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        let project = await prisma.workspaceProject.findFirst({
          where: {
            userId,
            mainConversationId: parsed.data.conversationId,
            archivedAt: null,
          },
          include: {
            branches: { orderBy: { updatedAt: 'desc' } },
            canvases: {
              orderBy: { updatedAt: 'desc' },
              include: {
                blocks: {
                  orderBy: { orderIndex: 'asc' },
                  include: { evidenceLinks: { include: { evidenceItem: true } } },
                },
              },
            },
            annotations: { orderBy: { createdAt: 'desc' } },
            evidenceItems: { orderBy: { retrievedAt: 'desc' } },
            derivedDocuments: { orderBy: { updatedAt: 'desc' } },
            mergeRecords: { orderBy: { createdAt: 'desc' }, take: 25 },
          },
        });

        if (!project) {
          const cleanTitle = parsed.data.title?.trim() || 'Workspace Conversation';
          const created = await prisma.workspaceProject.create({
            data: {
              userId,
              title: cleanTitle,
              mainConversationId: parsed.data.conversationId,
              defaultResearchMode: 'standard',
              defaultContextMode: 'smart',
            },
          });
          await prisma.canvasDocument.create({
            data: {
              projectId: created.id,
              userId,
              title: `${cleanTitle} — Deliverable Canvas`,
              version: 1,
            },
          });
          project = await prisma.workspaceProject.findFirstOrThrow({
            where: { id: created.id },
            include: {
              branches: { orderBy: { updatedAt: 'desc' } },
              canvases: {
                orderBy: { updatedAt: 'desc' },
                include: {
                  blocks: {
                    orderBy: { orderIndex: 'asc' },
                    include: { evidenceLinks: { include: { evidenceItem: true } } },
                  },
                },
              },
              annotations: { orderBy: { createdAt: 'desc' } },
              evidenceItems: { orderBy: { retrievedAt: 'desc' } },
              derivedDocuments: { orderBy: { updatedAt: 'desc' } },
              mergeRecords: { orderBy: { createdAt: 'desc' }, take: 25 },
            },
          });
        }

        res.status(200).json({ project });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /projects/ensure-for-conversation error:', error);
        res.status(500).json({ error: 'Failed to ensure workspace project for conversation' });
      }
    },
  );

  // Create a side branch from selected text / message in Main Chat + run Adaptive Context Governor
  router.post(
    '/projects/:projectId/branches',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        title: z.string().min(1).max(200),
        executionMode: z.enum(['chat', 'work']).default('chat'),
        contextMode: z.enum(['smart', 'full', 'minimal']).default('smart'),
        researchMode: z.enum(['standard', 'research_plus', 'byok']).default('standard'),
        parentConversationId: z.string().optional(),
        branchConversationId: z.string().optional(),
        parentMessageId: z.string().optional(),
        selectedQuoteText: z.string().max(16000).optional(),
        selectionRangeJson: z.unknown().optional(),
        modelEndpoint: z.string().default('openAI'),
        modelName: z.string().default('gpt-4.1'),
        personaId: z.string().default('default'),
        customInstructions: z.string().max(8000).optional(),
        responseStyle: z.enum(['direct', 'balanced', 'deep']).default('balanced'),
        effortLevel: z.enum(['low', 'medium', 'high']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid branch payload', details: parsed.error.flatten() });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const project = await prisma.workspaceProject.findFirst({
          where: { id: String(req.params.projectId), userId },
        });
        if (!project) {
          res.status(404).json({ error: 'Project not found' });
          return;
        }

        let mainTurns: MainConversationTurn[] = [];
        const convoId = parsed.data.parentConversationId ?? project.mainConversationId;
        if (convoId) {
          const rawMessages = await deps.getMessagesByConversation(userId, convoId);
          mainTurns = buildOrderedMainTurns(rawMessages, parsed.data.parentMessageId);
        }

        const governorResult = buildAdaptiveBranchContext({
          mode: parsed.data.contextMode,
          mainTurnsUpToFork: mainTurns,
          parentMessageId: parsed.data.parentMessageId ?? '',
          selectedQuoteText: parsed.data.selectedQuoteText ?? null,
          projectInstructions: project.instructions,
          branchModel: parsed.data.modelName,
        });

        const branch = await prisma.workspaceBranch.create({
          data: {
            projectId: project.id,
            userId,
            title: parsed.data.title,
            executionMode: parsed.data.executionMode,
            contextMode: parsed.data.contextMode,
            researchMode: parsed.data.researchMode,
            parentConversationId: convoId ?? null,
            branchConversationId: parsed.data.branchConversationId ?? null,
            parentMessageId: parsed.data.parentMessageId ?? null,
            selectedQuoteText: parsed.data.selectedQuoteText ?? null,
            ...(parsed.data.selectionRangeJson !== undefined
              ? { selectionRangeJson: parsed.data.selectionRangeJson as object }
              : {}),
            modelEndpoint: parsed.data.modelEndpoint,
            modelName: parsed.data.modelName,
            personaId: parsed.data.personaId,
            customInstructions: parsed.data.customInstructions ?? null,
            responseStyle: parsed.data.responseStyle,
            effortLevel: parsed.data.effortLevel ?? 'medium',
            contextTelemetryJson: {
              strategy: governorResult.strategy,
              ...governorResult.telemetry,
              cacheHints: governorResult.cacheHints,
            },
          },
        });

        res.status(201).json({
          branch,
          governor: governorResult,
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /branches error:', error);
        res.status(500).json({ error: 'Failed to create branch' });
      }
    },
  );

  // Update branch mode (`chat` vs `work`), `contextMode` (e.g. 1-click `Full chat` override), or `researchMode`
  router.patch('/branches/:branchId', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      title: z.string().min(1).max(200).optional(),
      status: z.enum(['active', 'merged', 'archived']).optional(),
      executionMode: z.enum(['chat', 'work']).optional(),
      contextMode: z.enum(['smart', 'full', 'minimal']).optional(),
      researchMode: z.enum(['standard', 'research_plus', 'byok']).optional(),
      branchConversationId: z.string().optional(),
      modelEndpoint: z.string().optional(),
      modelName: z.string().optional(),
      personaId: z.string().optional(),
      customInstructions: z.string().max(8000).nullable().optional(),
      responseStyle: z.enum(['direct', 'balanced', 'deep']).optional(),
      temperature: z.number().min(0).max(2).nullable().optional(),
      maxOutputTokens: z.number().int().min(64).max(32768).nullable().optional(),
      originUpdated: z.boolean().optional(),
      effortLevel: z.enum(['low', 'medium', 'high']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid branch update' });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const existing = await prisma.workspaceBranch.findFirst({
        where: { id: String(req.params.branchId), userId },
        include: { project: true },
      });
      if (!existing) {
        res.status(404).json({ error: 'Branch not found' });
        return;
      }

      let contextTelemetryJson = existing.contextTelemetryJson;
      let governor = null;
      if (parsed.data.contextMode || parsed.data.modelName) {
        const convoId = existing.parentConversationId ?? existing.project.mainConversationId;
        const rawMessages = convoId ? await deps.getMessagesByConversation(userId, convoId) : [];
        const mainTurns = buildOrderedMainTurns(rawMessages, existing.parentMessageId);
        governor = buildAdaptiveBranchContext({
          mode: (parsed.data.contextMode ?? existing.contextMode) as 'smart' | 'full' | 'minimal',
          mainTurnsUpToFork: mainTurns,
          parentMessageId: existing.parentMessageId ?? '',
          selectedQuoteText: existing.selectedQuoteText,
          projectInstructions: existing.project.instructions,
          branchModel: parsed.data.modelName ?? existing.modelName ?? 'claude-sonnet-4-5',
        });
        contextTelemetryJson = {
          strategy: governor.strategy,
          ...governor.telemetry,
          cacheHints: governor.cacheHints,
        };
      }

      const branch = await prisma.workspaceBranch.update({
        where: { id: existing.id },
        data: {
          ...parsed.data,
          ...(contextTelemetryJson ? { contextTelemetryJson } : {}),
        },
      });
      res.status(200).json({ branch, ...(governor ? { governor } : {}) });
    } catch (error) {
      deps.logger?.error?.('[workspace] PATCH /branches/:branchId error:', error);
      res.status(500).json({ error: 'Failed to update branch' });
    }
  });

  // $0 local pull-tool execution (`read_main_turns`, `expand_block`) for Cold/Cross-Model branches
  router.post(
    '/branches/:branchId/context/pull',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        toolName: z.enum(['read_main_turns', 'expand_block']),
        args: z.record(z.string(), z.unknown()),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid pull-tool request' });
        return;
      }
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const branch = await prisma.workspaceBranch.findFirst({
          where: { id: String(req.params.branchId), userId },
          include: { project: true },
        });
        if (!branch) {
          res.status(404).json({ error: 'Branch not found' });
          return;
        }
        const convoId = branch.parentConversationId ?? branch.project.mainConversationId;
        const rawMessages = convoId ? await deps.getMessagesByConversation(userId, convoId) : [];
        const mainTurns = buildOrderedMainTurns(rawMessages, branch.parentMessageId);
        const output = executeContextPullTool(mainTurns, parsed.data.toolName, parsed.data.args);
        res.status(200).json({ output });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /context/pull error:', error);
        res.status(500).json({ error: 'Failed to execute context pull tool' });
      }
    },
  );

  // Selected-text Annotations
  router.post(
    '/projects/:projectId/annotations',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        conversationId: z.string().min(1),
        messageId: z.string().min(1),
        branchId: z.string().optional(),
        quoteText: z.string().min(1).max(8000),
        noteText: z.string().min(1).max(8000),
        colorTag: z.enum(['amber', 'emerald', 'sky', 'rose', 'violet']).default('amber'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid annotation payload' });
        return;
      }
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const project = await prisma.workspaceProject.findFirst({
          where: { id: String(req.params.projectId), userId },
        });
        if (!project) {
          res.status(404).json({ error: 'Project not found' });
          return;
        }
        const annotation = await prisma.passageAnnotation.create({
          data: {
            projectId: project.id,
            userId,
            ...parsed.data,
          },
        });
        res.status(201).json({ annotation });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /annotations error:', error);
        res.status(500).json({ error: 'Failed to create annotation' });
      }
    },
  );

  // Save/Sync BlockNote Canvas blocks with revision history
  router.put(
    '/canvases/:canvasId/blocks',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        contentSnapshotJson: z.unknown().optional(),
        blocks: z.array(
          z.object({
            stableBlockId: z.string().min(1),
            blockType: z.string().min(1),
            orderIndex: z.number().int().nonnegative(),
            canonicalText: z.string(),
            contentJson: z.unknown().optional(),
            tableCellsJson: z.unknown().optional(),
            sourceBranchId: z.string().nullable().optional(),
            sourceMessageId: z.string().nullable().optional(),
          }),
        ),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid canvas blocks payload' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const canvas = await prisma.canvasDocument.findFirst({
          where: { id: String(req.params.canvasId), userId },
          include: { blocks: true },
        });
        if (!canvas) {
          res.status(404).json({ error: 'Canvas not found' });
          return;
        }

        const existingByStable = new Map(canvas.blocks.map((b) => [b.stableBlockId, b]));
        const changedBlockIds: string[] = [];

        await prisma.$transaction(async (tx) => {
          const incomingStableIds = new Set(parsed.data.blocks.map((b) => b.stableBlockId));
          // Remove deleted blocks
          const toDelete = canvas.blocks
            .filter((b) => !incomingStableIds.has(b.stableBlockId))
            .map((b) => b.id);
          if (toDelete.length > 0) {
            await tx.canvasBlock.deleteMany({ where: { id: { in: toDelete } } });
          }

          for (const incoming of parsed.data.blocks) {
            const prev = existingByStable.get(incoming.stableBlockId);
            if (!prev) {
              const created = await tx.canvasBlock.create({
                data: {
                  canvasId: canvas.id,
                  stableBlockId: incoming.stableBlockId,
                  blockType: incoming.blockType,
                  orderIndex: incoming.orderIndex,
                  canonicalText: incoming.canonicalText,
                  contentJson: (incoming.contentJson as object) ?? undefined,
                  tableCellsJson: (incoming.tableCellsJson as object) ?? undefined,
                  sourceBranchId: incoming.sourceBranchId ?? null,
                  sourceMessageId: incoming.sourceMessageId ?? null,
                },
              });
              changedBlockIds.push(created.id);
            } else {
              const textChanged = prev.canonicalText !== incoming.canonicalText;
              const updated = await tx.canvasBlock.update({
                where: { id: prev.id },
                data: {
                  blockType: incoming.blockType,
                  orderIndex: incoming.orderIndex,
                  canonicalText: incoming.canonicalText,
                  contentJson: (incoming.contentJson as object) ?? undefined,
                  tableCellsJson: (incoming.tableCellsJson as object) ?? undefined,
                  ...(incoming.sourceBranchId !== undefined
                    ? { sourceBranchId: incoming.sourceBranchId }
                    : {}),
                  ...(incoming.sourceMessageId !== undefined
                    ? { sourceMessageId: incoming.sourceMessageId }
                    : {}),
                },
              });
              if (textChanged) {
                changedBlockIds.push(updated.id);
                const revCount = await tx.canvasBlockRevision.count({
                  where: { blockId: prev.id },
                });
                await tx.canvasBlockRevision.create({
                  data: {
                    blockId: prev.id,
                    revisionNumber: revCount + 1,
                    previousText: prev.canonicalText,
                    nextText: incoming.canonicalText,
                    actorUserId: userId,
                  },
                });
              }
            }
          }

          await tx.canvasDocument.update({
            where: { id: canvas.id },
            data: {
              version: { increment: 1 },
              ...(parsed.data.contentSnapshotJson !== undefined
                ? { contentSnapshotJson: parsed.data.contentSnapshotJson as object }
                : {}),
            },
          });

          // Mark downstream DerivedDocuments stale if their upstream blocks changed
          if (changedBlockIds.length > 0) {
            const derivedDocs = await tx.derivedDocument.findMany({
              where: { projectId: canvas.projectId },
            });
            for (const doc of derivedDocs) {
              const sections = Array.isArray(doc.sectionsJson)
                ? (doc.sectionsJson as Array<{ id?: string; upstreamBlockIds?: string[] }>)
                : [];
              const newlyStale = new Set(doc.staleSectionIds);
              for (const sec of sections) {
                if (
                  sec.id &&
                  Array.isArray(sec.upstreamBlockIds) &&
                  sec.upstreamBlockIds.some((id) => changedBlockIds.includes(id))
                ) {
                  newlyStale.add(sec.id);
                }
              }
              if (newlyStale.size !== doc.staleSectionIds.length) {
                await tx.derivedDocument.update({
                  where: { id: doc.id },
                  data: { staleSectionIds: [...newlyStale] },
                });
              }
            }
          }
        });

        const updatedCanvas = await prisma.canvasDocument.findUnique({
          where: { id: canvas.id },
          include: {
            blocks: {
              orderBy: { orderIndex: 'asc' },
              include: { evidenceLinks: { include: { evidenceItem: true } } },
            },
          },
        });
        res.status(200).json({ canvas: updatedCanvas });
      } catch (error) {
        deps.logger?.error?.('[workspace] PUT /canvases/:canvasId/blocks error:', error);
        res.status(500).json({ error: 'Failed to save canvas blocks' });
      }
    },
  );

  // Canonical block helper endpoint (for client selection verification)
  router.post('/blocks/parse', (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      markdown: z.string(),
      seedPrefix: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid markdown input' });
      return;
    }
    const blocks = parseMarkdownToCanonicalBlocks(parsed.data.markdown, {
      seedPrefix: parsed.data.seedPrefix,
    });
    res.status(200).json({ blocks });
  });

  // Billing & Research Plus Wallet summary (grants one-time $0.50 verified starter credit on first load)
  router.get('/billing/summary', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const { summary } = await ensureBillingAccountAndWallet(prisma, {
        userId,
        emailVerified: req.workspaceUser!.emailVerified,
        ipAddress: req.ip ?? null,
      });
      const rateCards = await prisma.pricingRateCard.findMany({
        where: { active: true },
        orderBy: { operationKind: 'asc' },
      });
      res.status(200).json({
        summary,
        rateCards: rateCards.map((c) => ({
          operationKind: c.operationKind,
          displayName: c.displayName,
          wholesaleCostMicros: c.wholesaleCostMicros.toString(),
          retailChargeMicros: c.retailChargeMicros.toString(),
          marginBps: c.marginBps,
          unitLabel: c.unitLabel,
        })),
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] GET /billing/summary error:', error);
      res.status(500).json({ error: 'Failed to load billing summary' });
    }
  });

  // Companion Device Pairing (Protected in RUM privacy.ts CREDENTIAL_ROUTES!)
  router.post('/companion/pairings', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      deviceName: z.string().min(1).max(120).default('Mac Local Companion'),
      platform: z.enum(['darwin', 'linux', 'win32']).default('darwin'),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid pairing payload' });
      return;
    }
    try {
      const prisma = getWorkspacePrisma();
      const { rawToken, tokenHash, devicePublicId } = generateCompanionDeviceToken();
      const device = await prisma.companionDevice.create({
        data: {
          userId: req.workspaceUser!.id,
          deviceName: parsed.data.deviceName,
          devicePublicId,
          tokenHash,
          platform: parsed.data.platform,
        },
      });
      res.status(201).json({
        device: {
          id: device.id,
          deviceName: device.deviceName,
          devicePublicId: device.devicePublicId,
          platform: device.platform,
        },
        // Returned ONCE on pairing; never persisted in plaintext
        deviceToken: rawToken,
        wsPath: '/api/workspace/companion/ws',
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /companion/pairings error:', error);
      res.status(500).json({ error: 'Failed to create companion pairing' });
    }
  });

  router.get('/companion/devices', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      const devices = await prisma.companionDevice.findMany({
        where: { userId, revokedAt: null },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          deviceName: true,
          devicePublicId: true,
          platform: true,
          searxngStatus: true,
          searxngPort: true,
          playwrightStatus: true,
          takeoverActive: true,
          takeoverUrl: true,
          lastSeenAt: true,
          createdAt: true,
        },
      });
      res.status(200).json({
        connectedLive: defaultCompanionHub.isConnected(userId),
        devices,
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] GET /companion/devices error:', error);
      res.status(500).json({ error: 'Failed to list companion devices' });
    }
  });

  router.delete(
    '/companion/devices/:deviceId',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        await prisma.companionDevice.updateMany({
          where: { id: String(req.params.deviceId), userId: req.workspaceUser!.id },
          data: { revokedAt: new Date() },
        });
        res.status(200).json({ revoked: true });
      } catch (error) {
        deps.logger?.error?.('[workspace] DELETE /companion/devices error:', error);
        res.status(500).json({ error: 'Failed to revoke companion device' });
      }
    },
  );

  mountMergeAndArenaRoutes(router, deps);
  mountEvidenceAndTransparencyRoutes(router, deps);
  mountExportRoutes(router, deps);
  mountResearchRouterRoutes(router, deps);
  mountBillingRoutes(router, deps);
  mountChatGPTPlanRoutes(router, deps);
  mountLlmExecutionRoutes(router, deps);

  ext?.mountAdditionalRoutes?.(router, deps);

  return router;
}

export async function initializeWorkspaceSubsystem(
  logger?: LibreChatBridgeDeps['logger'],
): Promise<void> {
  try {
    await ensureWorkspacePostgresSchema();
    const prisma = getWorkspacePrisma();
    await seedPricingRateCards(prisma);
    logger?.info?.('[workspace] PostgreSQL ?schema=workspace ready and PricingRateCard seeded.');
  } catch (error) {
    logger?.warn?.(
      '[workspace] PostgreSQL ?schema=workspace not yet migrated or unreachable at startup:',
      error instanceof Error ? error.message : error,
    );
  }
}
