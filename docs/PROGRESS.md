# Twiggy Genie Progress

**Current Phase:** Phase 1 Schema/Seed Implemented (Live Postgres Migration/Double-Seed Pending DB Connection)
**Deadline:** 3 days (solo)
**Target Stack:** Unified Fastify backend on Render + Supabase Postgres (Session Pooler `:5432`) + Next.js on Vercel + Gemini `gemini-3.5-flash-lite`
**Last Updated:** 2026-12-23

## Status Summary

- [x] `AGENTS.md`, `docs/BRIEF.md`, `docs/SPEC.md`, `docs/PLAN.md`, and `data/` verified
- [x] Phase 0: Monorepo scaffold, TypeScript/ESLint/Prettier/Vitest, Docker Compose, CI workflow, Zod env validation, `/health` & `/ready`, Next.js skeleton (`377fcf0` pushed to `origin/main`)
- [x] Phase 1 (Code + Migration + Unit Tests): Drizzle 14-table schema + GIN index, `0000_loud_madame_web.sql`, `detectPromptInjection`, idempotent `seedDatabase`, unit verification of 120 restaurants / 3,000 dishes / 9 closed / 12 overnight / 8 injected
- [ ] Phase 1 Exit Gate (Live DB): Run `pnpm db:migrate` and double-run `pnpm db:seed` + `TEST_DATABASE_URL` integration test against Supabase Postgres (or Docker Postgres)
- [ ] Phase 2: Auth, profile & `/api/eval/token`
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
