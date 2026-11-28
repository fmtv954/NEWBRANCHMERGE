import crypto from 'node:crypto';
import type { Router, Response } from 'express';
import { z } from 'zod';
import { getWorkspacePrisma } from '@librechat/workspace-db';
import type { EvidenceFreshness } from '@librechat/workspace-core';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

export function computeEvidenceFreshness(
  freshnessExpiresAt: Date | null,
  now: Date = new Date(),
): EvidenceFreshness {
  if (!freshnessExpiresAt) {
    return 'fresh';
  }
  const diffMs = freshnessExpiresAt.getTime() - now.getTime();
  if (diffMs <= 0) {
    return 'expired';
  }
  if (diffMs <= 3 * 24 * 60 * 60 * 1000) {
    return 'aging';
  }
  return 'fresh';
}

export function mountEvidenceAndTransparencyRoutes(
  router: Router,
  deps: LibreChatBridgeDeps,
): void {
  // 1. Add EvidenceItem (from Standard SearXNG, Research Plus Parallel, BYOK, or User Paste)
  router.post(
    '/projects/:projectId/evidence',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        title: z.string().min(1).max(400),
        url: z.string().url().optional(),
        excerpt: z.string().min(1).max(16000),
        claimText: z.string().max(4000).optional(),
        supportStatus: z
          .enum(['supported', 'contradicted', 'unverified', 'stale'])
          .default('supported'),
        confidence: z.number().min(0).max(1).default(0.85),
        freshnessDays: z.number().int().min(1).max(365).default(30),
        providerKind: z
          .enum(['searxng', 'duckduckgo', 'parallel_fast', 'parallel_advanced', 'byok', 'manual'])
          .default('searxng'),
        engineTag: z.string().optional(),
        attachToCanvasBlockId: z.string().optional(),
        cellPath: z.string().optional(),
        inlineCitationId: z.string().optional(),
        relationship: z.enum(['supports', 'contradicts', 'context']).default('supports'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json({ error: 'Invalid evidence payload', details: parsed.error.flatten() });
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

        const domain = parsed.data.url ? new URL(parsed.data.url).hostname : null;
        const freshnessExpiresAt = new Date(
          Date.now() + parsed.data.freshnessDays * 24 * 60 * 60 * 1000,
        );

        const created = await prisma.$transaction(async (tx) => {
          const item = await tx.evidenceItem.create({
            data: {
              projectId: project.id,
              userId,
              title: parsed.data.title,
              url: parsed.data.url ?? null,
              domain,
              excerpt: parsed.data.excerpt,
              claimText: parsed.data.claimText ?? null,
              supportStatus: parsed.data.supportStatus,
              confidence: parsed.data.confidence,
              freshnessExpiresAt,
              providerKind: parsed.data.providerKind,
              engineTag: parsed.data.engineTag ?? null,
            },
          });

          let link = null;
          if (parsed.data.attachToCanvasBlockId) {
            link = await tx.evidenceLink.create({
              data: {
                evidenceItemId: item.id,
                canvasBlockId: parsed.data.attachToCanvasBlockId,
                cellPath: parsed.data.cellPath ?? null,
                inlineCitationId:
                  parsed.data.inlineCitationId ?? `cit_${crypto.randomBytes(4).toString('hex')}`,
                relationship: parsed.data.relationship,
              },
            });
          }

          return { item, link };
        });

        res.status(201).json(created);
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /evidence error:', error);
        res.status(500).json({ error: 'Failed to create evidence item' });
      }
    },
  );

  // 2. Inspect Policy-Aware Provenance Graph for a Canvas (including contradiction & freshness flags!)
  router.get(
    '/canvases/:canvasId/provenance',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const canvas = await prisma.canvasDocument.findFirst({
          where: { id: String(req.params.canvasId), userId },
          include: {
            blocks: {
              orderBy: { orderIndex: 'asc' },
              include: {
                evidenceLinks: {
                  include: { evidenceItem: true },
                },
                revisions: {
                  orderBy: { revisionNumber: 'desc' },
                  take: 5,
                },
              },
            },
          },
        });
        if (!canvas) {
          res.status(404).json({ error: 'Canvas not found' });
          return;
        }

        const now = new Date();
        const enrichedBlocks = canvas.blocks.map((block) => {
          const claims = block.evidenceLinks.map((link) => {
            const freshness = computeEvidenceFreshness(link.evidenceItem.freshnessExpiresAt, now);
            return {
              linkId: link.id,
              cellPath: link.cellPath,
              inlineCitationId: link.inlineCitationId,
              relationship: link.relationship,
              note: link.note,
              evidence: {
                id: link.evidenceItem.id,
                title: link.evidenceItem.title,
                url: link.evidenceItem.url,
                domain: link.evidenceItem.domain,
                excerpt: link.evidenceItem.excerpt,
                claimText: link.evidenceItem.claimText,
                supportStatus: freshness === 'expired' ? 'stale' : link.evidenceItem.supportStatus,
                freshness,
                confidence: link.evidenceItem.confidence,
                providerKind: link.evidenceItem.providerKind,
                engineTag: link.evidenceItem.engineTag,
                retrievedAt: link.evidenceItem.retrievedAt,
              },
            };
          });

          // Detect independent engine corroboration vs fake same-engine duplicate!
          const distinctEngines = new Set(
            claims
              .filter((c) => c.relationship === 'supports')
              .map((c) => c.evidence.engineTag || c.evidence.domain || c.evidence.id),
          );
          const hasConflict =
            claims.some((c) => c.relationship === 'contradicts') ||
            claims.some((c) => c.evidence.supportStatus === 'contradicted');

          return {
            blockId: block.id,
            stableBlockId: block.stableBlockId,
            blockType: block.blockType,
            canonicalText: block.canonicalText,
            sourceBranchId: block.sourceBranchId,
            sourceMessageId: block.sourceMessageId,
            corroboratedSourcesCount: distinctEngines.size,
            hasConflict,
            hasStaleEvidence: claims.some((c) => c.evidence.freshness === 'expired'),
            claims,
            recentRevisions: block.revisions,
          };
        });

        res.status(200).json({
          canvasId: canvas.id,
          version: canvas.version,
          blocks: enrichedBlocks,
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] GET /canvases/:canvasId/provenance error:', error);
        res.status(500).json({ error: 'Failed to load canvas provenance' });
      }
    },
  );

  // 3. Per-Response Cost, Token, Cache & Search Transparency Drawer Feed
  router.get(
    '/projects/:projectId/transparency',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const projectId = String(req.params.projectId);

        const [project, branches, researchRuns] = await Promise.all([
          prisma.workspaceProject.findFirst({ where: { id: projectId, userId } }),
          prisma.workspaceBranch.findMany({
            where: { projectId, userId },
            orderBy: { updatedAt: 'desc' },
          }),
          prisma.researchRun.findMany({
            where: { projectId, userId },
            orderBy: { createdAt: 'desc' },
            take: 30,
            include: { telemetry: true },
          }),
        ]);

        if (!project) {
          res.status(404).json({ error: 'Project not found' });
          return;
        }

        res.status(200).json({
          branches: branches.map((b) => ({
            id: b.id,
            title: b.title,
            modelName: b.modelName,
            executionMode: b.executionMode,
            contextMode: b.contextMode,
            researchMode: b.researchMode,
            contextTelemetry: b.contextTelemetryJson,
          })),
          researchRuns: researchRuns.map((r) => ({
            id: r.id,
            queryText: r.queryText,
            researchMode: r.researchMode,
            billingRoute: r.billingRoute,
            status: r.status,
            loopOperationsUsed: r.loopOperationsUsed,
            maxLoopOperations: r.maxLoopOperations,
            enginesUsed: r.enginesUsed,
            urlsRead: r.urlsRead,
            totalSupplierMicros: r.totalSupplierMicros.toString(),
            totalChargedMicros: r.totalChargedMicros.toString(),
            createdAt: r.createdAt,
            telemetry: r.telemetry,
          })),
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] GET /transparency error:', error);
        res.status(500).json({ error: 'Failed to load transparency telemetry' });
      }
    },
  );

  // 4. Derived Deliverable Templates (Executive Brief, Proposal, Vendor Memo) + Stale Refresh
  router.post(
    '/projects/:projectId/derived-documents',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        canvasId: z.string().min(1),
        title: z.string().min(1).max(200),
        templateKind: z.enum(['executive_brief', 'vendor_memo', 'client_proposal']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid derived document payload' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const canvas = await prisma.canvasDocument.findFirst({
          where: { id: parsed.data.canvasId, projectId: String(req.params.projectId), userId },
          include: { blocks: { orderBy: { orderIndex: 'asc' } } },
        });
        if (!canvas) {
          res.status(404).json({ error: 'Canvas not found' });
          return;
        }

        const headingAndSummaryBlocks = canvas.blocks.filter((b) => b.blockType !== 'table');
        const tableBlocks = canvas.blocks.filter((b) => b.blockType === 'table');

        const sections = [
          {
            id: 'sec_overview',
            title:
              parsed.data.templateKind === 'client_proposal'
                ? 'Scope & Objectives'
                : 'Executive Summary',
            upstreamBlockIds: headingAndSummaryBlocks.map((b) => b.id),
            content: headingAndSummaryBlocks.map((b) => b.canonicalText).join('\n\n'),
          },
          {
            id: 'sec_matrix',
            title:
              parsed.data.templateKind === 'client_proposal'
                ? 'Approved Pricing & Commitments'
                : 'Evidence-Backed Comparison Matrix',
            upstreamBlockIds: tableBlocks.map((b) => b.id),
            content: tableBlocks.map((b) => b.canonicalText).join('\n\n'),
          },
        ];

        const markdownContent = [
          `# ${parsed.data.title}`,
          ...sections.map((s) => `## ${s.title}\n\n${s.content || '_No blocks linked yet._'}`),
        ].join('\n\n');

        const derived = await prisma.derivedDocument.create({
          data: {
            projectId: canvas.projectId,
            canvasId: canvas.id,
            userId,
            title: parsed.data.title,
            templateKind: parsed.data.templateKind,
            markdownContent,
            sectionsJson: sections,
            staleSectionIds: [],
            upstreamBlockIds: canvas.blocks.map((b) => b.id),
          },
        });

        res.status(201).json({ derivedDocument: derived });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /derived-documents error:', error);
        res.status(500).json({ error: 'Failed to create derived document' });
      }
    },
  );

  router.post(
    '/derived-documents/:docId/refresh',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const doc = await prisma.derivedDocument.findFirst({
          where: { id: String(req.params.docId), userId },
          include: { canvas: { include: { blocks: { orderBy: { orderIndex: 'asc' } } } } },
        });
        if (!doc || !doc.canvas) {
          res.status(404).json({ error: 'Derived document or source canvas not found' });
          return;
        }

        const blockById = new Map(doc.canvas.blocks.map((b) => [b.id, b]));
        const prevSections = Array.isArray(doc.sectionsJson)
          ? (doc.sectionsJson as Array<{
              id: string;
              title: string;
              upstreamBlockIds: string[];
              content?: string;
            }>)
          : [];

        const refreshedSections = prevSections.map((sec) => ({
          ...sec,
          content: sec.upstreamBlockIds
            .map((id) => blockById.get(id)?.canonicalText ?? '')
            .filter(Boolean)
            .join('\n\n'),
        }));

        const markdownContent = [
          `# ${doc.title}`,
          ...refreshedSections.map((s) => `## ${s.title}\n\n${s.content || '_Empty section._'}`),
        ].join('\n\n');

        const updated = await prisma.derivedDocument.update({
          where: { id: doc.id },
          data: {
            markdownContent,
            sectionsJson: refreshedSections,
            staleSectionIds: [],
          },
        });

        res.status(200).json({ derivedDocument: updated });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /derived-documents/:docId/refresh error:', error);
        res.status(500).json({ error: 'Failed to refresh derived document' });
      }
    },
  );
}
