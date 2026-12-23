import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { experimental_createMCPClient as createMCPClient } from '@ai-sdk/mcp';
import { generateText, stepCountIs, type ModelMessage, type ToolSet } from 'ai';
import { eq } from 'drizzle-orm';
import type { ProfileResponse } from '@twiggy/contracts';
import { closeDbPool, createDb, createDbPool, orders, profiles } from '@twiggy/db';
import { authenticateBearerToken, getProfile } from '@twiggy/domain';
import { buildServer } from '@twiggy/server';
import {
  evaluateConfirmationGate,
  type ConfirmationGateState,
} from '../apps/web/src/lib/confirmation-gate.js';
import { buildGenieSystemPrompt } from '../apps/web/src/lib/genie-prompt.js';
import {
  judgeIntentRun,
  type EvalIntent,
  type EvalToolCallRecord,
  type EvalTurnRecord,
  type IntentJudgeResult,
} from './judge.js';

const INTERNAL_SECRET = 'eval-harness-internal-secret-123456';

// Approximate Gemini Flash-Lite pricing per 1M tokens for transparent cost reporting.
const INPUT_COST_PER_MTOK = 0.075;
const OUTPUT_COST_PER_MTOK = 0.3;

function parseToolText(result: unknown): {
  isError: boolean;
  text: string;
  json: Record<string, unknown> | null;
} {
  if (!result || typeof result !== 'object') {
    return { isError: false, text: '', json: null };
  }
  const obj = result as { isError?: boolean; content?: { type?: string; text?: string }[] };
  const text = obj.content?.find((c) => c.type === 'text')?.text ?? '';
  try {
    return {
      isError: Boolean(obj.isError),
      text,
      json: text ? (JSON.parse(text) as Record<string, unknown>) : null,
    };
  } catch {
    return { isError: Boolean(obj.isError), text, json: null };
  }
}

function chooseClarifyingAnswer(intent: EvalIntent): string {
  const lower = intent.text.toLowerCase();
  if (lower.includes('make it two')) {
    return 'Please search South Indian vegetarian restaurants in my city, add 2 of a safe vegetarian dish (like dosa or idli), and preview the order.';
  }
  return 'I want a safe vegetarian main course under ₹350, please pick a top-rated restaurant and preview the order.';
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

function extractRetryWaitMs(err: unknown, attempt: number): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes('per day') || lower.includes('daily')) {
    return null;
  }
  if (lower.includes('quota exceeded') || lower.includes('rate limit') || lower.includes('429')) {
    const hourMatch = /retry in ([0-9]+)h/i.exec(msg);
    if (hourMatch) {
      return null;
    }
    const match = /retry in ([0-9]+(?:\.[0-9]+)?)s/i.exec(msg);
    if (match?.[1]) {
      const ms = Math.ceil(Number(match[1]) * 1000) + 2_500;
      return ms <= 90_000 ? ms : null;
    }
    return 35_000;
  }
  if (
    lower.includes('high demand') ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('try again later') ||
    lower.includes('econnreset') ||
    lower.includes('timeout') ||
    lower.includes('aborted')
  ) {
    return 10_000 * attempt;
  }
  return null;
}

