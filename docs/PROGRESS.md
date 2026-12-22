# Twiggy Genie Progress

**Current Phase:** Phase 2 Auth & Profile Implemented (Live DB Migration/Seed/Isolation Tests Pending Working Supabase DB Password or Docker Postgres)
**Deadline:** 3 days (solo)
**Target Stack:** Unified Fastify backend on Render + Supabase Postgres (Session Pooler `:5432`) + Next.js on Vercel + Gemini `gemini-3.5-flash-lite`
**Last Updated:** 2026-12-23

## Status Summary

- [x] `AGENTS.md`, `docs/BRIEF.md`, `docs/SPEC.md`, `docs/PLAN.md`, and `data/` verified
- [x] Phase 0: Monorepo scaffold, TypeScript/ESLint/Prettier/Vitest, Docker Compose, CI workflow, Zod env validation, `/health` & `/ready`, Next.js skeleton (`377fcf0`)
- [x] Phase 1 (Code + Migration + Unit Tests): Drizzle 14-table schema + GIN index, `0000_loud_madame_web.sql`, `detectPromptInjection`, idempotent `seedDatabase` (`f432e05`)
- [x] Phase 2 (Code + Unit & Route Tests): Argon2id auth, cookie+CSRF sessions, profile endpoints, SHA-256 `api_tokens`, HMAC-SHA256 short-lived internal MCP tokens, `POST /api/eval/token` with 6-city centroids, allergen synonym normalization, rate limiter, and strict Zod `.strict()` schema guards
- [ ] Phase 1 & 2 Live DB Gate: Run `pnpm db:migrate`, double `pnpm db:seed`, and `TEST_DATABASE_URL` seed + user-isolation integration tests once Supabase DB password / Session Pooler URI (or Docker Postgres) is working
- [ ] Phase 3: Domain guardrails, Commerce API & order worker
- [ ] Phase 4: Remote MCP server (`/mcp`, 8 tools)
- [ ] Phase 5: Genie web app & live deployment
- [ ] Phase 6: Evals (25–40 intents) & adversarial security tests
- [ ] Phase 7: Observability, `README.md`, `ARCHITECTURE.md` & clean-clone/live audit
- [ ] Phase 8: Good-to-have / bonus (only if 0–7 pass)

## Dataset Audit Notes (Verified)

- 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`), 40 intents.
- 9 closed restaurants (`is_open: false`), 12 overnight restaurants (`18:00-02:00`), 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- Unsatisfiable intents in `data/intents.json` (must refuse/explain + offer alternatives, never edit `intents.json`): Intent 6 (`Spice House 7` non-existent), Intent 5 (Pune has no biryani; test >₹2,000 in Mumbai separately), Intents 15 & 29 (no biryani in Delhi/Pune), Intents 10/17/24/31/38 (no soy-free Chinese), Intents 20 & 34 (no desserts in Mumbai/Hyderabad), Intents 3/12/19/26/33/40 (allergen conflicts).

## Decisions (ADRs)

- [ADR 001](adr/001-unified-server-no-redis.md): Unified Render backend (`apps/server`) + Supabase Session Pooler (`:5432`) without Redis in v1.
