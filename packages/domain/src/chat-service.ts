import { and, asc, desc, eq } from 'drizzle-orm';
import type { AppendChatTurnInput, ChatMessageDto, ChatThreadDto } from '@twiggy/contracts';
import { chatMessages, chatThreads, type Database } from '@twiggy/db';
import { DomainError } from './errors.js';
import { sanitizeCatalogText } from './sanitize.js';

function toThreadDto(row: typeof chatThreads.$inferSelect): ChatThreadDto {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    pendingConfirmationId: row.pendingConfirmationId,
    pendingHighValue: row.pendingHighValue,
    highValueConfirmed: row.highValueConfirmed,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessageDto(row: typeof chatMessages.$inferSelect): ChatMessageDto {
  return {
    id: row.id,
    threadId: row.threadId,
    role: row.role as 'user' | 'assistant',
    content: row.content,
    toolTrace: row.toolTrace ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** List all chat threads belonging to the authenticated user. */
export async function listChatThreads(db: Database, userId: string): Promise<ChatThreadDto[]> {
  const rows = await db
    .select()
    .from(chatThreads)
    .where(eq(chatThreads.userId, userId))
    .orderBy(desc(chatThreads.updatedAt));
  return rows.map(toThreadDto);
}

/** Create a new chat thread scoped to the authenticated user. */
export async function createChatThread(
  db: Database,
  userId: string,
  title?: string,
): Promise<ChatThreadDto> {
  const cleanTitle = title ? sanitizeCatalogText(title, 120) : 'New order chat';
  const [created] = await db
    .insert(chatThreads)
    .values({
      userId,
      title: cleanTitle || 'New order chat',
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create chat thread');
  }
  return toThreadDto(created);
}

/** Load one thread and its ordered messages, strictly scoped to the authenticated user. */
export async function getChatThreadWithMessages(
  db: Database,
  userId: string,
  threadId: string,
): Promise<{ thread: ChatThreadDto; messages: ChatMessageDto[] }> {
  const [thread] = await db
    .select()
    .from(chatThreads)
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)))
    .limit(1);

  if (!thread) {
    throw new DomainError('NOT_FOUND', 'Chat thread not found', 404);
  }

  const messages = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.threadId, thread.id))
    .orderBy(asc(chatMessages.createdAt));

  return {
    thread: toThreadDto(thread),
    messages: messages.map(toMessageDto),
  };
}

/** Persist user/assistant turn messages and update server-side confirmation gate state. */
export async function appendChatTurn(
  db: Database,
  userId: string,
  threadId: string,
  input: AppendChatTurnInput,
): Promise<ChatThreadDto> {
  return db.transaction(async (tx) => {
    const [thread] = await tx
      .select()
      .from(chatThreads)
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)))
      .limit(1);

    if (!thread) {
      throw new DomainError('NOT_FOUND', 'Chat thread not found', 404);
    }

    const now = new Date();
    if (input.userMessage && input.userMessage.trim().length > 0) {
      await tx.insert(chatMessages).values({
        threadId: thread.id,
        role: 'user',
        content: input.userMessage.trim(),
        toolTrace: null,
        createdAt: now,
      });
    }

    if (input.assistantMessage !== undefined) {
      await tx.insert(chatMessages).values({
        threadId: thread.id,
        role: 'assistant',
        content: input.assistantMessage,
        toolTrace: input.toolTrace ?? null,
        createdAt: new Date(now.getTime() + 1),
      });
    }

    const [updated] = await tx
      .update(chatThreads)
      .set({
        title: input.title ? sanitizeCatalogText(input.title, 120) : thread.title,
        pendingConfirmationId:
          input.pendingConfirmationId !== undefined
            ? input.pendingConfirmationId
            : thread.pendingConfirmationId,
        pendingHighValue:
          input.pendingHighValue !== undefined ? input.pendingHighValue : thread.pendingHighValue,
        highValueConfirmed:
          input.highValueConfirmed !== undefined
            ? input.highValueConfirmed
            : thread.highValueConfirmed,
        updatedAt: now,
      })
      .where(and(eq(chatThreads.id, thread.id), eq(chatThreads.userId, userId)))
      .returning();

    if (!updated) {
      throw new Error('Failed to update chat thread');
    }
    return toThreadDto(updated);
  });
}
