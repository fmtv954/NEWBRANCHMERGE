import http from 'node:http';
import express from 'express';
import JSZip from 'jszip';
import Stripe from 'stripe';
import request from 'supertest';
import WebSocket from 'ws';
import { closeWorkspacePrisma, getWorkspacePrisma } from '@librechat/workspace-db';
import {
  COMPANION_WS_PATH,
  CompanionWebSocketHub,
  createWorkspaceRouter,
  createWorkspaceWebhookHandler,
  initializeWorkspaceSubsystem,
} from '../index.js';
import type { PlainLibreChatMessage } from '../types.js';

describe('Flagship Branch -> Research -> $19 Table Merge -> Provenance -> .docx Export -> WSS E2E', () => {
  const testUserId = `e2e_user_${Date.now()}`;
  const testWebhookSecret = 'whsec_test_workspace_e2e_secret_key_12345';
  const testStripeKey = 'sk_test_51WorkspaceDummyKeyForWebhookConstructEvent000';

  let server: http.Server;
  let baseUrl: string;
  let wsUrl: string;
  const mongoMessages: PlainLibreChatMessage[] = [];

  beforeAll(async () => {
    process.env.WORKSPACE_DATABASE_URL =
      'postgresql://myuser:mypassword@127.0.0.1:5432/mydatabase?schema=workspace';
    process.env.SEARXNG_INSTANCE_URL = 'http://127.0.0.1:8088';
    process.env.STRIPE_SECRET_KEY = testStripeKey;
    process.env.STRIPE_WEBHOOK_SECRET = testWebhookSecret;

    await initializeWorkspaceSubsystem();

    // Seed a 10-turn Main conversation in the simulated MongoDB bridge to test parentMessageId leaf chaining & Smart Context
    const longFiller =
      'Enterprise security, SSO SAML 2.0, audit logging, and annual pricing evaluation across candidate vendors. '.repeat(
        20,
      );
    for (let i = 1; i <= 10; i++) {
      mongoMessages.push({
        messageId: `main_msg_${i}`,
        conversationId: 'convo_main_1',
        parentMessageId: i === 1 ? '00000000-0000-0000-0000-000000000000' : `main_msg_${i - 1}`,
        text:
          i === 4
            ? `## Budget Policy\n- **Decision**: Target <= $20/seat on annual commitment.\n\n${longFiller}`
            : `Turn ${i}: ${longFiller}`,
        isCreatedByUser: i % 2 === 1,
        model: 'claude-sonnet-4-5',
        createdAt: new Date(Date.now() - (10 - i) * 15_000),
      });
    }

    const app = express();
    app.set('trust proxy', true);
    const hub = new CompanionWebSocketHub();

    const workspaceRouter = createWorkspaceRouter({
      requireJwtAuth: (req, _res, next) => {
        (req as unknown as { user: { id: string; emailVerified: boolean } }).user = {
          id: testUserId,
          emailVerified: true,
        };
        next();
      },
      getMessagesByConversation: async (_uid, convoId) =>
        mongoMessages.filter((m) => m.conversationId === convoId),
      getMessageById: async (_uid, msgId) =>
        mongoMessages.find((m) => m.messageId === msgId) ?? null,
      saveBranchMergeMessage: async (_uid, msg) => {
        const saved: PlainLibreChatMessage = {
          ...msg,
          createdAt: new Date(),
        };
        mongoMessages.push(saved);
        return saved;
      },
      updateMessageText: async (_uid, msgId, text) => {
        const found = mongoMessages.find((m) => m.messageId === msgId);
        if (!found) {
          return false;
        }
        found.text = text;
        return true;
      },
    });

    // Compatibility Guardrail #4: Mount raw-body Stripe webhook BEFORE express.json()!
    app.post(
      '/api/workspace/billing/webhook',
      express.raw({ type: 'application/json', limit: '512kb' }),
      createWorkspaceWebhookHandler(),
    );
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/workspace', workspaceRouter);

    server = http.createServer(app);
    hub.attachToHttpServer(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}${COMPANION_WS_PATH}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const prisma = getWorkspacePrisma();
    await prisma.companionDevice.deleteMany({ where: { userId: testUserId } });
    await prisma.researchRun.deleteMany({ where: { userId: testUserId } });
    await prisma.workspaceProject.deleteMany({ where: { userId: testUserId } });
    await prisma.workspaceBillingAccount.deleteMany({ where: { userId: testUserId } });
    await closeWorkspacePrisma();
  });

  it('grants $0.50 starter credit and idempotently credits $10 Research Plus pack via raw-body Stripe webhook', async () => {
    const uniqueIp = `198.51.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 250) + 1}`;
    const summaryRes = await request(baseUrl)
      .get('/api/workspace/billing/summary')
      .set('X-Forwarded-For', uniqueIp)
      .expect(200);
    expect(summaryRes.body.summary.balanceMicros).toBe('500000'); // $0.50
    expect(summaryRes.body.summary.starterCreditGranted).toBe(true);

    const stripe = new Stripe(testStripeKey);
    const eventPayload = JSON.stringify({
      id: `evt_test_${Date.now()}`,
      object: 'event',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: `cs_test_${testUserId}`,
          object: 'checkout.session',
          payment_status: 'paid',
          payment_intent: `pi_e2e_${testUserId}`,
          metadata: {
            userId: testUserId,
            purchaseKind: 'research_plus_pack',
            packId: 'pack_10',
          },
        },
      },
    });

    const sigHeader = stripe.webhooks.generateTestHeaderString({
      payload: eventPayload,
      secret: testWebhookSecret,
    });

    await request(baseUrl)
      .post('/api/workspace/billing/webhook')
      .set('stripe-signature', sigHeader)
      .set('Content-Type', 'application/json')
      .send(eventPayload)
      .expect(200);

    // Replay identical webhook delivery -> must be idempotent!
    await request(baseUrl)
      .post('/api/workspace/billing/webhook')
      .set('stripe-signature', sigHeader)
      .set('Content-Type', 'application/json')
      .send(eventPayload)
      .expect(200);

    const afterSummary = await request(baseUrl).get('/api/workspace/billing/summary').expect(200);
    expect(afterSummary.body.summary.balanceMicros).toBe('10500000'); // $10.50
  });

  it('executes full Branch -> Smart Context -> $0 SearXNG -> $19 Table Merge -> Provenance -> .docx Export -> Main Chat Leaf Merge -> Undo', async () => {
    // 1. Auto-seed Sample Competitive Brief Project
    const listRes = await request(baseUrl).get('/api/workspace/projects').expect(200);
    expect(listRes.body.projects.length).toBeGreaterThanOrEqual(1);
    const projectId = listRes.body.projects[0].id as string;

    const projRes = await request(baseUrl).get(`/api/workspace/projects/${projectId}`).expect(200);
    const canvas = projRes.body.project.canvases[0];
    const tableBlock = canvas.blocks.find((b: { blockType: string }) => b.blockType === 'table');
    expect(tableBlock.canonicalText).toContain('| Vendor Alpha | $29 |');

    // 2. Create a cross-model side branch (Claude -> GPT-5) & verify Lean Pack + $0 pull tool
    const branchRes = await request(baseUrl)
      .post(`/api/workspace/projects/${projectId}/branches`)
      .send({
        title: 'Verify Vendor Alpha Annual Rate',
        executionMode: 'work',
        contextMode: 'smart',
        researchMode: 'standard',
        parentConversationId: 'convo_main_1',
        parentMessageId: 'main_msg_10',
        selectedQuoteText: '| Vendor Alpha | $29 | SOC 2 Type II | Yes (SAML) |',
        modelName: 'gpt-5',
      })
      .expect(201);

    expect(branchRes.body.governor.strategy).toBe('lean_pack_with_pull_tools');
    expect(branchRes.body.governor.telemetry.estimatedSavingsPct).toBeGreaterThanOrEqual(50);

    const branchId = branchRes.body.branch.id as string;
    const pullRes = await request(baseUrl)
      .post(`/api/workspace/branches/${branchId}/context/pull`)
      .send({
        toolName: 'read_main_turns',
        args: { startTurnIndex: 4, endTurnIndex: 4 },
      })
      .expect(200);
    expect(pullRes.body.output).toContain('Target <= $20/seat');

    // 3. Run Standard $0 Search via live local SearXNG container (127.0.0.1:8088)
    const searchRes = await request(baseUrl)
      .post('/api/workspace/research/execute')
      .send({
        projectId,
        branchId,
        query: 'LibreChat open source AI platform',
        researchMode: 'standard',
        maxLoopOperations: 4,
      })
      .expect(200);
    expect(searchRes.body.billingRoute).toBe('standard_free');
    expect(Array.isArray(searchRes.body.results)).toBe(true);

    // 4. Attach supporting evidence & perform 3-Way Table Cell Merge ($29 -> $19)
    const evRes = await request(baseUrl)
      .post(`/api/workspace/projects/${projectId}/evidence`)
      .send({
        title: 'Vendor Alpha Annual Contract Schedule',
        url: 'https://vendor-alpha.example/annual-pricing',
        excerpt: 'Confirmed $19/seat/month on annual commitment.',
        supportStatus: 'supported',
      })
      .expect(201);

    const updatedBranchTable = [
      '| Vendor | Monthly Seat Price | Security Posture | SSO Included |',
      '| --- | --- | --- | --- |',
      '| Vendor Alpha | $19 | SOC 2 Type II | Yes (SAML) |',
      '| Vendor Beta | $35 | ISO 27001 | Enterprise Add-on |',
    ].join('\n');

    const mergeCanvasRes = await request(baseUrl)
      .post('/api/workspace/merges/canvas')
      .send({
        projectId,
        canvasId: canvas.id,
        branchId,
        mergeMode: 'table_cell_merge',
        targetCanvasBlockId: tableBlock.id,
        branchMarkdown: updatedBranchTable,
        evidenceAttachments: [
          {
            evidenceItemId: evRes.body.item.id,
            cellPath: 'r0c1',
          },
        ],
      })
      .expect(200);

    expect(mergeCanvasRes.body.mergedTableMarkdown).toContain(
      '| Vendor Alpha | $19 | SOC 2 Type II | Yes (SAML) |',
    );
    // Downstream DerivedDocument section (`sec_pricing`) must automatically be marked stale!
    expect(mergeCanvasRes.body.staleSectionIds).toContain('sec_pricing');

    // 5. Verify Provenance Graph & Open-Source .docx Export (Guardrail #10: valid OOXML with footnotes!)
    const provRes = await request(baseUrl)
      .get(`/api/workspace/canvases/${canvas.id}/provenance`)
      .expect(200);
    const provTable = provRes.body.blocks.find(
      (b: { blockId: string }) => b.blockId === tableBlock.id,
    );
    expect(provTable.corroboratedSourcesCount).toBeGreaterThanOrEqual(2);

    const docxRes = await request(baseUrl)
      .post(`/api/workspace/canvases/${canvas.id}/export`)
      .send({ format: 'docx' })
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);

    const docxBuffer = docxRes.body as Buffer;
    expect(docxBuffer.subarray(0, 2).toString('utf8')).toBe('PK');
    const zip = await JSZip.loadAsync(docxBuffer);
    const documentXml = await zip.file('word/document.xml')!.async('string');
    const footnotesXml = await zip.file('word/footnotes.xml')!.async('string');
    expect(documentXml).toContain('$19');
    expect(footnotesXml).toContain('Vendor Alpha Annual Contract Schedule');

    // 6. Bring to Main Chat (verifying MongoDB parentMessageId chains onto active leaf main_msg_10!)
    const mainMergeRes = await request(baseUrl)
      .post('/api/workspace/merges/main-chat')
      .send({
        projectId,
        branchId,
        targetConversationId: 'convo_main_1',
        mergedMarkdown: 'Adopted Vendor Alpha at **$19/seat** annual commitment.',
      })
      .expect(201);
    expect(mainMergeRes.body.savedMessage.parentMessageId).toBe('main_msg_10');

    const selectedLeafMerge = await request(baseUrl)
      .post('/api/workspace/merges/main-chat')
      .send({
        projectId,
        targetConversationId: 'convo_main_1',
        activeLeafMessageId: 'main_msg_10',
        mergedMarkdown: 'Follow-up on the selected branch.',
      })
      .expect(201);
    expect(selectedLeafMerge.body.savedMessage.parentMessageId).toBe('main_msg_10');

    await request(baseUrl)
      .post('/api/workspace/merges/main-chat')
      .send({
        projectId,
        targetConversationId: 'another_conversation',
        activeLeafMessageId: 'main_msg_10',
        mergedMarkdown: 'This leaf belongs to a different chat.',
      })
      .expect(404);

    // 7. Undo Table-Cell Merge -> restores $29 cleanly!
    const undoRes = await request(baseUrl)
      .post(`/api/workspace/merges/${mergeCanvasRes.body.mergeRecord.id}/undo`)
      .send({})
      .expect(200);
    expect(undoRes.body.undone).toBe(true);
  });

  it('rejects unauthenticated Companion WebSocket upgrades and accepts paired device tokens', async () => {
    // Unauthenticated upgrade -> 401
    await expect(
      new Promise((resolve, reject) => {
        const badWs = new WebSocket(wsUrl);
        badWs.on('open', () => resolve('unexpected_open'));
        badWs.on('unexpected-response', (_req, res) => {
          badWs.close();
          reject(new Error(`HTTP_${res.statusCode}`));
        });
        badWs.on('error', reject);
      }),
    ).rejects.toThrow(/HTTP_401/);

    // Pair Companion & connect with Bearer wscd_...
    const pairRes = await request(baseUrl)
      .post('/api/workspace/companion/pairings')
      .send({ deviceName: 'E2E Mac Companion', platform: 'darwin' })
      .expect(201);

    const deviceToken = pairRes.body.deviceToken as string;
    expect(deviceToken.startsWith('wscd_')).toBe(true);

    const connectedWs = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      connectedWs.on('open', () => resolve());
      connectedWs.on('error', reject);
    });
    connectedWs.close();
  });
});
