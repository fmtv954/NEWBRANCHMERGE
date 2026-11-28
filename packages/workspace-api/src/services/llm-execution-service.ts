import crypto from 'node:crypto';
import type { Router, Response } from 'express';
import { z } from 'zod';
import {
  buildAdaptiveBranchContext,
  buildSideBranchSystemPrompt,
  findSystemPersona,
  getModelGuideMeta,
  resolveEffectiveThinkingOptions,
  isLikelySafetyRefusal,
  isUncensoredModel,
  sha256Hex,
} from '@librechat/workspace-core';
import type {
  ModelThinkingCapability,
  SideResponseStyle,
  ThinkingEffortOption,
} from '@librechat/workspace-core';
import type { ChatGPTPlanModel } from './chatgpt-plan-service.js';
import { getWorkspacePrisma } from '@librechat/workspace-db';
import { buildOrderedMainTurns } from '../turn-utils.js';
import { resolveChatGPTPlanCredential } from './chatgpt-plan-service.js';
import { executeResearchSearch } from './research-service.js';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

interface ProviderEndpointSpec {
  kind: 'openai_compat' | 'anthropic' | 'google' | 'chatgpt_plan';
  baseUrl: string;
  envVar?: string;
}

const ENDPOINT_SPECS: Record<string, ProviderEndpointSpec> = {
  openai: {
    kind: 'openai_compat',
    baseUrl: 'https://api.openai.com/v1',
    envVar: 'OPENAI_API_KEY',
  },
  'chatgpt plan': {
    kind: 'chatgpt_plan',
    baseUrl: 'https://api.openai.com/v1',
  },
  anthropic: {
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    envVar: 'ANTHROPIC_API_KEY',
  },
  google: {
    kind: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envVar: 'GOOGLE_KEY',
  },
  xai: {
    kind: 'openai_compat',
    baseUrl: 'https://api.x.ai/v1',
    envVar: 'XAI_API_KEY',
  },
  openrouter: {
    kind: 'openai_compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    envVar: 'OPENROUTER_KEY',
  },
  'moonshot ai': {
    kind: 'openai_compat',
    baseUrl: 'https://api.moonshot.ai/v1',
    envVar: 'MOONSHOT_API_KEY',
  },
  'z.ai (glm)': {
    kind: 'openai_compat',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    envVar: 'ZAI_API_KEY',
  },
  'venice ai': {
    kind: 'openai_compat',
    baseUrl: 'https://api.venice.ai/api/v1',
    envVar: 'VENICE_API_KEY',
  },
  'featherless ai': {
    kind: 'openai_compat',
    baseUrl: 'https://api.featherless.ai/v1',
    envVar: 'FEATHERLESS_API_KEY',
  },
  arliai: {
    kind: 'openai_compat',
    baseUrl: 'https://api.arliai.com/v1',
    envVar: 'ARLIAI_API_KEY',
  },
  refuseless: {
    kind: 'openai_compat',
    baseUrl: 'https://api.refuseless.com/v1',
    envVar: 'REFUSELESS_API_KEY',
  },
  'novita ai': {
    kind: 'openai_compat',
    baseUrl: 'https://api.novita.ai/v3/openai',
    envVar: 'NOVITA_API_KEY',
  },
  'local ollama': {
    kind: 'openai_compat',
    baseUrl: process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434/v1',
  },
};

export interface ModelExecutionResult {
  text: string;
  keyMissing: boolean;
  isUncensored: boolean;
  isRefusal: boolean;
  latencyMs: number;
  inputTokensEst: number;
  outputTokensEst: number;
}

async function resolveEndpointCredential(
  deps: LibreChatBridgeDeps,
  userId: string,
  endpoint: string,
): Promise<{
  apiKey: string | null;
  baseUrlOverride?: string;
  accountId?: string;
  models?: ChatGPTPlanModel[];
}> {
  if (endpoint.trim().toLowerCase() === 'chatgpt plan') {
    const plan = await resolveChatGPTPlanCredential(deps, userId);
    return { apiKey: plan?.access ?? null, accountId: plan?.accountId, models: plan?.models };
  }
  const saved = await deps.getUserKeyValues?.(userId, endpoint);
  if (saved) {
    if (typeof saved.access === 'string' && saved.access.trim()) {
      return {
        apiKey: saved.access.trim(),
      };
    }
    if (typeof saved.apiKey === 'string' && saved.apiKey.trim()) {
      return {
        apiKey: saved.apiKey.trim(),
        baseUrlOverride:
          typeof saved.baseURL === 'string' && saved.baseURL.trim()
            ? saved.baseURL.trim()
            : undefined,
      };
    }
  }

  const spec = ENDPOINT_SPECS[endpoint.trim().toLowerCase()];
  if (spec?.envVar) {
    const rawEnv = process.env[spec.envVar]?.trim();
    if (rawEnv && !rawEnv.startsWith('user_provided')) {
      return { apiKey: rawEnv };
    }
  }
  if (endpoint.trim().toLowerCase() === 'google') {
    const geminiEnv = process.env.GEMINI_API_KEY?.trim();
    if (geminiEnv && !geminiEnv.startsWith('user_provided')) {
      return { apiKey: geminiEnv };
    }
  }
  if (endpoint.trim().toLowerCase() === 'local ollama') {
    return { apiKey: 'ollama' };
  }
  return { apiKey: null };
}

