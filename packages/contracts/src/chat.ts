import { z } from 'zod';

export const toolTraceEntrySchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()),
  result: z.unknown().optional(),
  error: z.string().optional(),
});

export type ToolTraceEntryDto = z.infer<typeof toolTraceEntrySchema>;

export const chatMessageDtoSchema = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  toolTrace: z.array(toolTraceEntrySchema).nullable(),
  createdAt: z.string(),
});

export type ChatMessageDto = z.infer<typeof chatMessageDtoSchema>;

export const chatThreadDtoSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  title: z.string(),
  pendingConfirmationId: z.uuid().nullable(),
  pendingHighValue: z.boolean(),
  highValueConfirmed: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ChatThreadDto = z.infer<typeof chatThreadDtoSchema>;

export const createChatThreadSchema = z
  .object({
    title: z.string().min(1).max(120).optional(),
  })
  .strict();

export const appendChatTurnSchema = z
  .object({
    userMessage: z.string().max(4000).optional(),
    assistantMessage: z.string().max(8000).optional(),
    toolTrace: z.array(toolTraceEntrySchema).nullable().optional(),
    pendingConfirmationId: z.uuid().nullable().optional(),
    pendingHighValue: z.boolean().optional(),
    highValueConfirmed: z.boolean().optional(),
    title: z.string().min(1).max(120).optional(),
  })
  .strict();

export type AppendChatTurnInput = z.infer<typeof appendChatTurnSchema>;
