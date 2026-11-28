const { logger, CLIENT_MESSAGE_SELECT } = require('@librechat/data-schemas');
const {
  createWorkspaceRouter,
  createWorkspaceWebhookHandler,
  defaultCompanionHub,
  initializeWorkspaceSubsystem,
} = require('@librechat/workspace-api');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = createWorkspaceRouter({
  requireJwtAuth,
  logger,
  getMessagesByConversation: async (userId, conversationId) => {
    const rows = await db.getMessages({ user: userId, conversationId }, CLIENT_MESSAGE_SELECT);
    return Array.isArray(rows) ? rows : [];
  },
  getMessageById: async (userId, messageId) => {
    const row = await db.getMessage({ user: userId, messageId });
    return row ?? null;
  },
  saveBranchMergeMessage: async (userId, message) => {
    const saved = await db.saveMessage(
      { userId },
      {
        ...message,
        user: userId,
        unfinished: false,
        error: false,
      },
      { context: 'POST /api/workspace/merges/main-chat' },
    );
    return saved ?? null;
  },
  updateMessageText: async (userId, messageId, text) => {
    const updated = await db.updateMessage(
      { userId },
      { messageId, text },
      { context: 'POST /api/workspace/merges/replace-selection' },
    );
    return Boolean(updated);
  },
  getUserSummary: async (userId) => {
    const u = await db.getUserById(userId, 'email emailVerified provider');
    if (!u) {
      return null;
    }
    return {
      id: String(u._id ?? u.id ?? userId),
      email: u.email,
      emailVerified: Boolean(u.emailVerified),
      provider: u.provider,
    };
  },
});

router.webhookHandler = createWorkspaceWebhookHandler();
router.attachCompanionWebSocketServer = (server) => defaultCompanionHub.attachToHttpServer(server);
router.initializeWorkspace = () => initializeWorkspaceSubsystem(logger);

module.exports = router;
