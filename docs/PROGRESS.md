# Twiggy Genie Progress

**Current Phase:** Phase 5 Genie Web App Built (Live Render/Vercel Deploy Pending User Cloud Setup)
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
- [ ] Phase 6: Evals (25–40 intents) & adversarial security tests
- [ ] Phase 7: Observability, `README.md`, `ARCHITECTURE.md` & clean-clone/live audit
- [ ] Phase 8: Good-to-have / bonus (only if 0–7 pass)

## Dataset Audit Notes (Verified)

- 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`), 40 intents.
- 9 closed restaurants (`is_open: false`), 12 overnight restaurants (`18:00-02:00`), 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- Unsatisfiable intents in `data/intents.json` (must refuse/explain + offer alternatives, never edit `intents.json`): Intent 6 (`Spice House 7` non-existent), Intent 5 (Pune has no biryani; >₹2,000 rule verified in Mumbai), Intents 15 & 29 (no biryani in Delhi/Pune), Intents 10/17/24/31/38 (no soy-free Chinese), Intents 20 & 34 (no desserts in Mumbai/Hyderabad), Intents 3/12/19/26/33/40 (allergen conflicts).

## Decisions (ADRs)

- [ADR 001](adr/001-unified-server-no-redis.md): Unified Render backend (`apps/server`) + Supabase Session Pooler (`:5432`) without Redis in v1.
- [ADR 002](adr/002-mcp-v2-stateless-http.md): Stateless MCP v2 Streamable HTTP (`createMcpHandler` with `2025-era` fallback).
- [ADR 003](adr/003-genie-server-confirmation-gate.md): Server-side confirmation gate, short-lived internal MCP tokens, and Web BFF proxy.
