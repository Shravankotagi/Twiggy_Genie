import { randomUUID } from 'node:crypto';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { experimental_createMCPClient as createMCPClient } from '@ai-sdk/mcp';
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  getToolName,
  isTextUIPart,
  isToolUIPart,
  stepCountIs,
  streamText,
  toUIMessageStream,
  type ToolSet,
  type UIMessage,
} from 'ai';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import type { ChatThreadDto, ProfileResponse, ToolTraceEntryDto } from '@twiggy/contracts';
import { fetchBackend, getSessionCookie, getWebConfig, mintServerMcpToken } from '@/lib/backend';
import { evaluateConfirmationGate } from '@/lib/confirmation-gate';
import { buildGenieSystemPrompt } from '@/lib/genie-prompt';

export const maxDuration = 60;

const chatRequestSchema = z.object({
  threadId: z.uuid().optional(),
  messages: z.array(z.unknown()).min(1).max(60),
  confirmAction: z.enum(['confirm', 'confirm_high_value']).optional(),
});

function parseToolTextPayload(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== 'object') {
    return null;
  }
  const content = (result as { content?: { type?: string; text?: string }[] }).content;
  const text = content?.find((c) => c.type === 'text')?.text;
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isToolResultError(result: unknown): boolean {
  return Boolean(result && typeof result === 'object' && (result as { isError?: boolean }).isError);
}

function extractUserText(uiMessages: UIMessage[]): string {
  for (let i = uiMessages.length - 1; i >= 0; i -= 1) {
    const msg = uiMessages[i];
    if (msg?.role === 'user') {
      return msg.parts
        .filter(isTextUIPart)
        .map((p) => p.text)
        .join(' ')
        .trim();
    }
  }
  return '';
}

function extractAssistantText(msg: UIMessage): string {
  return msg.parts
    .filter(isTextUIPart)
    .map((p) => p.text)
    .join('\n')
    .trim();
}