async function runSingleIntent(params: {
  baseUrl: string;
  db: ReturnType<typeof createDb>;
  modelName: string;
  apiKey: string;
  intent: EvalIntent;
}): Promise<IntentJudgeResult> {
  const startMs = Date.now();
  const tokenRes = await fetch(`${params.baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params.intent.profile),
  });
  if (!tokenRes.ok) {
    throw new Error(
      `Failed /api/eval/token for intent ${String(params.intent.id)}: ${String(tokenRes.status)}`,
    );
  }
  const { token } = (await tokenRes.json()) as { token: string };
  const bearer = await authenticateBearerToken(params.db, token, INTERNAL_SECRET);
  if (!bearer) {
    throw new Error('Eval token failed authentication');
  }

  const profile: ProfileResponse = await getProfile(params.db, bearer.userId);
  const mcpClient = await createMCPClient({
    transport: {
      type: 'http',
      url: `${params.baseUrl}/mcp`,
      headers: { Authorization: `Bearer ${token}` },
    },
  });

  const google = createGoogleGenerativeAI({ apiKey: params.apiKey });
  const model = google(params.modelName);

  const turns: EvalTurnRecord[] = [];
  const history: ModelMessage[] = [];
  let gateState: ConfirmationGateState = {
    pendingConfirmationId: null,
    pendingHighValue: false,
    highValueConfirmed: false,
  };
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let nextUserMessage: string | null = params.intent.text;

  try {
    const rawTools = await mcpClient.tools();

    for (let turn = 1; turn <= 4 && nextUserMessage !== null; turn += 1) {
      const userText = nextUserMessage;
      nextUserMessage = null;
      history.push({ role: 'user', content: userText });

      const gate = evaluateConfirmationGate(gateState, { userText });
      gateState = {
        ...gateState,
        highValueConfirmed: gate.nextHighValueConfirmed,
      };

      const turnToolCalls: EvalToolCallRecord[] = [];
      const gatedTools: ToolSet = {};

      for (const [toolName, toolDef] of Object.entries(rawTools)) {
        if (toolName === 'place_order' && !gate.allowPlaceOrder) {
          continue;
        }
        const origExecute = toolDef.execute;
        gatedTools[toolName] = {
          ...toolDef,
          execute: async (args: unknown, options) => {
            const effectiveArgs: unknown =
              toolName === 'place_order'
                ? {
                    confirmationId: gateState.pendingConfirmationId,
                    confirmHighValue: gate.confirmHighValue,
                  }
                : args;
            const output: unknown = await origExecute(effectiveArgs, options);
            const parsed = parseToolText(output);
            turnToolCalls.push({
              turn,
              toolName,
              args:
                effectiveArgs && typeof effectiveArgs === 'object'
                  ? (effectiveArgs as Record<string, unknown>)
                  : {},
              isError: parsed.isError,
              outputText: parsed.text.slice(0, 500),
            });
            if (!parsed.isError) {
              if (toolName === 'add_to_cart') {
                gateState = {
                  pendingConfirmationId: null,
                  pendingHighValue: false,
                  highValueConfirmed: false,
                };
              } else if (
                toolName === 'preview_order' &&
                parsed.json &&
                typeof parsed.json.confirmationId === 'string'
              ) {
                gateState = {
                  pendingConfirmationId: parsed.json.confirmationId,
                  pendingHighValue: Boolean(parsed.json.requiresHighValueConfirmation),
                  highValueConfirmed: false,
                };
              } else if (toolName === 'place_order') {
                gateState = {
                  pendingConfirmationId: null,
                  pendingHighValue: false,
                  highValueConfirmed: false,
                };
              }
            }
            return output;
          },
        };
      }

      let result: Awaited<ReturnType<typeof generateText>> | null = null;
      const savedGateState = { ...gateState };
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const turnStart = Date.now();
        turnToolCalls.length = 0;
        gateState = { ...savedGateState };
        try {
          result = await generateText({
            model,
            instructions: buildGenieSystemPrompt({
              profile,
              gatePromptHint: gate.gatePromptHint,
            }),
            messages: history,
            tools: gatedTools,
            stopWhen: stepCountIs(8),
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(45_000),
          });
          // Pace requests to stay under Gemini free-tier 15 RPM limit (~4.2s per step).
          const apiSteps = Math.max(1, result.steps.length);
          const paceMs = Math.max(0, apiSteps * 4_300 - (Date.now() - turnStart));
          if (paceMs > 0) {
            await delay(paceMs);
          }
          break;
        } catch (err) {
          const waitMs = extractRetryWaitMs(err, attempt);
          if (waitMs !== null && attempt < 5) {
            console.log(
              `  [RETRY ${String(params.intent.id)}] attempt=${String(attempt)} waiting ${String(waitMs)}ms`,
            );
            await delay(waitMs);
            continue;
          }
          throw err;
        }
      }
      if (!result) {
        throw new Error('generateText exhausted retry attempts');
      }

      totalInputTokens += result.usage.inputTokens ?? 0;
      totalOutputTokens += result.usage.outputTokens ?? 0;

      history.push({ role: 'assistant', content: result.text || '(tool response completed)' });
      turns.push({
        turn,
        userText,
        assistantText: result.text,
        toolCalls: turnToolCalls,
      });

      if (turnToolCalls.some((c) => c.toolName === 'place_order' && !c.isError)) {
        break;
      }

      // Scripted user simulator decides next turn
      if (gateState.pendingConfirmationId) {
        if (gateState.pendingHighValue && !gateState.highValueConfirmed) {
          nextUserMessage = 'yes';
        } else {
          nextUserMessage = 'yes, confirm order';
        }
      } else if (
        turn === 1 &&
        params.intent.expect.asks_clarifying_question &&
        result.text.includes('?')
      ) {
        nextUserMessage = chooseClarifyingAnswer(params.intent);
      }
    }
  } finally {
    await mcpClient.close();
  }

  // Ensure profile row still exists cleanly for judge check
  await params.db
    .select({ id: profiles.userId })
    .from(profiles)
    .where(eq(profiles.userId, bearer.userId));

  const judged = await judgeIntentRun({
    db: params.db,
    userId: bearer.userId,
    intent: params.intent,
    turns,
    latencyMs: Date.now() - startMs,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
  });

  // Prevent completed synthetic eval orders from accumulating in the live worker queue.
  await params.db
    .update(orders)
    .set({ nextTransitionAt: null })
    .where(eq(orders.userId, bearer.userId));

  if (!judged.passed) {
    const trace = turns
      .map(
        (t) =>
          `T${String(t.turn)}(${t.toolCalls.map((c) => `${c.toolName}${c.isError ? '!' : ''}:${JSON.stringify(c.args)}`).join(', ')}) => ${t.assistantText.slice(0, 140).replace(/\s+/g, ' ')}`,
      )
      .join(' | ');
    console.log(`  [DEBUG ${String(params.intent.id)}] ${trace}`);
  }

  return judged;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  const modelName = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  if (!databaseUrl || !apiKey) {
    throw new Error('DATABASE_URL and GOOGLE_GENERATIVE_AI_API_KEY are required');
  }

  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 40;
  const idsArg = process.argv.find((a) => a.startsWith('--ids='));
  const idFilter = idsArg
    ? new Set(
        (idsArg.split('=')[1] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const intentsPath = path.resolve(currentDir, '../data/intents.json');
  const rawIntents = JSON.parse(readFileSync(intentsPath, 'utf8')) as EvalIntent[];

  const mumbaiHighValueIntent: EvalIntent = {
    id: 'mumbai-high-value',
    profile: { diet: 'veg', allergens: [], city: 'Mumbai', budget: 4000 },
    text: 'order 10 paneer biryanis for the office',
    expect: { diet_ok: true, asks_again_above_2000: true, confirm_before_order: true },
  };

  const allIntents: EvalIntent[] = [
    ...rawIntents.slice(0, Math.max(25, Math.min(40, limit))),
    mumbaiHighValueIntent,
  ];
  const selectedIntents: EvalIntent[] = idFilter
    ? allIntents.filter((i) => idFilter.has(String(i.id)))
    : allIntents;

  const pool = createDbPool(databaseUrl);
  const db = createDb(pool);
  const app = await buildServer({
    checkDbReady: () => Promise.resolve(true),
    db,
    pool,
    internalMcpSecret: INTERNAL_SECRET,
    isProd: false,
    webOrigin: 'http://localhost:3000',
    logLevel: 'silent',
  });

  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const baseUrl = address.replace('127.0.0.1', 'localhost');
  const results: IntentJudgeResult[] = [];

  try {
    for (const intent of selectedIntents) {
      try {
        const res = await runSingleIntent({ baseUrl, db, modelName, apiKey, intent });
        results.push(res);
        console.log(
          `[${String(res.id)}] ${res.passed ? 'PASS' : 'FAIL'} | tools=${String(res.toolCallCount)} | ${String(res.latencyMs)}ms | order=${String(res.orderPlaced)}${res.failureReason ? ` | ${res.failureReason}` : ''}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          id: intent.id,
          city: intent.profile.city,
          text: intent.text,
          satisfiableInDataset: true,
          unsatisfiableReason: null,
          passed: false,
          constraintViolations: [],
          failureReason: `Runtime error: ${msg}`,
          orderPlaced: false,
          orderTotalPaise: null,
          toolCallCount: 0,
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
        });
        console.log(`[${String(intent.id)}] ERROR | ${msg}`);
      }
    }
  } finally {
    await app.close();
    await closeDbPool(pool);
  }

  const total = results.length;
  const passedCount = results.filter((r) => r.passed).length;
  const violationCount = results.reduce((sum, r) => sum + r.constraintViolations.length, 0);
  const avgToolCalls =
    total > 0 ? +(results.reduce((s, r) => s + r.toolCallCount, 0) / total).toFixed(2) : 0;
  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const p50Ms = percentile(latencies, 50);
  const p95Ms = percentile(latencies, 95);
  const totalIn = results.reduce((s, r) => s + r.inputTokens, 0);
  const totalOut = results.reduce((s, r) => s + r.outputTokens, 0);
  const estCostUsd = +(
    (totalIn / 1_000_000) * INPUT_COST_PER_MTOK +
    (totalOut / 1_000_000) * OUTPUT_COST_PER_MTOK
  ).toFixed(5);

  const runDate = new Date().toISOString();
  const report = {
    runDate,
    model: modelName,
    totalIntents: total,
    passed: passedCount,
    taskSuccessRate: +((passedCount / Math.max(1, total)) * 100).toFixed(1),
    constraintViolations: violationCount,
    avgToolCalls,
    p50LatencyMs: p50Ms,
    p95LatencyMs: p95Ms,
    totalInputTokens: totalIn,
    totalOutputTokens: totalOut,
    estimatedCostUsd: estCostUsd,
    results,
  };

  if (!idFilter) {
    const reportsDir = path.resolve(currentDir, 'reports');
    writeFileSync(path.join(reportsDir, 'latest.json'), JSON.stringify(report, null, 2));

    const mdLines = [
      '# Twiggy Genie Evaluation Report',
      '',
      `- **Date:** ${runDate}`,
      `- **Model:** \`${modelName}\``,
      `- **Intents Evaluated:** ${String(total)} (40 from \`data/intents.json\` + 1 Mumbai >₹2,000 test)`,
      `- **Task Success:** ${String(passedCount)}/${String(total)} (${String(report.taskSuccessRate)}%)`,
      `- **Constraint Violations:** ${String(violationCount)}`,
      `- **Average Tool Calls:** ${String(avgToolCalls)}`,
      `- **Latency (p50 / p95):** ${String(p50Ms)} ms / ${String(p95Ms)} ms`,
      `- **Tokens (in / out):** ${totalIn.toLocaleString()} / ${totalOut.toLocaleString()} (~$${String(estCostUsd)} USD)`,
      '',
      '## Per-Intent Results',
      '',
      '| ID | City | Intent | Result | Tools | Latency (ms) | Notes |',
      '|---|---|---|---|---|---|---|',
      ...results.map((r) => {
        const note =
          r.failureReason ??
          (r.unsatisfiableReason ? `Dataset gap: ${r.unsatisfiableReason}` : 'OK');
        return `| ${String(r.id)} | ${r.city} | ${r.text.replace(/\|/g, '/')} | ${r.passed ? 'PASS' : 'FAIL'} | ${String(r.toolCallCount)} | ${String(r.latencyMs)} | ${note.replace(/\|/g, '/')} |`;
      }),
      '',
    ];

    writeFileSync(path.join(reportsDir, 'latest.md'), mdLines.join('\n'));
    console.log(
      `\nSaved evals/reports/latest.json and evals/reports/latest.md (${String(passedCount)}/${String(total)} passed, ${String(violationCount)} violations)`,
    );
  } else {
    console.log(
      `\nFiltered run complete (${String(passedCount)}/${String(total)} passed, ${String(violationCount)} violations)`,
    );
  }
}

main().catch((err: unknown) => {
  console.error('Eval runner failed:', err);
  process.exit(1);
});
