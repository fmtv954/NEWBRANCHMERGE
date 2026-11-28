import express from 'express';
import request from 'supertest';
import { createWorkspaceRouter } from '../router.js';
import type { LibreChatBridgeDeps, PlainLibreChatMessage } from '../types.js';
import { executeUnifiedModelCall } from '../services/llm-execution-service.js';

describe('@librechat/workspace-api Rakazo parity endpoints', () => {
  const userId = `usr_rakazo_${Date.now()}`;
  const messagesStore = new Map<string, PlainLibreChatMessage>();

  const convoId = `convo_${Date.now()}`;
  const mainMsgId = `msg_main_${Date.now()}`;
  messagesStore.set(mainMsgId, {
    messageId: mainMsgId,
    conversationId: convoId,
    parentMessageId: '00000000-0000-0000-0000-000000000000',
    isCreatedByUser: false,
    text: 'Executive overview.\n\nStarter tier starts at **$29 per month**.\n\nSummary footer.',
    model: 'gpt-4.1',
    endpoint: 'openAI',
  });

  const app = express();
  app.use(express.json());
  app.use(
    '/api/workspace',
    createWorkspaceRouter({
      requireJwtAuth: (req, _res, next) => {
        (req as unknown as { user?: { id: string; emailVerified: boolean } }).user = {
          id: userId,
          emailVerified: true,
        };
        next();
      },
      getMessagesByConversation: async (_u, cid) =>
        [...messagesStore.values()].filter((m) => m.conversationId === cid),
      getMessageById: async (_u, mid) => messagesStore.get(mid) ?? null,
      saveBranchMergeMessage: async (_u, msg) => {
        const stored: PlainLibreChatMessage = { ...msg };
        messagesStore.set(msg.messageId, stored);
        return stored;
      },
      updateMessageText: async (_u, mid, text) => {
        const existing = messagesStore.get(mid);
        if (!existing) return false;
        messagesStore.set(mid, { ...existing, text });
        return true;
      },
      getUserKeyValues: async () => null,
      getUserKeyExpiry: async () => null,
    }),
  );

  it('ensures an isolated project per conversation, runs live side-branch turns + regenerate (v1->v2), merges in place without appending clutter, and supports inline Undo', async () => {
    const ensureRes = await request(app)
      .post('/api/workspace/projects/ensure-for-conversation')
      .send({ conversationId: convoId, title: 'Pricing Audit' })
      .expect(200);

    const projectId: string = ensureRes.body.project.id;
    expect(ensureRes.body.project.mainConversationId).toBe(convoId);

    // Create two sibling branches off the same Main message
    const branchARes = await request(app)
      .post(`/api/workspace/projects/${projectId}/branches`)
      .send({
        title: 'BRANCH - $29 per month',
        parentConversationId: convoId,
        parentMessageId: mainMsgId,
        selectedQuoteText: '$29 per month',
        modelEndpoint: 'Venice AI',
        modelName: 'venice-uncensored',
        personaId: 'research-analyst',
      })
      .expect(201);
    const branchAId: string = branchARes.body.branch.id;

    const branchBRes = await request(app)
      .post(`/api/workspace/projects/${projectId}/branches`)
      .send({
        title: 'BRANCH - Executive overview',
        parentConversationId: convoId,
        parentMessageId: mainMsgId,
        selectedQuoteText: 'Executive overview.',
      })
      .expect(201);
    const branchBId: string = branchBRes.body.branch.id;

    // Send a live message in Branch A
    const sendRes = await request(app)
      .post(`/api/workspace/branches/${branchAId}/messages`)
      .send({
        content: 'Verify annual discount pricing.',
        responseStyle: 'direct',
        thinkingLevel: 'ultra',
      })
      .expect(201);

    expect(sendRes.body.assistantMessage.versionNumber).toBe(1);
    expect(sendRes.body.assistantMessage.isUncensored).toBe(true);
    const assistantMsgId: string = sendRes.body.assistantMessage.id;

    // Regenerate Side-Branch reply in place -> v2
    const regenRes = await request(app)
      .post(`/api/workspace/branches/${branchAId}/messages/${assistantMsgId}/regenerate`)
      .send({
        modelEndpoint: 'Featherless AI',
        modelName: 'huihui-ai/Qwen2.5-72B-Instruct-abliterated',
        personaId: 'thinking-partner',
      })
      .expect(200);
    expect(regenRes.body.message.versionNumber).toBe(2);
    expect(regenRes.body.versions).toHaveLength(2);

    // Execute in-place `replace` merge strategy on Main's message (consuming **...** cleanly!)
    const mergeRes = await request(app)
      .post('/api/workspace/merges/execute-strategy')
      .send({
        projectId,
        branchId: branchAId,
        targetConversationId: convoId,
        targetMessageId: mainMsgId,
        strategy: 'replace',
        incomingMarkdown: '**$19 per month (billed annually)**',
      })
      .expect(200);

    expect(mergeRes.body.updatedMarkdown).toBe(
      'Executive overview.\n\nStarter tier starts at **$19 per month (billed annually)**.\n\nSummary footer.',
    );
    // Main store has ONLY 1 message (updated in place — ZERO appended "Merged from Side Branch" clutter!)
    expect(messagesStore.size).toBe(1);
    expect(messagesStore.get(mainMsgId)?.text).toContain('$19 per month');

    // Sibling Branch B should now report `originUpdated: true` in context-preview
    const ctxPreview = await request(app)
      .get(`/api/workspace/branches/${branchBId}/context-preview`)
      .expect(200);
    expect(ctxPreview.body.originUpdated).toBe(true);

    // Revisions endpoint reflects v1 -> v2 + hadUncensoredMerge + undoableMerge
    const revList = await request(app)
      .get(`/api/workspace/messages/${mainMsgId}/revisions`)
      .expect(200);
    expect(revList.body.revisions.length).toBeGreaterThanOrEqual(2);
    expect(revList.body.hadUncensoredMerge).toBe(true);
    expect(revList.body.undoableMerge.id).toBe(mergeRes.body.mergeRecord.id);

    // 1-click inline Undo restores Main's exact pre-merge text
    const undoRes = await request(app)
      .post(`/api/workspace/merges/${mergeRes.body.mergeRecord.id}/undo`)
      .send({})
      .expect(200);
    expect(undoRes.body.undone).toBe(true);
    expect(messagesStore.get(mainMsgId)?.text).toContain('$29 per month');

    // Live 2–4 model parallel Arena run
    const arenaRes = await request(app)
      .post('/api/workspace/arena/compare-run')
      .send({
        projectId,
        promptText: 'Compare enterprise vs self-serve GTM.',
        models: [
          { trackId: 't1', endpoint: 'openAI', modelId: 'gpt-4.1' },
          { trackId: 't2', endpoint: 'Venice AI', modelId: 'venice-uncensored' },
          { trackId: 't3', endpoint: 'ArliAI', modelId: 'Llama-3.3-70B-Abliterated' },
        ],
      })
      .expect(201);
    expect(arenaRes.body.tracks).toHaveLength(3);
    expect(arenaRes.body.tracks[1].isUncensored).toBe(true);
  });
});