export async function executeUnifiedModelCall(input: {
  deps: LibreChatBridgeDeps;
  userId: string;
  endpoint: string;
  modelId: string;
  systemPrompt: string;
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  thinkingLevel?: string | null;
}): Promise<ModelExecutionResult> {
  const startedAt = Date.now();
  const normEndpoint = input.endpoint.trim().toLowerCase();
  const spec = ENDPOINT_SPECS[normEndpoint] ?? {
    kind: 'openai_compat' as const,
    baseUrl: 'https://api.openai.com/v1',
  };
  const meta = getModelGuideMeta(input.endpoint, input.modelId);
  if (!meta.apiAvailable) {
    throw new Error('MODEL_API_UNAVAILABLE');
  }
  const cred = await resolveEndpointCredential(input.deps, input.userId, input.endpoint);
  let thinking: ModelThinkingCapability = meta.thinking;
  const liveModel = cred.models?.find((model) => model.slug === input.modelId);
  if (cred.models?.length && !liveModel) {
    throw new Error('MODEL_NOT_AVAILABLE_FOR_ACCOUNT');
  }
  if (liveModel) {
    const supportedEfforts: ThinkingEffortOption[] = [];
    for (const effort of liveModel.reasoningEfforts) {
      if (effort === 'none' || effort === 'off') supportedEfforts.push('off');
      else if (effort === 'low' || effort === 'medium' || effort === 'high')
        supportedEfforts.push(effort);
      else if (effort === 'xhigh' || effort === 'max') supportedEfforts.push('ultra');
    }
    thinking = {
      supportsThinking: supportedEfforts.some((effort) => effort !== 'off'),
      supportedEfforts: [...new Set(supportedEfforts)],
      strictReasoningNoTemperature:
        meta.thinking.strictReasoningNoTemperature || !supportedEfforts.includes('off'),
      ultraWireValue: liveModel.reasoningEfforts.includes('max') ? 'max' : 'xhigh',
    };
  }
  const allowedEfforts = resolveEffectiveThinkingOptions(thinking, 'work');
  const activeEffort = allowedEfforts.find(
    (effort) => effort !== 'off' && effort === input.thinkingLevel,
  );
  const mappedEffort =
    activeEffort === 'ultra' ? (thinking.ultraWireValue ?? 'high') : activeEffort;
  const includeTemperature =
    !thinking.strictReasoningNoTemperature && typeof input.temperature === 'number';
  const uncensored = isUncensoredModel(input.endpoint, input.modelId);

  const inputChars =
    input.systemPrompt.length + input.messages.reduce((acc, m) => acc + m.content.length, 0);
  const inputTokensEst = Math.max(1, Math.ceil(inputChars / 4));

  if (!cred.apiKey) {
    const notice = [
      `> **API Key Required for \`${input.endpoint}\` (\`${input.modelId}\`)**`,
      `> Click the key icon in the Unified Model Picker (or **Manage API Keys**) to save your \`${input.endpoint}\` credential.`,
    ].join('\n');
    return {
      text: notice,
      keyMissing: true,
      isUncensored: uncensored,
      isRefusal: false,
      latencyMs: Date.now() - startedAt,
      inputTokensEst,
      outputTokensEst: Math.ceil(notice.length / 4),
    };
  }

  const baseUrl = (cred.baseUrlOverride ?? spec.baseUrl).replace(/\/$/, '');

  try {
    let outputText = '';

    if (spec.kind === 'anthropic') {
      const resp = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': cred.apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          model: input.modelId,
          max_tokens: input.maxOutputTokens ?? 2048,
          ...(includeTemperature && !activeEffort ? { temperature: input.temperature } : {}),
          ...(activeEffort
            ? { thinking: { type: 'adaptive' }, output_config: { effort: mappedEffort } }
            : {}),
          ...(input.systemPrompt.trim() ? { system: input.systemPrompt.trim() } : {}),
          messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`Anthropic HTTP ${resp.status}: ${errBody.slice(0, 220)}`);
      }
      const data = (await resp.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      outputText = (data.content ?? [])
        .map((c) => (c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
        .filter(Boolean)
        .join('\n\n');
    } else if (spec.kind === 'google') {
      const url = `${baseUrl}/models/${encodeURIComponent(input.modelId)}:generateContent?key=${encodeURIComponent(cred.apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          ...(input.systemPrompt.trim()
            ? { systemInstruction: { parts: [{ text: input.systemPrompt.trim() }] } }
            : {}),
          contents: input.messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
          generationConfig: {
            ...(typeof input.temperature === 'number' ? { temperature: input.temperature } : {}),
            ...(typeof input.maxOutputTokens === 'number'
              ? { maxOutputTokens: input.maxOutputTokens }
              : {}),
            ...(activeEffort
              ? {
                  thinkingConfig: {
                    thinkingBudget: { off: 0, low: 1024, medium: 4096, high: 12288, ultra: 24576 }[
                      activeEffort
                    ],
                  },
                }
              : {}),
            ...(thinking.supportsThinking &&
            allowedEfforts.includes('off') &&
            input.thinkingLevel === 'off'
              ? { thinkingConfig: { thinkingBudget: 0 } }
              : {}),
          },
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`Google Gemini HTTP ${resp.status}: ${errBody.slice(0, 220)}`);
      }
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      outputText = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    } else if (spec.kind === 'chatgpt_plan') {
      const resp = await fetch(`${baseUrl}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cred.apiKey}`,
          'Content-Type': 'application/json',
          ...(cred.accountId ? { 'chatgpt-account-id': cred.accountId } : {}),
        },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          model: input.modelId,
          ...(mappedEffort ? { reasoning: { effort: mappedEffort } } : {}),
          ...(includeTemperature ? { temperature: input.temperature } : {}),
          store: false,
          stream: true,
          ...(input.systemPrompt.trim() ? { instructions: input.systemPrompt.trim() } : {}),
          input: input.messages.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`ChatGPT Plan HTTP ${resp.status}: ${errBody.slice(0, 220)}`);
      }
      const rawSse = await resp.text();
      for (const line of rawSse.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as { type?: string; delta?: string };
          if (parsed.type === 'response.output_text.delta' && typeof parsed.delta === 'string') {
            outputText += parsed.delta;
          }
        } catch {
          // ignore
        }
      }
    } else {
      // OpenAI-compatible (`/chat/completions`) — OpenAI, xAI, OpenRouter, Venice AI, Featherless AI, ArliAI, Refuseless, Novita AI, Local Ollama
      const isOSeries = /^o[134](?:-|$)/i.test(input.modelId);
      const chatMessages: Array<{ role: string; content: string }> = [];
      if (input.systemPrompt.trim()) {
        chatMessages.push({
          role: isOSeries ? 'developer' : 'system',
          content: input.systemPrompt.trim(),
        });
      }
      for (const m of input.messages) {
        chatMessages.push({ role: m.role, content: m.content });
      }

      const bodyPayload: Record<string, unknown> = {
        model: input.modelId,
        messages: chatMessages,
      };
      if (!isOSeries && includeTemperature) {
        bodyPayload.temperature = input.temperature;
      }
      if (typeof input.maxOutputTokens === 'number') {
        if (isOSeries) {
          bodyPayload.max_completion_tokens = input.maxOutputTokens;
        } else {
          bodyPayload.max_tokens = input.maxOutputTokens;
        }
      }
      if (mappedEffort) {
        bodyPayload.reasoning_effort = mappedEffort;
      }

      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cred.apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify(bodyPayload),
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`${input.endpoint} HTTP ${resp.status}: ${errBody.slice(0, 220)}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      outputText = data.choices?.[0]?.message?.content?.trim() ?? '';
    }

    const finalText = outputText.trim() || '(Empty response returned by provider.)';
    return {
      text: finalText,
      keyMissing: false,
      isUncensored: uncensored,
      isRefusal: !uncensored && isLikelySafetyRefusal(finalText),
      latencyMs: Date.now() - startedAt,
      inputTokensEst,
      outputTokensEst: Math.max(1, Math.ceil(finalText.length / 4)),
    };
  } catch {
    // Provider bodies can contain prompts or credentials; never persist them in assistant text.
    return {
      text: '> Provider request failed. Check the provider connection and try again.',
      keyMissing: false,
      isUncensored: uncensored,
      isRefusal: false,
      latencyMs: Date.now() - startedAt,
      inputTokensEst,
      outputTokensEst: 24,
    };
  }
}

