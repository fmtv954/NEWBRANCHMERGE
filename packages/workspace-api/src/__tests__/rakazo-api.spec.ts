import express from 'express';
import request from 'supertest';
import { createWorkspaceRouter } from '../router.js';
import type { PlainLibreChatMessage } from '../types.js';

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
