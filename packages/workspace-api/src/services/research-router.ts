import type { Router, Response } from 'express';
import { z } from 'zod';
import { getWorkspacePrisma } from '@librechat/workspace-db';
import { defaultCompanionHub } from '../companion-hub.js';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';
import {
  SEARCH_PROVIDERS,
  ResearchError,
  getResearchConfig,
  updateResearchConfig,
  saveSearchProviderKey,
  researchConfigUpdateSchema,
} from './research-config.js';
import { executeResearchSearch } from './research-service.js';

export type { UnifiedSearchHit } from './research-service.js';
export { deduplicateSearchHits, executeParallelResearchPlusSearch } from './research-service.js';

/**
 * Compatibility Guardrail #9:
 * Managed Browserbase Cloud Browser session helper with `keepAlive: false`, `proxies: false`
 * (avoiding $12/GB proxy burn!), `timeout: 180`, and guaranteed `REQUEST_RELEASE` in `finally`.
 * Never receives local Companion cookies or storageState!
 */
export async function withManagedBrowserbaseSession<T>(
  apiKey: string,
  projectId: string,
  work: (connectUrl: string, sessionId: string) => Promise<T>,
): Promise<{ result: T; durationMinutes: number }> {
  const startedAt = Date.now();
  const createRes = await fetch('https://api.browserbase.com/v1/sessions', {
    method: 'POST',
    headers: {
      'x-bb-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId,
      keepAlive: false,
      proxies: false,
      timeout: 180,
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Browserbase session create failed (${createRes.status})`);
  }
  const session = (await createRes.json()) as { id: string; connectUrl: string };

  try {
    const result = await work(session.connectUrl, session.id);
    const durationMinutes = Math.max(1, Math.ceil((Date.now() - startedAt) / 60_000));
    return { result, durationMinutes };
  } finally {
    await fetch(`https://api.browserbase.com/v1/sessions/${session.id}`, {
      method: 'POST',
      headers: {
        'x-bb-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ projectId, status: 'REQUEST_RELEASE' }),
    }).catch(() => undefined);
  }
}

function respondWithResearchError(res: Response, deps: LibreChatBridgeDeps, error: unknown): void {
  const code = error instanceof ResearchError ? error.code : 'RESEARCH_OPERATION_FAILED';
  deps.logger?.error?.('[workspace] research operation failed', { code });
  res.status(error instanceof ResearchError ? error.status : 500).json({ error: code });
}

export function mountResearchRouterRoutes(router: Router, deps: LibreChatBridgeDeps): void {
  router.post('/companion/control', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const parsed = z
      .object({ action: z.enum(['resume_takeover', 'stop_all']) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_COMPANION_ACTION' });
      return;
    }
    try {
      const method =
        parsed.data.action === 'resume_takeover'
          ? 'playwright.takeover.resume'
          : 'playwright.stopAll';
      const result = await defaultCompanionHub.invokeRpc(req.workspaceUser!.id, method, {});
      res.status(200).json(result);
    } catch (error) {
      respondWithResearchError(res, deps, error);
    }
  });

  router.get('/research/config', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    try {
      res.status(200).json(await getResearchConfig(deps, req.workspaceUser!.id));
    } catch (error) {
      respondWithResearchError(res, deps, error);
    }
  });
  router.put('/research/config', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const parsed = researchConfigUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_RESEARCH_CONFIG' });
      return;
    }
    try {
      res.status(200).json(await updateResearchConfig(deps, req.workspaceUser!.id, parsed.data));
    } catch (error) {
      respondWithResearchError(res, deps, error);
    }
  });

  // Secrets remain on this existing RUM-protected route, never in preferences or status responses.
  router.post('/research/keys', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const parsed = z
      .object({
        provider: z.enum([...SEARCH_PROVIDERS, 'searxng_url']),
        apiKey: z.string().max(512),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_SEARCH_KEY' });
      return;
    }
    try {
      const userId = req.workspaceUser!.id;
      if (parsed.data.provider === 'searxng_url') {
        await updateResearchConfig(deps, userId, { searxngUrl: parsed.data.apiKey || null });
      } else {
        await saveSearchProviderKey(deps, userId, parsed.data.provider, parsed.data.apiKey);
      }
      res.status(200).json({ saved: true, provider: parsed.data.provider });
    } catch (error) {
      respondWithResearchError(res, deps, error);
    }
  });

  router.post('/research/execute', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const parsed = z
      .object({
        projectId: z.string().min(1).optional(),
        branchId: z.string().min(1).optional(),
        query: z.string().trim().min(2).max(2000),
        researchMode: z.enum(['standard', 'research_plus', 'byok']).optional(),
        searchTier: z.enum(['regular', 'extensive']).optional(),
        surfaceMode: z.enum(['chat', 'work']).optional(),
        deepMode: z.boolean().default(false),
        maxLoopOperations: z.number().int().min(1).max(10).optional(),
        readTopPage: z.boolean().optional(),
        allowPaidFallback: z.boolean().default(false),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_RESEARCH_INPUT' });
      return;
    }
    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      let projectId = parsed.data.projectId;
      // Check tenant and branch/project consistency before network, wallet or persistence work.
      const [project, branch] = await Promise.all([
        projectId ? prisma.workspaceProject.findFirst({ where: { id: projectId, userId } }) : null,
        parsed.data.branchId
          ? prisma.workspaceBranch.findFirst({
              where: { id: parsed.data.branchId, userId, project: { userId } },
            })
          : null,
      ]);
      if (
        (projectId && !project) ||
        (parsed.data.branchId && !branch) ||
        (projectId && branch && branch.projectId !== projectId)
      ) {
        res.status(404).json({ error: 'RESEARCH_SCOPE_NOT_FOUND' });
        return;
      }
      projectId = projectId || branch?.projectId;
      const mode = parsed.data.researchMode;
      const tier =
        parsed.data.searchTier ?? (mode && mode !== 'standard' ? 'extensive' : 'regular');
      const result = await executeResearchSearch(deps, {
        userId,
        query: parsed.data.query,
        searchTier: tier,
        maxOps: parsed.data.maxLoopOperations,
        surfaceMode: parsed.data.surfaceMode ?? 'work',
        deepMode: parsed.data.deepMode,
        allowPaidFallback: parsed.data.allowPaidFallback,
        allowByok: mode !== 'research_plus',
        allowManaged: mode !== 'byok',
      });
      const run = await prisma.$transaction(async (tx) => {
        const created = await tx.researchRun.create({
          data: {
            projectId: projectId ?? null,
            branchId: parsed.data.branchId ?? null,
            userId,
            queryText: parsed.data.query,
            researchMode: mode ?? (tier === 'regular' ? 'standard' : 'research_plus'),
            billingRoute: result.billingRoute,
            status: result.pausedForApproval ? 'paused_for_approval' : 'completed',
            loopOperationsUsed: result.operationsUsed,
            maxLoopOperations: parsed.data.maxLoopOperations ?? result.operationsUsed,
            enginesUsed: [...new Set(result.hits.map((hit) => hit.engineTag))],
            totalSupplierMicros: result.supplierMicros,
            totalChargedMicros: result.chargedMicros,
            resultsJson: result.hits.map((hit) => ({ ...hit })),
            completedAt: new Date(),
          },
        });
        if (projectId && result.evidence.length) {
          await tx.evidenceItem.createMany({
            data: result.evidence.map((item) => ({ ...item, projectId, userId })),
          });
        }
        return created;
      });
      res.status(200).json({
        runId: run.id,
        billingRoute: result.billingRoute,
        results: result.hits,
        searchRouteUsed: result.searchRouteUsed,
        operationsUsed: result.operationsUsed,
        chargedMicros: result.chargedMicros.toString(),
        pausedForApproval: result.pausedForApproval,
      });
    } catch (error) {
      respondWithResearchError(res, deps, error);
    }
  });
}