export interface InlineCitationItem {
  index: number;
  evidenceItemId: string;
  title: string;
  url: string;
  domain: string;
  snippet: string;
  engineTag: string;
}

async function runInlineWebSearch(input: {
  deps: LibreChatBridgeDeps;
  projectId: string;
  userId: string;
  query: string;
  maxOps: number;
  searchTier: 'regular' | 'extensive';
  allowByok?: boolean;
  allowManaged?: boolean;
}): Promise<{
  citations: InlineCitationItem[];
  evidenceMarkdown: string;
  searchRouteUsed: string;
}> {
  const result = await executeResearchSearch(input.deps, {
    userId: input.userId,
    query: input.query,
    searchTier: input.searchTier,
    maxOps: input.maxOps,
    surfaceMode: 'work',
    allowByok: input.allowByok,
    allowManaged: input.allowManaged,
  });
  const prisma = getWorkspacePrisma();
  const citations: InlineCitationItem[] = [];
  for (const source of result.evidence) {
    const evidence = await prisma.evidenceItem.create({
      data: {
        ...source,
        projectId: input.projectId,
        userId: input.userId,
      },
    });
    citations.push({
      index: citations.length + 1,
      evidenceItemId: evidence.id,
      title: source.title,
      url: source.url,
      domain: source.domain,
      snippet: source.excerpt,
      engineTag: source.engineTag,
    });
  }
  return {
    citations,
    evidenceMarkdown: citations
      .map((c) => `[${c.index}] ${c.title} (${c.url})\n${c.snippet}`)
      .join('\n\n'),
    searchRouteUsed: result.searchRouteUsed,
  };
}

