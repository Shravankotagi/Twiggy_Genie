# Twiggy Genie Progress

**Current Track:** **Python Stack (Phases 0–7 Complete — Live on Render + Vercel & Prompt 5 Audited)**
**Archived Snapshot:** TypeScript v1 preserved at branch `v1-typescript` (`73367e2`).
**Stack (100% Python Backend & AI + Standalone Next.js Browser UI):** `Python 3.12+` (`FastAPI` + `Uvicorn` + `Pydantic v2` + `SQLAlchemy 2.1 Async` + `Alembic` + official `mcp` Python SDK `MCPServer(stateless_http=True)` + `LangGraph` + `google-genai` `gemini-3.5-flash-lite`) paired with `apps/web` (`Next.js 16` standalone UI proxy), deployed on **Render** + **Vercel** + **Supabase Postgres (`:5432`)**.
**Last Updated:** 2026-12-23

## Phase Completion Status (Phases 0–6)

- [x] **Phase 0:** Archived `v1-typescript`, scaffolded `src/twiggy/*`, `pyproject.toml`, `.venv`, `ruff` + strict `mypy` + `pytest`, `/health`, `/ready`, `/metrics`, `Dockerfile` (`python:3.12-slim`), `render.yaml`, `.github/workflows/ci.yml`, standalone Next.js UI bridge (`apps/web`).
- [x] **Phase 1:** SQLAlchemy 2.1 14-table schema + GIN index, Alembic migration `0001_initial`, idempotent Postgres seeder (`120` restaurants, `3,000` dishes, `9` closed, `12` overnight, `8` `injection_flagged`), `tests/test_seed.py` double-seed verified on Supabase.
- [x] **Phase 2:** `argon2-cffi` signup/login/logout/me, `httpOnly` cookie + CSRF protection, 6-city centroids, allergen synonym normalization, SHA-256 `api_tokens`, HMAC-SHA256 internal MCP tokens, `POST /api/eval/token`, `tests/test_auth_isolation.py` green on Supabase.
- [x] **Phase 3:** Pure domain rules in `src/twiggy/domain/` (`diet`, `allergens`, `eta`, `hours` `Asia/Kolkata`, `catalog_service`, `cart_service`, `order_service`, `sanitize`), Commerce REST API + Postgres `LISTEN/NOTIFY` SSE (`/api/orders/{id}/events`), async `FOR UPDATE SKIP LOCKED` order worker, negative safety tests (`tests/test_guardrails_unit.py`, `tests/test_commerce_integration.py`) passing.
- [x] **Phase 4:** Official Python `mcp` SDK (`MCPServer` v2 `streamable_http_app(stateless_http=True, json_response=True)`) on `/mcp` with ASGI Bearer + Origin + `x-request-id` middleware exposing all 8 Pydantic-typed tools, verified end-to-end with `mcp.client.streamable_http` (`tests/test_mcp_e2e.py`).
- [x] **Phase 5:** `LangGraph` + `google-genai` (`gemini-3.5-flash-lite`) Genie agent (`src/twiggy/agent/`) calling `/mcp` with code-enforced `"yes"` and `> ₹2,000` confirmation gate, streaming `UIMessageChunk` SSE (`POST /api/chat`), verified (`tests/test_confirmation_gate.py`, `tests/test_chat_agent.py`), wired to standalone `apps/web`.
- [x] **Phase 6:** Python E2E eval suite (`evals/run.py`, `evals/judge.py`) + adversarial security suite (`tests/test_adversarial.py`).
  - **41-intent E2E Eval (`evals/reports/latest.md`):** **40/41 passed (97.6%)**, **40/40 (100%) on `data/intents.json`**, **0 constraint violations**, avg `5.46` tool calls, `p50: 41,290 ms`, `p95: 56,861 ms`, `1,028,425` in / `12,666` out tokens (`~$0.08093 USD`).
  - **Documented Real Failures & Fixes:**
    1. Gemini 3.5 `thought_signature` error on multi-step tool calls (`400 Bad Request`): fixed `src/twiggy/agent/graph.py` to preserve `candidates[0].content` (`raw_content` with `thought_signature`) and `FunctionCall.id` across LangGraph turns; unblocked all 40 `intents.json` runs cleanly.
    2. High-value `mumbai-high-value` re-preview loop (`tools=18`, `order=False`): after the first `"yes"`, the model re-called `preview_order`, resetting `high_value_confirmed`. Tightened `confirmation_gate.py` second-confirmation prompt instruction and unwrapped `BaseExceptionGroup` for transient 503 retries; targeted re-run passed (`[mumbai-high-value] PASS | tools=5 | 56678ms | order=True`).
- [x] **Phase 7:** Deployed unified Python server on Render (`https://twiggy-genie-ziw0.onrender.com`) + Next.js UI on Vercel (`https://twiggy-genie-sigma-three.vercel.app`) backed by Supabase Session Pooler (`:5432`); verified `/health`, `/ready`, `POST /api/eval/token`, all 8 `/mcp` tools over Streamable HTTP, closed/injection/replay/`>₹2,000` rules, and live browser UI signup -> Genie chat -> tool trace -> confirm button -> `ACCEPTED` live Order Tracker.
- [ ] **Phase 8:** Good-to-have / bonus *(optional, after Phase 7)*.

## Decisions (ADRs)

- [ADR 001](adr/001-unified-server-no-redis.md): Unified backend + Supabase Session Pooler (`:5432`) without Redis in v1.
- [ADR 002](adr/002-mcp-v2-stateless-http.md): Stateless Streamable HTTP `/mcp`.
- [ADR 003](adr/003-genie-server-confirmation-gate.md): Server-side confirmation gate & short-lived internal MCP tokens.
- [ADR 004](adr/004-python-stack-migration.md): 100% Python backend, MCP server, worker, LangGraph + `google-genai` Genie agent, and eval harness (`src/twiggy/`), paired with standalone `apps/web` Next.js browser UI.