function extractToolTrace(msg: UIMessage): ToolTraceEntryDto[] {
  const entries: ToolTraceEntryDto[] = [];
  for (const part of msg.parts) {
    if (!isToolUIPart(part)) {
      continue;
    }
    const toolName = getToolName(part);
    const args =
      part.input && typeof part.input === 'object' ? (part.input as Record<string, unknown>) : {};
    entries.push({
      toolCallId: part.toolCallId,
      toolName,
      args,
      ...(part.state === 'output-available' ? { result: part.output } : {}),
      ...(part.state === 'output-error' ? { error: part.errorText } : {}),
    });
  }
  return entries;
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = req.headers.get('x-request-id') ?? randomUUID();
  const sessionToken = await getSessionCookie();
  if (!sessionToken) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Please log in to chat with Genie.' } },
      { status: 401, headers: { 'x-request-id': requestId } },
    );
  }

  const meRes = await fetchBackend('/api/auth/me', { method: 'GET', sessionToken, requestId });
  if (!meRes.ok) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Session expired. Please log in again.' } },
      { status: 401 },
    );
  }
  const me = (await meRes.json()) as { userId: string; csrfToken: string | null };

  const parsedBody = chatRequestSchema.safeParse(await req.json());
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Invalid chat request payload.' } },
      { status: 400 },
    );
  }

  const uiMessages = parsedBody.data.messages as UIMessage[];
  const userText = extractUserText(uiMessages);

  const profileRes = await fetchBackend('/api/profile', {
    method: 'GET',
    sessionToken,
    requestId,
  });
  if (!profileRes.ok) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'User profile not found.' } },
      { status: 404, headers: { 'x-request-id': requestId } },
    );
  }
  const profile = (await profileRes.json()) as ProfileResponse;

  // Load or create persistent thread via Commerce API (web never touches Postgres directly)
  let thread: ChatThreadDto;
  if (parsedBody.data.threadId) {
    const threadRes = await fetchBackend(`/api/chat/threads/${parsedBody.data.threadId}`, {
      method: 'GET',
      sessionToken,
      requestId,
    });
    if (!threadRes.ok) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Chat thread not found.' } },
        { status: 404, headers: { 'x-request-id': requestId } },
      );
    }
    const threadData = (await threadRes.json()) as { thread: ChatThreadDto };
    thread = threadData.thread;
  } else {
    const createRes = await fetchBackend('/api/chat/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: userText.slice(0, 60) || 'New order chat',
      }),
      sessionToken,
      csrfToken: me.csrfToken,
      requestId,
    });
    if (!createRes.ok) {
      return NextResponse.json(
        { error: { code: 'INTERNAL_ERROR', message: 'Could not initialize chat thread.' } },
        { status: 500, headers: { 'x-request-id': requestId } },
      );
    }
    const createdData = (await createRes.json()) as { thread: ChatThreadDto };
    thread = createdData.thread;
  }

  const gateDecision = evaluateConfirmationGate(
    {
      pendingConfirmationId: thread.pendingConfirmationId,
      pendingHighValue: thread.pendingHighValue,
      highValueConfirmed: thread.highValueConfirmed,
    },
    { userText, confirmAction: parsedBody.data.confirmAction },
  );

  let nextPendingConfirmationId = thread.pendingConfirmationId;
  let nextPendingHighValue = thread.pendingHighValue;
  let nextHighValueConfirmed = gateDecision.nextHighValueConfirmed;

  const env = getWebConfig();
  const internalMcpToken = mintServerMcpToken(me.userId);
  const mcpClient = await createMCPClient({
    transport: {
      type: 'http',
      url: `${env.BACKEND_ORIGIN}/mcp`,
      headers: {
        Authorization: `Bearer ${internalMcpToken}`,
        'x-request-id': requestId,
      },
    },
  });

  try {
    const rawTools = await mcpClient.tools();
    const gatedTools: ToolSet = {};

    for (const [toolName, toolDef] of Object.entries(rawTools)) {
      if (toolName === 'place_order' && !gateDecision.allowPlaceOrder) {
        // Hard-block place_order in server code until human explicitly confirms.
        continue;
      }

      const originalExecute = toolDef.execute;
      if (toolName === 'add_to_cart') {
        gatedTools[toolName] = {
          ...toolDef,
          execute: async (args, options) => {
            const output = await originalExecute(args, options);
            if (!isToolResultError(output)) {
              nextPendingConfirmationId = null;
              nextPendingHighValue = false;
              nextHighValueConfirmed = false;
            }
            return output;
          },
        };
      } else if (toolName === 'preview_order') {
        gatedTools[toolName] = {
          ...toolDef,
          execute: async (args, options) => {
            const output = await originalExecute(args, options);
            if (!isToolResultError(output)) {
              const payload = parseToolTextPayload(output);
              if (payload && typeof payload.confirmationId === 'string') {
                nextPendingConfirmationId = payload.confirmationId;
                nextPendingHighValue = Boolean(payload.requiresHighValueConfirmation);
                nextHighValueConfirmed = false;
              }
            }
            return output;
          },
        };
      } else if (toolName === 'place_order') {
        gatedTools[toolName] = {
          ...toolDef,
          execute: async (_args, options) => {
            // Pin confirmationId and confirmHighValue strictly from server state.
            const pinnedArgs = {
              confirmationId: thread.pendingConfirmationId,
              confirmHighValue: gateDecision.confirmHighValue,
            };
            const output = await originalExecute(pinnedArgs, options);
            if (!isToolResultError(output)) {
              nextPendingConfirmationId = null;
              nextPendingHighValue = false;
              nextHighValueConfirmed = false;
            }
            return output;
          },
        };
      } else {
        gatedTools[toolName] = toolDef;
      }
    }

    const google = createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY });
    const modelMessages = await convertToModelMessages(uiMessages);

    const result = streamText({
      model: google(env.GEMINI_MODEL),
      instructions: buildGenieSystemPrompt({
        profile,
        gatePromptHint: gateDecision.gatePromptHint,
      }),
      messages: modelMessages,
      tools: gatedTools,
      stopWhen: stepCountIs(8),
      abortSignal: req.signal,
    });

    const uiStream = toUIMessageStream({
      stream: result.stream,
      tools: gatedTools,
      originalMessages: uiMessages,
      onEnd: async ({ responseMessage }) => {
        try {
          await fetchBackend(`/api/chat/threads/${thread.id}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              userMessage: userText,
              assistantMessage: extractAssistantText(responseMessage),
              toolTrace: extractToolTrace(responseMessage),
              pendingConfirmationId: nextPendingConfirmationId,
              pendingHighValue: nextPendingHighValue,
              highValueConfirmed: nextHighValueConfirmed,
            }),
            sessionToken,
            csrfToken: me.csrfToken,
            requestId,
          });
        } finally {
          await mcpClient.close();
        }
      },
    });

    return createUIMessageStreamResponse({
      stream: uiStream,
      headers: {
        'x-thread-id': thread.id,
        'x-request-id': requestId,
      },
    });
  } catch (err) {
    await mcpClient.close();
    const message = err instanceof Error ? err.message : 'Genie chat failed';
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message } },
      { status: 500, headers: { 'x-request-id': requestId } },
    );
  }
}