export function mountLlmExecutionRoutes(router: Router, deps: LibreChatBridgeDeps): void {
  // 1. List Side-Branch Messages (with revision groups for v1/v2 history)
  router.get(
    '/branches/:branchId/messages',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const branch = await prisma.workspaceBranch.findFirst({
          where: { id: String(req.params.branchId), userId },
        });
        if (!branch) {
          res.status(404).json({ error: 'Branch not found' });
          return;
        }
        const allRows = await prisma.branchMessage.findMany({
          where: { branchId: branch.id },
          orderBy: [{ createdAt: 'asc' }, { versionNumber: 'asc' }],
        });
        const activeMessages = allRows.filter((m) => m.isActiveVersion);
        res.status(200).json({ branch, messages: activeMessages, allVersions: allRows });
      } catch (error) {
        deps.logger?.error?.('[workspace] GET /branches/:branchId/messages error:', error);
        res.status(500).json({ error: 'Failed to load branch messages' });
      }
    },
  );

  // 2. Context Inspector Sheet Preview (`GET /branches/:branchId/context-preview`)
  router.get(
    '/branches/:branchId/context-preview',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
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
        const governor = buildAdaptiveBranchContext({
          mode: (branch.contextMode as 'smart' | 'full' | 'minimal') ?? 'smart',
          mainTurnsUpToFork: mainTurns,
          parentMessageId: branch.parentMessageId ?? '',
          selectedQuoteText: branch.selectedQuoteText,
          projectInstructions: branch.project.instructions,
          branchModel: branch.modelName ?? 'gpt-4.1',
        });

        const persona = findSystemPersona(branch.personaId);
        res.status(200).json({
          branchId: branch.id,
          contextMode: branch.contextMode,
          originUpdated: branch.originUpdated,
          modelEndpoint: branch.modelEndpoint ?? 'openAI',
          modelName: branch.modelName ?? 'gpt-4.1',
          persona,
          branchInstructions: branch.customInstructions ?? null,
          projectInstructions: branch.project.instructions ?? null,
          governor,
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] GET /context-preview error:', error);
        res.status(500).json({ error: 'Failed to build context preview' });
      }
    },
  );

  // Promote isolated branch instructions to Main Project instructions
  router.post(
    '/branches/:branchId/promote-instructions',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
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
        const combined = [branch.project.instructions, branch.customInstructions]
          .filter((s): s is string => Boolean(s && s.trim()))
          .join('\n\n');
        const updatedProject = await prisma.workspaceProject.update({
          where: { id: branch.projectId },
          data: { instructions: combined },
        });
        res.status(200).json({ project: updatedProject });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /promote-instructions error:', error);
        res.status(500).json({ error: 'Failed to promote branch instructions' });
      }
    },
  );

  // Sync updated Main origin onto Side Branch (`Origin updated · Sync`)
  router.post(
    '/branches/:branchId/sync-origin',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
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
        const governor = buildAdaptiveBranchContext({
          mode: (branch.contextMode as 'smart' | 'full' | 'minimal') ?? 'smart',
          mainTurnsUpToFork: mainTurns,
          parentMessageId: branch.parentMessageId ?? '',
          selectedQuoteText: branch.selectedQuoteText,
          projectInstructions: branch.project.instructions,
          branchModel: branch.modelName ?? 'gpt-4.1',
        });
        const updated = await prisma.workspaceBranch.update({
          where: { id: branch.id },
          data: {
            originUpdated: false,
            contextTelemetryJson: {
              strategy: governor.strategy,
              ...governor.telemetry,
              cacheHints: governor.cacheHints,
            },
          },
        });
        res.status(200).json({ branch: updated, governor });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /sync-origin error:', error);
        res.status(500).json({ error: 'Failed to sync branch origin' });
      }
    },
  );

  // 3. Send Live Message in Side Branch (JSON + SSE support, Adaptive Context Governor + Anti-Repetition + $0 Search)
  router.post(
    '/branches/:branchId/messages',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        content: z.string().min(1).max(32_000),
        modelEndpoint: z.string().optional(),
        modelName: z.string().optional(),
        personaId: z.string().optional(),
        customPersonaPrompt: z.string().max(8000).optional(),
        branchInstructions: z.string().max(8000).optional(),
        responseStyle: z.enum(['direct', 'balanced', 'deep']).optional(),
        thinkingLevel: z.enum(['off', 'low', 'medium', 'high', 'ultra']).optional(),
        temperature: z.number().min(0).max(2).nullable().optional(),
        maxOutputTokens: z.number().int().min(64).max(32768).nullable().optional(),
        searchTier: z.enum(['off', 'regular', 'extensive']).optional(),
        webSearchMode: z.enum(['off', 'standard', 'byok', 'research_plus']).default('off'),
        maxSearchOperations: z.number().int().min(1).max(10).default(5),
        stream: z.boolean().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid side-branch message payload' });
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

        const effectiveEndpoint = parsed.data.modelEndpoint ?? branch.modelEndpoint ?? 'openAI';
        const effectiveModel = parsed.data.modelName ?? branch.modelName ?? 'gpt-4.1';
        const effectivePersonaId = parsed.data.personaId ?? branch.personaId ?? 'default';
        const effectiveStyle: SideResponseStyle =
          parsed.data.responseStyle ?? (branch.responseStyle as SideResponseStyle) ?? 'balanced';
        const effectiveTemp =
          parsed.data.temperature !== undefined ? parsed.data.temperature : branch.temperature;
        const effectiveMaxTokens =
          parsed.data.maxOutputTokens !== undefined
            ? parsed.data.maxOutputTokens
            : branch.maxOutputTokens;

        // Build governed Main reference context
        const convoId = branch.parentConversationId ?? branch.project.mainConversationId;
        const rawMessages = convoId ? await deps.getMessagesByConversation(userId, convoId) : [];
        const mainTurns = buildOrderedMainTurns(rawMessages, branch.parentMessageId);
        const governor = buildAdaptiveBranchContext({
          mode: (branch.contextMode as 'smart' | 'full' | 'minimal') ?? 'smart',
          mainTurnsUpToFork: mainTurns,
          parentMessageId: branch.parentMessageId ?? '',
          selectedQuoteText: branch.selectedQuoteText,
          projectInstructions: branch.project.instructions,
          branchModel: effectiveModel,
        });

        const referenceContextBlock = governor.messages
          .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
          .join('\n\n');

        // Optional Standard $0 Web Search
        let citations: InlineCitationItem[] = [];
        let evidenceMarkdownBlock = '';
        let searchRouteUsed = 'off';
        const searchTier =
          parsed.data.searchTier ?? (parsed.data.webSearchMode === 'off' ? 'off' : 'regular');
        const effectiveSearchTier =
          parsed.data.searchTier ??
          (['byok', 'research_plus'].includes(parsed.data.webSearchMode)
            ? 'extensive'
            : searchTier);
        if (effectiveSearchTier !== 'off') {
          const searchOut = await runInlineWebSearch({
            deps,
            searchTier: effectiveSearchTier,
            allowByok: parsed.data.webSearchMode !== 'research_plus',
            allowManaged: parsed.data.webSearchMode !== 'byok',
            projectId: branch.projectId,
            userId,
            query: parsed.data.content,
            maxOps: parsed.data.maxSearchOperations,
          });
          citations = searchOut.citations;
          evidenceMarkdownBlock = searchOut.evidenceMarkdown;
          searchRouteUsed = searchOut.searchRouteUsed;
        }

        const priorBranchMsgs = await prisma.branchMessage.findMany({
          where: { branchId: branch.id, isActiveVersion: true },
          orderBy: { createdAt: 'asc' },
        });

        const userMsg = await prisma.branchMessage.create({
          data: {
            branchId: branch.id,
            projectId: branch.projectId,
            userId,
            role: 'user',
            contentMarkdown: parsed.data.content,
            revisionGroupId: `grp_${crypto.randomUUID()}`,
            versionNumber: 1,
            isActiveVersion: true,
          },
        });

        const systemPrompt = buildSideBranchSystemPrompt({
          branchName: branch.title,
          focusQuote: branch.selectedQuoteText,
          referenceContextBlock,
          personaId: effectivePersonaId,
          customPersonaPrompt: parsed.data.customPersonaPrompt,
          branchInstructions: parsed.data.branchInstructions ?? branch.customInstructions,
          responseStyle: effectiveStyle,
          evidenceMarkdownBlock,
        });

        const llmResult = await executeUnifiedModelCall({
          deps,
          userId,
          endpoint: effectiveEndpoint,
          modelId: effectiveModel,
          systemPrompt,
          messages: [
            ...priorBranchMsgs.map((m) => ({
              role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
              content: m.contentMarkdown,
            })),
            { role: 'user', content: parsed.data.content },
          ],
          temperature: effectiveTemp,
          maxOutputTokens: effectiveMaxTokens,
          thinkingLevel: parsed.data.thinkingLevel ?? branch.effortLevel,
        });

        const telemetry = {
          strategy: governor.strategy,
          savingsPercentVsFullChat: governor.telemetry.estimatedSavingsPct,
          inputTokensEst: llmResult.inputTokensEst,
          outputTokensEst: llmResult.outputTokensEst,
          latencyMs: llmResult.latencyMs,
          sourcesCount: citations.length,
          searchRouteUsed,
          directCostUsd: 0,
          keyMissing: llmResult.keyMissing,
        };

        const assistantMsg = await prisma.branchMessage.create({
          data: {
            branchId: branch.id,
            projectId: branch.projectId,
            userId,
            role: 'assistant',
            contentMarkdown: llmResult.text,
            revisionGroupId: `grp_${crypto.randomUUID()}`,
            versionNumber: 1,
            isActiveVersion: true,
            modelEndpoint: effectiveEndpoint,
            modelName: effectiveModel,
            personaId: effectivePersonaId,
            responseStyle: effectiveStyle,
            thinkingLevel: parsed.data.thinkingLevel ?? branch.effortLevel ?? null,
            isUncensored: llmResult.isUncensored,
            citationsJson: citations.length > 0 ? (citations as unknown as object) : undefined,
            telemetryJson: telemetry,
          },
        });

        await prisma.workspaceBranch.update({
          where: { id: branch.id },
          data: {
            modelEndpoint: effectiveEndpoint,
            modelName: effectiveModel,
            personaId: effectivePersonaId,
            responseStyle: effectiveStyle,
            ...(parsed.data.branchInstructions !== undefined
              ? { customInstructions: parsed.data.branchInstructions }
              : {}),
            ...(effectiveTemp !== undefined ? { temperature: effectiveTemp } : {}),
            ...(effectiveMaxTokens !== undefined ? { maxOutputTokens: effectiveMaxTokens } : {}),
            contextTelemetryJson: {
              strategy: governor.strategy,
              ...governor.telemetry,
              cacheHints: governor.cacheHints,
            },
          },
        });

        const wantsSse = parsed.data.stream || req.headers.accept?.includes('text/event-stream');
        if (wantsSse) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.write(`data: ${JSON.stringify({ type: 'user_message', message: userMsg })}\n\n`);
          res.write(
            `data: ${JSON.stringify({ type: 'assistant_message', message: assistantMsg, telemetry })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.status(201).json({
          userMessage: userMsg,
          assistantMessage: assistantMsg,
          telemetry,
          citations,
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /branches/:branchId/messages error:', error);
        res.status(500).json({ error: 'Failed to send side-branch message' });
      }
    },
  );

  // 4. Regenerate Side-Branch Assistant Reply in Place (preserving v1/v2 SideReplyHistory)
  router.post(
    '/branches/:branchId/messages/:messageId/regenerate',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        modelEndpoint: z.string().optional(),
        modelName: z.string().optional(),
        personaId: z.string().optional(),
        responseStyle: z.enum(['direct', 'balanced', 'deep']).optional(),
        thinkingLevel: z.enum(['off', 'low', 'medium', 'high', 'ultra']).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid regenerate payload' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const targetMsg = await prisma.branchMessage.findFirst({
          where: {
            id: String(req.params.messageId),
            branchId: String(req.params.branchId),
            userId,
          },
        });
        if (!targetMsg || targetMsg.role !== 'assistant') {
          res.status(404).json({ error: 'Target assistant message not found' });
          return;
        }

        const branch = await prisma.workspaceBranch.findFirstOrThrow({
          where: { id: targetMsg.branchId, userId },
          include: { project: true },
        });

        const priorActive = await prisma.branchMessage.findMany({
          where: {
            branchId: branch.id,
            isActiveVersion: true,
            createdAt: { lt: targetMsg.createdAt },
          },
          orderBy: { createdAt: 'asc' },
        });

        const groupSiblings = await prisma.branchMessage.findMany({
          where: { branchId: branch.id, revisionGroupId: targetMsg.revisionGroupId },
          orderBy: { versionNumber: 'desc' },
        });
        const nextVersion = (groupSiblings[0]?.versionNumber ?? 1) + 1;

        const effectiveEndpoint =
          parsed.data.modelEndpoint ?? targetMsg.modelEndpoint ?? branch.modelEndpoint ?? 'openAI';
        const effectiveModel =
          parsed.data.modelName ?? targetMsg.modelName ?? branch.modelName ?? 'gpt-4.1';
        const effectivePersonaId =
          parsed.data.personaId ?? targetMsg.personaId ?? branch.personaId ?? 'default';
        const effectiveStyle: SideResponseStyle =
          parsed.data.responseStyle ?? (targetMsg.responseStyle as SideResponseStyle) ?? 'balanced';

        const convoId = branch.parentConversationId ?? branch.project.mainConversationId;
        const rawMessages = convoId ? await deps.getMessagesByConversation(userId, convoId) : [];
        const mainTurns = buildOrderedMainTurns(rawMessages, branch.parentMessageId);
        const governor = buildAdaptiveBranchContext({
          mode: (branch.contextMode as 'smart' | 'full' | 'minimal') ?? 'smart',
          mainTurnsUpToFork: mainTurns,
          parentMessageId: branch.parentMessageId ?? '',
          selectedQuoteText: branch.selectedQuoteText,
          projectInstructions: branch.project.instructions,
          branchModel: effectiveModel,
        });

        const systemPrompt = buildSideBranchSystemPrompt({
          branchName: branch.title,
          focusQuote: branch.selectedQuoteText,
          referenceContextBlock: governor.messages
            .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
            .join('\n\n'),
          personaId: effectivePersonaId,
          branchInstructions: branch.customInstructions,
          responseStyle: effectiveStyle,
        });

        const llmResult = await executeUnifiedModelCall({
          deps,
          userId,
          endpoint: effectiveEndpoint,
          modelId: effectiveModel,
          systemPrompt,
          messages: priorActive.map((m) => ({
            role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            content: m.contentMarkdown,
          })),
          temperature: branch.temperature,
          maxOutputTokens: branch.maxOutputTokens,
          thinkingLevel: parsed.data.thinkingLevel ?? targetMsg.thinkingLevel,
        });

        const created = await prisma.$transaction(async (tx) => {
          await tx.branchMessage.updateMany({
            where: { branchId: branch.id, revisionGroupId: targetMsg.revisionGroupId },
            data: { isActiveVersion: false },
          });
          return tx.branchMessage.create({
            data: {
              branchId: branch.id,
              projectId: branch.projectId,
              userId,
              role: 'assistant',
              contentMarkdown: llmResult.text,
              revisionGroupId: targetMsg.revisionGroupId,
              versionNumber: nextVersion,
              isActiveVersion: true,
              modelEndpoint: effectiveEndpoint,
              modelName: effectiveModel,
              personaId: effectivePersonaId,
              responseStyle: effectiveStyle,
              thinkingLevel: parsed.data.thinkingLevel ?? targetMsg.thinkingLevel,
              isUncensored: llmResult.isUncensored,
              telemetryJson: {
                strategy: governor.strategy,
                savingsPercentVsFullChat: governor.telemetry.estimatedSavingsPct,
                inputTokensEst: llmResult.inputTokensEst,
                outputTokensEst: llmResult.outputTokensEst,
                latencyMs: llmResult.latencyMs,
                keyMissing: llmResult.keyMissing,
              },
            },
          });
        });

        const versions = await prisma.branchMessage.findMany({
          where: { branchId: branch.id, revisionGroupId: targetMsg.revisionGroupId },
          orderBy: { versionNumber: 'asc' },
        });

        res.status(200).json({ message: created, versions });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /branches/messages/regenerate error:', error);
        res.status(500).json({ error: 'Failed to regenerate side-branch reply' });
      }
    },
  );

  // Switch active version on a Side-Branch reply (`v1` <-> `v2`)
  router.post(
    '/branches/:branchId/messages/:messageId/select-version',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const target = await prisma.branchMessage.findFirst({
          where: {
            id: String(req.params.messageId),
            branchId: String(req.params.branchId),
            userId,
          },
        });
        if (!target) {
          res.status(404).json({ error: 'Branch message version not found' });
          return;
        }
        await prisma.$transaction([
          prisma.branchMessage.updateMany({
            where: { branchId: target.branchId, revisionGroupId: target.revisionGroupId },
            data: { isActiveVersion: false },
          }),
          prisma.branchMessage.update({
            where: { id: target.id },
            data: { isActiveVersion: true },
          }),
        ]);
        res.status(200).json({ activeMessageId: target.id });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /select-version error:', error);
        res.status(500).json({ error: 'Failed to select reply version' });
      }
    },
  );

  // 5. Main Chat Inline Raw BlockNote Revisions (`GET` / `POST` / `restore` / `regenerate`)
  router.get(
    '/messages/:messageId/revisions',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const messageId = String(req.params.messageId);
        const revisions = await prisma.messageRevision.findMany({
          where: { messageId, userId },
          orderBy: { versionNumber: 'asc' },
        });
        const undoableMerge = await prisma.mergeRecord.findFirst({
          where: {
            targetMessageId: messageId,
            userId,
            undoneAt: null,
          },
          orderBy: { createdAt: 'desc' },
        });
        const hadUncensoredMerge = revisions.some(
          (r) => r.sourceAction === 'branch_merge' && r.isUncensored,
        );
        res.status(200).json({ revisions, undoableMerge, hadUncensoredMerge });
      } catch (error) {
        deps.logger?.error?.('[workspace] GET /messages/:messageId/revisions error:', error);
        res.status(500).json({ error: 'Failed to load message revisions' });
      }
    },
  );

  router.post(
    '/messages/:messageId/revisions',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        projectId: z.string().min(1),
        conversationId: z.string().min(1),
        updatedMarkdown: z.string(),
        expectedTextDigest: z.string().optional(),
        sourceAction: z
          .enum(['user_edit', 'branch_merge', 'regenerate', 'undo'])
          .default('user_edit'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid message revision payload' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const messageId = String(req.params.messageId);
        const project = await prisma.workspaceProject.findFirst({
          where: { id: parsed.data.projectId, userId },
        });
        if (!project) {
          res.status(404).json({ error: 'Project not found' });
          return;
        }

        const currentMsg = await deps.getMessageById(userId, messageId);
        const previousMarkdown = currentMsg?.text ?? '';

        if (previousMarkdown.trim() === parsed.data.updatedMarkdown.trim()) {
          const existingRevs = await prisma.messageRevision.findMany({
            where: { messageId, userId },
            orderBy: { versionNumber: 'asc' },
          });
          res.status(200).json({ unchanged: true, revisions: existingRevs });
          return;
        }

        await deps.updateMessageText(userId, messageId, parsed.data.updatedMarkdown);

        const existingCount = await prisma.messageRevision.count({ where: { messageId, userId } });
        if (existingCount === 0 && previousMarkdown.trim().length > 0) {
          await prisma.messageRevision.create({
            data: {
              projectId: project.id,
              conversationId: parsed.data.conversationId,
              messageId,
              userId,
              versionNumber: 1,
              previousMarkdown: null,
              contentMarkdown: previousMarkdown,
              sourceAction: 'user_edit',
            },
          });
        }

        const nextVer = (await prisma.messageRevision.count({ where: { messageId, userId } })) + 1;
        const created = await prisma.messageRevision.create({
          data: {
            projectId: project.id,
            conversationId: parsed.data.conversationId,
            messageId,
            userId,
            versionNumber: nextVer,
            previousMarkdown,
            contentMarkdown: parsed.data.updatedMarkdown,
            sourceAction: parsed.data.sourceAction,
          },
        });

        // Flag active sibling branches forked from this message (`Origin updated · Sync`)
        await prisma.workspaceBranch.updateMany({
          where: {
            projectId: project.id,
            parentMessageId: messageId,
            status: 'active',
          },
          data: { originUpdated: true },
        });

        const revisions = await prisma.messageRevision.findMany({
          where: { messageId, userId },
          orderBy: { versionNumber: 'asc' },
        });

        res.status(201).json({
          revision: created,
          revisions,
          textDigest: sha256Hex(parsed.data.updatedMarkdown),
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /messages/:messageId/revisions error:', error);
        res.status(500).json({ error: 'Failed to save message revision' });
      }
    },
  );

  router.post(
    '/messages/:messageId/revisions/:revisionId/restore',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const messageId = String(req.params.messageId);
        const targetRev = await prisma.messageRevision.findFirst({
          where: { id: String(req.params.revisionId), messageId, userId },
        });
        if (!targetRev) {
          res.status(404).json({ error: 'Revision not found' });
          return;
        }
        const currentMsg = await deps.getMessageById(userId, messageId);
        await deps.updateMessageText(userId, messageId, targetRev.contentMarkdown);

        const nextVer = (await prisma.messageRevision.count({ where: { messageId, userId } })) + 1;
        await prisma.messageRevision.create({
          data: {
            projectId: targetRev.projectId,
            conversationId: targetRev.conversationId,
            messageId,
            userId,
            versionNumber: nextVer,
            previousMarkdown: currentMsg?.text ?? null,
            contentMarkdown: targetRev.contentMarkdown,
            sourceAction: 'undo',
          },
        });
        const revisions = await prisma.messageRevision.findMany({
          where: { messageId, userId },
          orderBy: { versionNumber: 'asc' },
        });
        res.status(200).json({ restoredMarkdown: targetRev.contentMarkdown, revisions });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /revisions/restore error:', error);
        res.status(500).json({ error: 'Failed to restore message revision' });
      }
    },
  );

  // Regenerate a Main Chat assistant reply in place via RegenerateReplyDialog
  router.post(
    '/messages/:messageId/regenerate',
    async (req: AuthenticatedWorkspaceRequest, res: Response) => {
      const schema = z.object({
        projectId: z.string().min(1),
        conversationId: z.string().min(1),
        modelEndpoint: z.string().min(1),
        modelName: z.string().min(1),
        personaId: z.string().optional(),
        thinkingLevel: z.enum(['off', 'low', 'medium', 'high', 'ultra']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid main regenerate payload' });
        return;
      }

      try {
        const prisma = getWorkspacePrisma();
        const userId = req.workspaceUser!.id;
        const messageId = String(req.params.messageId);
        const rawMessages = await deps.getMessagesByConversation(
          userId,
          parsed.data.conversationId,
        );
        const chain = buildOrderedMainTurns(rawMessages, messageId);
        const priorTurns = chain.filter((t) => t.messageId !== messageId);
        const currentMsg = await deps.getMessageById(userId, messageId);
        const previousMarkdown = currentMsg?.text ?? '';

        const persona = findSystemPersona(parsed.data.personaId);
        const llmResult = await executeUnifiedModelCall({
          deps,
          userId,
          endpoint: parsed.data.modelEndpoint,
          modelId: parsed.data.modelName,
          systemPrompt: persona.systemPrompt,
          messages: priorTurns
            .filter((t): t is typeof t & { role: 'user' | 'assistant' } => t.role !== 'system')
            .map((t) => ({ role: t.role, content: t.text })),
          thinkingLevel: parsed.data.thinkingLevel,
        });

        await deps.updateMessageText(userId, messageId, llmResult.text);

        const count = await prisma.messageRevision.count({ where: { messageId, userId } });
        if (count === 0 && previousMarkdown.trim()) {
          await prisma.messageRevision.create({
            data: {
              projectId: parsed.data.projectId,
              conversationId: parsed.data.conversationId,
              messageId,
              userId,
              versionNumber: 1,
              contentMarkdown: previousMarkdown,
              sourceAction: 'user_edit',
            },
          });
        }
        const nextVer = (await prisma.messageRevision.count({ where: { messageId, userId } })) + 1;
        await prisma.messageRevision.create({
          data: {
            projectId: parsed.data.projectId,
            conversationId: parsed.data.conversationId,
            messageId,
            userId,
            versionNumber: nextVer,
            previousMarkdown,
            contentMarkdown: llmResult.text,
            sourceAction: 'regenerate',
            modelEndpoint: parsed.data.modelEndpoint,
            modelName: parsed.data.modelName,
            personaId: parsed.data.personaId ?? 'default',
            isUncensored: llmResult.isUncensored,
          },
        });

        const revisions = await prisma.messageRevision.findMany({
          where: { messageId, userId },
          orderBy: { versionNumber: 'asc' },
        });
        res.status(200).json({
          updatedMarkdown: llmResult.text,
          isUncensored: llmResult.isUncensored,
          isRefusal: llmResult.isRefusal,
          revisions,
        });
      } catch (error) {
        deps.logger?.error?.('[workspace] POST /messages/:messageId/regenerate error:', error);
        res.status(500).json({ error: 'Failed to regenerate main message' });
      }
    },
  );

  // 6. Live 2–4 Model Parallel Compare / Face-Off / Mind-Meld Arena (`POST /arena/compare-run`)
  router.post('/arena/compare-run', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      projectId: z.string().min(1),
      branchId: z.string().optional(),
      promptText: z.string().min(1).max(32_000),
      personaId: z.string().optional(),
      webSearchMode: z.enum(['off', 'standard']).default('off'),
      models: z
        .array(
          z.object({
            trackId: z.string().min(1),
            endpoint: z.string().min(1),
            modelId: z.string().min(1),
            displayName: z.string().optional(),
          }),
        )
        .min(2)
        .max(4),
      analysisMode: z.enum(['none', 'FACE_OFF', 'MIND_MELD']).default('none'),
      criteria: z
        .array(
          z.object({
            name: z.string().min(1),
            weight: z.number().min(1).max(10).default(5),
          }),
        )
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid parallel arena payload' });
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

      const persona = findSystemPersona(parsed.data.personaId);
      let evidenceBlock = '';
      let citations: InlineCitationItem[] = [];
      if (parsed.data.webSearchMode === 'standard') {
        const searchOut = await runInlineWebSearch({
          deps,
          searchTier: 'regular',
          projectId: project.id,
          userId,
          query: parsed.data.promptText,
          maxOps: 5,
        });
        citations = searchOut.citations;
        evidenceBlock = searchOut.evidenceMarkdown;
      }

      const systemPrompt = [
        persona.systemPrompt,
        evidenceBlock ? `<verified_web_sources>\n${evidenceBlock}\n</verified_web_sources>` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      // Execute all 2–4 Frontier & Uncensored models LIVE IN PARALLEL!
      const tracks = await Promise.all(
        parsed.data.models.map(async (m) => {
          const out = await executeUnifiedModelCall({
            deps,
            userId,
            endpoint: m.endpoint,
            modelId: m.modelId,
            systemPrompt,
            messages: [{ role: 'user', content: parsed.data.promptText }],
          });
          return {
            trackId: m.trackId,
            endpoint: m.endpoint,
            modelId: m.modelId,
            displayName: m.displayName ?? `${m.endpoint} / ${m.modelId}`,
            responseText: out.text,
            isUncensored: out.isUncensored,
            keyMissing: out.keyMissing,
            latencyMs: out.latencyMs,
            outputTokensEst: out.outputTokensEst,
          };
        }),
      );

      let differenceAnalysisMarkdown: string | null = null;
      let mindMeldMarkdown: string | null = null;

      if (parsed.data.analysisMode !== 'none') {
        const firstReady = tracks.find((t) => !t.keyMissing) ?? tracks[0]!;
        if (!firstReady.keyMissing) {
          const synthPrompt =
            parsed.data.analysisMode === 'FACE_OFF'
              ? [
                  'Compare the candidate model responses below. Highlight: (1) Key substantive differences in reasoning, tone, and evidence; (2) Which model performed strongest against the criteria and why; (3) Any unique insight present in only one track.',
                  `Prompt: ${parsed.data.promptText}`,
                  parsed.data.criteria ? `Criteria: ${JSON.stringify(parsed.data.criteria)}` : '',
                  ...tracks.map(
                    (t) => `--- ${t.displayName} (${t.trackId}) ---\n${t.responseText}`,
                  ),
                ]
                  .filter(Boolean)
                  .join('\n\n')
              : [
                  'Synthesize the strongest verified arguments, prose, and structured tables across all candidate tracks below into one unified, ready-to-merge deliverable section, noting any factual disagreements.',
                  `Prompt: ${parsed.data.promptText}`,
                  ...tracks.map(
                    (t) => `--- ${t.displayName} (${t.trackId}) ---\n${t.responseText}`,
                  ),
                ].join('\n\n');

          const analysisRes = await executeUnifiedModelCall({
            deps,
            userId,
            endpoint: firstReady.endpoint,
            modelId: firstReady.modelId,
            systemPrompt: 'You are an objective comparative model evaluator and synthesis editor.',
            messages: [{ role: 'user', content: synthPrompt }],
          });
          if (parsed.data.analysisMode === 'FACE_OFF') {
            differenceAnalysisMarkdown = analysisRes.text;
          } else {
            mindMeldMarkdown = analysisRes.text;
          }
        }
      }

      const evaluation = await prisma.evaluationRun.create({
        data: {
          projectId: project.id,
          branchId: parsed.data.branchId ?? null,
          userId,
          kind: parsed.data.analysisMode === 'MIND_MELD' ? 'MIND_MELD' : 'FACE_OFF',
          promptText: parsed.data.promptText,
          criteriaJson: parsed.data.criteria ?? [],
          candidatesJson: tracks,
          synthesizedMarkdown: mindMeldMarkdown ?? differenceAnalysisMarkdown,
        },
      });

      res.status(201).json({
        evaluationId: evaluation.id,
        tracks,
        citations,
        differenceAnalysisMarkdown,
        mindMeldMarkdown,
      });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /arena/compare-run error:', error);
      res.status(500).json({ error: 'Failed to execute parallel model comparison' });
    }
  });
}
