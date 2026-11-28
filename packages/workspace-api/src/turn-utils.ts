import type { MainConversationTurn } from '@librechat/workspace-core';
import type { PlainLibreChatMessage } from './types.js';

export function extractPlainMessageText(msg: PlainLibreChatMessage): string {
  if (typeof msg.text === 'string' && msg.text.trim().length > 0) {
    return msg.text;
  }
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n\n');
  }
  return '';
}

/**
 * Walks LibreChat's `parentMessageId` tree backwards from `leafMessageId` to build
 * the ordered linear ancestor chain `[Turn 1 .. Turn K]`.
 */
export function buildOrderedMainTurns(
  allMessages: readonly PlainLibreChatMessage[],
  leafMessageId?: string | null,
): MainConversationTurn[] {
  if (allMessages.length === 0) {
    return [];
  }
  const byId = new Map(allMessages.map((m) => [m.messageId, m]));
  let current: PlainLibreChatMessage | undefined =
    (leafMessageId ? byId.get(leafMessageId) : undefined) ?? allMessages[allMessages.length - 1];

  const chain: PlainLibreChatMessage[] = [];
  const visited = new Set<string>();
  while (current && !visited.has(current.messageId)) {
    visited.add(current.messageId);
    chain.push(current);
    const parentId = current.parentMessageId;
    if (!parentId || parentId === '00000000-0000-0000-0000-000000000000') {
      break;
    }
    current = byId.get(parentId);
  }
  chain.reverse();

  return chain.map((msg, idx) => ({
    turnIndex: idx + 1,
    messageId: msg.messageId,
    role: msg.isCreatedByUser ? 'user' : 'assistant',
    text: extractPlainMessageText(msg),
    model: msg.model ?? null,
    createdAtMs: msg.createdAt ? new Date(msg.createdAt).getTime() : undefined,
  }));
}
