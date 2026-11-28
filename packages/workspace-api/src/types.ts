import type { Request, RequestHandler } from 'express';

export interface PlainLibreChatMessage {
  messageId: string;
  conversationId: string;
  parentMessageId?: string | null;
  sender?: string;
  text?: string;
  content?: Array<{ type?: string; text?: string; [key: string]: unknown }>;
  isCreatedByUser: boolean;
  model?: string | null;
  endpoint?: string | null;
  isTemporary?: boolean;
  expiredAt?: Date | null;
  createdAt?: Date | string;
}

export interface PlainLibreChatUser {
  id: string;
  email?: string;
  emailVerified?: boolean;
  provider?: string;
}

/**
 * Plain-object adapter injected from `api/server/routes/workspace.js` so zero Mongoose types
 * cross into `@librechat/workspace-api` (per LibreChat `AGENTS.md`).
 */
export interface LibreChatBridgeDeps {
  requireJwtAuth: RequestHandler;
  getMessagesByConversation: (
    userId: string,
    conversationId: string,
  ) => Promise<PlainLibreChatMessage[]>;
  getMessageById: (userId: string, messageId: string) => Promise<PlainLibreChatMessage | null>;
  saveBranchMergeMessage: (
    userId: string,
    message: {
      messageId: string;
      conversationId: string;
      parentMessageId: string;
      text: string;
      isCreatedByUser: boolean;
      sender: string;
      model?: string | null;
      endpoint?: string | null;
    },
  ) => Promise<PlainLibreChatMessage | null>;
  updateMessageText: (userId: string, messageId: string, text: string) => Promise<boolean>;
  getUserKeyValues?: (userId: string, name: string) => Promise<Record<string, unknown> | null>;
  getUserKeyExpiry?: (
    userId: string,
    name: string,
  ) => Promise<{ expiresAt?: string | Date | null } | null>;
  updateUserKey?: (input: {
    userId: string;
    name: string;
    value: string;
    expiresAt?: Date | null;
  }) => Promise<void>;
  deleteUserKey?: (userId: string, name: string) => Promise<void>;
  getUserSummary?: (userId: string) => Promise<PlainLibreChatUser | null>;
  logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

export interface AuthenticatedWorkspaceRequest extends Request {
  workspaceUser?: {
    id: string;
    emailVerified: boolean;
    viaRunToken: boolean;
  };
}
