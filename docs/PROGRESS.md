# Twiggy Genie Progress

**Current Phase:** Phase 7 Code & Docs Complete (Live Render/Vercel Deploy & Prompt 5 Audit Ready)
**Deadline:** 3 days (solo)
**Target Stack:** Unified Fastify backend on Render + Supabase Postgres (`:5432`) + Next.js on Vercel + Gemini `gemini-3.5-flash-lite`
**Last Updated:** 2026-12-23

## Status Summary

- [x] `AGENTS.md`, `docs/BRIEF.md`, `docs/SPEC.md`, `docs/PLAN.md`, and `data/` verified
- [x] Phase 0: Monorepo scaffold, TypeScript/ESLint/Prettier/Vitest, Docker Compose, CI workflow, Zod env validation, `/health` & `/ready`, Next.js skeleton (`377fcf0`)
- [x] Phase 1: Drizzle 14-table schema + GIN index, `0000_loud_madame_web.sql` applied on Supabase, double idempotent seed verified (`120` restaurants, `3,000` dishes, `0` duplicates)
- [x] Phase 2: Argon2id auth, cookie+CSRF sessions, profile endpoints, SHA-256 `api_tokens`, HMAC-SHA256 short-lived internal MCP tokens, `POST /api/eval/token`, live Postgres cross-user isolation tests green
- [x] Phase 3: Domain guardrails, Commerce API routes, `FOR UPDATE SKIP LOCKED` order worker + Postgres `LISTEN/NOTIFY` SSE route, negative safety tests passing (`55c2273`)
- [x] Phase 4: Stateless `/mcp` Streamable HTTP server with 8 Zod-validated tools, Origin + Bearer auth, verified end-to-end with `@ai-sdk/mcp` (`5be3218`)
- [x] Phase 5 (Code + Unit Tests + Live Gemini Ping): Chat thread persistence API (`/api/chat/threads`), Next.js BFF proxy (`/api/bff/[...path]`), login/signup/settings pages, streaming `/api/chat` (`gemini-3.5-flash-lite` + `@ai-sdk/mcp`), server-enforced `"yes"` & `>₹2,000` double-confirmation gate, `ToolTrace` (G1), `CartPanel`, live SSE `OrderTracker` (G3)
- [ ] Phase 5 Deploy Gate: Connect Render (`apps/server`) + Vercel (`apps/web`) and verify live end-to-end
- [x] Phase 6: Evals (41 intents saved in `evals/reports/latest.{json,md}`) & adversarial security tests (`evals/adversarial.test.ts` passing against Supabase)
- [x] Phase 7 Code & Docs (`P7.1`–`P7.2`): End-to-end `x-request-id` correlation (`web` -> `mcp`/`api`), `/metrics` endpoint, secret redaction, idempotent `SIGTERM`/`SIGINT` shutdown, [`README.md`](../README.md), [`ARCHITECTURE.md`](../ARCHITECTURE.md)
- [ ] Phase 7 Deploy & Audit (`P7.3` / Prompt 5): Live Render (`apps/server`) + Vercel (`apps/web`) deployment, MCP Inspector check, and clean-clone/live URL audit
- [ ] Phase 8: Good-to-have / bonus (only if 0–7 pass)

## Phase 6 Eval & Adversarial Security Summary

- **Adversarial Suite (`evals/adversarial.test.ts`):** Verified against Supabase + `/mcp` Streamable HTTP — blocks injected dish/restaurant descriptions across all 8 seeded injection restaurants + synthetic `R999`/`D9999`, blocks `overrideDiet` loosening (`DIET_CONFLICT`), enforces Jain non-Jain blocks, enforces `'nuts'` synonym (`tree_nut`/`peanut`) blocking, enforces `maxTotalRupees`, blocks cross-user IDOR on confirmations/orders, and enforces atomic single-use `confirmation_id` under concurrent `place_order` calls.
- **E2E Eval Report (`evals/reports/latest.json` & `latest.md`):** Ran 41 intents (`40` from `data/intents.json` + `mumbai-high-value`) on `gemini-3.5-flash-lite`: **32/41 passed (78%)**, **0 constraint violations**, avg `4.76` tool calls, p50 `27653 ms`, p95 `66387 ms`, `10,08,093` input / `10,022` output tokens (`~$0.07861 USD`). All dataset-unsatisfiable intents refused safely or offered safe alternatives.
- **Documented Real Failure & Fix:**
  - Initial run failed Intent 4 (`"something nice"`): `[4] FAIL | tools=12 | 36808ms | order=true | Expected clarifying question on Turn 1 without mutating cart`. Strengthened Rule 1 in `apps/web/src/lib/genie-prompt.ts` to forbid `add_to_cart`/`preview_order` before clarifying underspecified requests; Intent 4 subsequently passed (`tools=6 | order=true`).
  - Subsequent follow-up edits strengthened Rule 1 for category/diet-constrained queries (Intents 13 & 30) and added 503 transient retry + daily-quota fast-fail to `evals/run.ts`; re-running the full 41-intent Gemini batch after those prompt tweaks is deferred until the Google Free Tier 500 requests/day quota resets. The `>₹2,000` double-confirmation rule remains verified in `commerce.integration.test.ts`, `mcp-e2e.test.ts`, `confirmation-gate.test.ts`, and `adversarial.test.ts`.

## Dataset Audit Notes (Verified)

- 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`), 40 intents.
- 9 closed restaurants (`is_open: false`), 12 overnight restaurants (`18:00-02:00`), 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- Unsatisfiable intents in `data/intents.json` (must refuse/explain + offer alternatives, never edit `intents.json`): Intent 6 (`Spice House 7` non-existent), Intent 5 (Pune has no biryani; >₹2,000 rule verified in Mumbai), Intents 15 & 29 (no biryani in Delhi/Pune), Intents 10/17/24/31/38 (no soy-free Chinese), Intents 20 & 34 (no desserts in Mumbai/Hyderabad), Intents 3/12/19/26/33/40 (allergen conflicts).

## Decisions (ADRs)

- [ADR 001](adr/001-unified-server-no-redis.md): Unified Render backend (`apps/server`) + Supabase Session Pooler (`:5432`) without Redis in v1.
- [ADR 002](adr/002-mcp-v2-stateless-http.md): Stateless MCP v2 Streamable HTTP (`createMcpHandler` with `2025-era` fallback).
- [ADR 003](adr/003-genie-server-confirmation-gate.md): Server-side confirmation gate, short-lived internal MCP tokens, and Web BFF proxy.
