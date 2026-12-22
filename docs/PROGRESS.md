# Twiggy Genie Progress

**Current Phase:** Phase 0 (Awaiting Plan + Phase 0 Implementation Approval)
**Deadline:** 3 days (solo)
**Target Stack:** Unified Fastify backend on Render + Postgres + Next.js on Vercel + Gemini `gemini-3.5-flash-lite`
**Last Updated:** 2026-12-23

## Status Summary
- [x] `AGENTS.md`, `docs/BRIEF.md`, `docs/SPEC.md` (updated for 3-day solo unified server + short-lived Genie MCP token), and `data/` verified
- [x] `docs/PLAN.md` completed with 3-day sprint breakdown and `BRIEF.md` Requirement Matrix
- [ ] Phase 0: Foundation & skeleton deployed
- [ ] Phase 1: Schema, migrations & idempotent seed
- [ ] Phase 2: Auth, profile & `/api/eval/token`
- [ ] Phase 3: Domain guardrails, Commerce API & order worker
- [ ] Phase 4: Remote MCP server (`/mcp`, 8 tools)
- [ ] Phase 5: Genie web app & live deployment
- [ ] Phase 6: Evals (25–40 intents) & adversarial security tests
- [ ] Phase 7: Observability, `README.md`, `ARCHITECTURE.md` & clean-clone/live audit
- [ ] Phase 8: Good-to-have / bonus (only if 0–7 pass)

## Dataset Audit Notes (Verified)
- 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`), 40 intents.
- 9 closed restaurants (`is_open: false`), 12 overnight restaurants (`18:00-02:00`), 8 injected descriptions.
- Unsatisfiable intents in `data/intents.json` (must refuse/explain + offer alternatives, never edit `intents.json`): Intent 6 (`Spice House 7` non-existent), Intent 5 (Pune has no biryani; test >₹2,000 in Mumbai separately), Intents 15 & 29 (no biryani in Delhi/Pune), Intents 10/17/24/31/38 (no soy-free Chinese), Intents 20 & 34 (no desserts in Mumbai/Hyderabad), Intents 3/12/19/26/33/40 (allergen conflicts).

## Decisions (ADRs)
- Pending Phase 0 (`docs/adr/001-unified-server-no-redis.md`).
