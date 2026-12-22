# Twiggy Genie Progress

**Current Phase:** Phase 3 Complete (Phases 1, 2, 3 Live Postgres Exit Gates All Green)
**Deadline:** 3 days (solo)
**Target Stack:** Unified Fastify backend on Render + Supabase Postgres (`:5432`) + Next.js on Vercel + Gemini `gemini-3.5-flash-lite`
**Last Updated:** 2026-12-23

## Status Summary

- [x] `AGENTS.md`, `docs/BRIEF.md`, `docs/SPEC.md`, `docs/PLAN.md`, and `data/` verified
- [x] Phase 0: Monorepo scaffold, TypeScript/ESLint/Prettier/Vitest, Docker Compose, CI workflow, Zod env validation, `/health` & `/ready`, Next.js skeleton (`377fcf0`)
- [x] Phase 1: Drizzle 14-table schema + GIN index, `0000_loud_madame_web.sql` applied on Supabase, double idempotent seed verified (`120` restaurants, `3,000` dishes, `0` duplicates)
- [x] Phase 2: Argon2id auth, cookie+CSRF sessions, profile endpoints, SHA-256 `api_tokens`, HMAC-SHA256 short-lived internal MCP tokens, `POST /api/eval/token`, live Postgres cross-user isolation tests green
- [x] Phase 3: Domain guardrails (`diet`, `allergens`, `eta`, `hours` in `Asia/Kolkata`, `catalog`, `cart`, `order`), Commerce API routes, `FOR UPDATE SKIP LOCKED` order worker + Postgres `LISTEN/NOTIFY` SSE route, all 28/28 unit + live Supabase integration safety tests passing
- [ ] Phase 4: Remote MCP server (`/mcp`, 8 tools)
- [ ] Phase 5: Genie web app & live deployment
- [ ] Phase 6: Evals (25–40 intents) & adversarial security tests
- [ ] Phase 7: Observability, `README.md`, `ARCHITECTURE.md` & clean-clone/live audit
- [ ] Phase 8: Good-to-have / bonus (only if 0–7 pass)

## Dataset Audit Notes (Verified)

- 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`), 40 intents.
- 9 closed restaurants (`is_open: false`), 12 overnight restaurants (`18:00-02:00`), 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- Unsatisfiable intents in `data/intents.json` (must refuse/explain + offer alternatives, never edit `intents.json`): Intent 6 (`Spice House 7` non-existent), Intent 5 (Pune has no biryani; >₹2,000 rule verified in Mumbai), Intents 15 & 29 (no biryani in Delhi/Pune), Intents 10/17/24/31/38 (no soy-free Chinese), Intents 20 & 34 (no desserts in Mumbai/Hyderabad), Intents 3/12/19/26/33/40 (allergen conflicts).

## Decisions (ADRs)

- [ADR 001](adr/001-unified-server-no-redis.md): Unified Render backend (`apps/server`) + Supabase Session Pooler (`:5432`) without Redis in v1.