describe('provider-native thinking payloads', () => {
  const deps: LibreChatBridgeDeps = {
    requireJwtAuth: (_req, _res, next) => next(),
    getMessagesByConversation: async () => [],
    getMessageById: async () => null,
    saveBranchMergeMessage: async () => null,
    updateMessageText: async () => false,
    getUserKeyValues: async () => ({ apiKey: 'test-provider-key' }),
  };

  const cases: Array<{
    endpoint: string;
    modelId: string;
    effort: string;
    expected?: string;
    noTemperature?: boolean;
  }> = [
    { endpoint: 'openAI', modelId: 'gpt-6.2-sol', effort: 'ultra', expected: 'xhigh' },
    {
      endpoint: 'openAI',
      modelId: 'gpt-6.2-astra',
      effort: 'ultra',
      expected: 'xhigh',
      noTemperature: true,
    },
    { endpoint: 'openAI', modelId: 'o3', effort: 'high', expected: 'high', noTemperature: true },
    { endpoint: 'openAI', modelId: 'o4-mini', effort: 'ultra', noTemperature: true },
    { endpoint: 'openAI', modelId: 'gpt-4.1', effort: 'ultra' },
    { endpoint: 'openAI', modelId: 'gpt-6.2-sol', effort: 'off' },
    { endpoint: 'xAI', modelId: 'grok-4.7', effort: 'ultra', expected: 'xhigh' },
    { endpoint: 'Moonshot AI', modelId: 'kimi-k3', effort: 'ultra', expected: 'max' },
    { endpoint: 'Z.ai (GLM)', modelId: 'glm-5.3', effort: 'ultra', expected: 'max' },
    { endpoint: 'OpenRouter', modelId: 'qwen/qwen3.8-max', effort: 'medium', expected: 'medium' },
    { endpoint: 'Venice AI', modelId: 'venice-uncensored', effort: 'high' },
    {
      endpoint: 'anthropic',
      modelId: 'claude-opus-5-5',
      effort: 'ultra',
      expected: 'max',
      noTemperature: true,
    },
    { endpoint: 'anthropic', modelId: 'claude-haiku-5-5', effort: 'off' },
    { endpoint: 'google', modelId: 'gemini-4-carbon', effort: 'ultra', expected: '24576' },
    { endpoint: 'google', modelId: 'gemini-3.8-flash', effort: 'off', expected: '0' },
    { endpoint: 'google', modelId: 'gemini-3.8-flash', effort: 'ultra' },
  ];

  afterEach(() => jest.restoreAllMocks());

  it.each(cases)('$endpoint / $modelId sanitizes $effort', async (testCase) => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Done' } }],
          content: [{ type: 'text', text: 'Done' }],
          candidates: [{ content: { parts: [{ text: 'Done' }] } }],
        }),
        { status: 200 },
      ),
    );
    await executeUnifiedModelCall({
      deps,
      userId: 'thinking-user',
      endpoint: testCase.endpoint,
      modelId: testCase.modelId,
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Test' }],
      thinkingLevel: testCase.effort,
      temperature: 0.7,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    if (testCase.endpoint === 'anthropic') {
      if (testCase.expected) {
        expect(payload.thinking).toEqual({ type: 'adaptive' });
        expect(payload.output_config).toEqual({ effort: testCase.expected });
      } else {
        expect(payload).not.toHaveProperty('thinking');
        expect(payload).not.toHaveProperty('output_config');
      }
    } else if (testCase.endpoint === 'google') {
      if (testCase.expected) {
        expect(payload.generationConfig.thinkingConfig).toEqual({
          thinkingBudget: Number(testCase.expected),
        });
      } else {
        expect(payload.generationConfig).not.toHaveProperty('thinkingConfig');
      }
    } else if (testCase.expected) {
      expect(payload.reasoning_effort).toBe(testCase.expected);
    } else {
      expect(payload).not.toHaveProperty('reasoning_effort');
      expect(payload).not.toHaveProperty('reasoning');
    }
    if (testCase.noTemperature) expect(payload).not.toHaveProperty('temperature');
  });

  it('rejects web-only models without resolving credentials or contacting a provider', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    await expect(
      executeUnifiedModelCall({
        deps,
        userId: 'thinking-user',
        endpoint: 'Moonshot AI',
        modelId: 'kimi-k3.1-pro-uncensored',
        systemPrompt: '',
        messages: [],
      }),
    ).rejects.toThrow('MODEL_API_UNAVAILABLE');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never persists arbitrary upstream error bodies in assistant output', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('secret-token private-prompt', { status: 500 }));
    const result = await executeUnifiedModelCall({
      deps,
      userId: 'thinking-user',
      endpoint: 'openAI',
      modelId: 'gpt-4.1',
      systemPrompt: '',
      messages: [],
    });
    expect(result.text).not.toContain('secret-token');
    expect(result.text).not.toContain('private-prompt');
    expect(result.text).toContain('Provider request failed');
  });
  it('uses live Codex capabilities and preserves the selected model and account routing', async () => {
    const planDeps: LibreChatBridgeDeps = {
      ...deps,
      getUserKeyExpiry: async () => ({ expiresAt: 'never' }),
      getUserKeyValues: async () => ({
        access: 'plan-access',
        accountId: 'account-test',
        planModel: 'other-model',
      }),
      updateUserKey: async () => undefined,
    };
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [
              {
                slug: 'live-codex-model',
                visibility: 'list',
                supported_in_api: true,
                supported_reasoning_levels: [{ effort: 'high' }, { effort: 'xhigh' }],
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response('data: {"type":"response.output_text.delta","delta":"Done"}\n\n', {
          status: 200,
        }),
      );
    const result = await executeUnifiedModelCall({
      deps: planDeps,
      userId: 'live-codex-user',
      endpoint: 'ChatGPT Plan',
      modelId: 'live-codex-model',
      systemPrompt: 'Test',
      messages: [{ role: 'user', content: 'Test' }],
      thinkingLevel: 'ultra',
      temperature: 0.7,
    });
    expect(result.text).toBe('Done');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const request = fetchSpy.mock.calls[1][1];
    expect(request?.headers).toMatchObject({ 'chatgpt-account-id': 'account-test' });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: 'live-codex-model',
      reasoning: { effort: 'xhigh' },
    });
    expect(JSON.parse(String(request?.body))).not.toHaveProperty('temperature');
  });
});
