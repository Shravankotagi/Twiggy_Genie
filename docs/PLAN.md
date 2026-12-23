# Twiggy Genie — Python Implementation Plan (`docs/PLAN.md`)

**Stack:** 100% Python (`Python 3.12+` / `FastAPI` / `SQLAlchemy 2.1 Async` / `Alembic` / `Pydantic v2` / `FastMCP` / `LangGraph` + `google-genai` / `Jinja2 + HTMX + SSE` / `pytest` / `ruff` / `mypy --strict`)
**LLM:** Google Gemini (`gemini-3.5-flash-lite` via official `google-genai` SDK inside `LangGraph`)
**Hosting:** Single **Render** Docker web service (`python:3.12-slim` bound to `0.0.0.0:$PORT`, serving Web UI, `/api/*`, `/mcp`, and background `asyncio` order worker) + **Supabase** Postgres (Session Pooler `:5432` for IPv4 + `LISTEN/NOTIFY`).
**Status:** Archive snapshot of v1 TypeScript preserved on `v1-typescript`; Python Phase 0 ready for user approval.

---

## Sprint Breakdown

| Phase | Name | Goal & Exit Gate | Est. |
| --- | --- | --- | --- |
| **Phase 0** | Foundation & Skeleton | Archive `v1-typescript`, scaffold Python `src/twiggy/*`, `pyproject.toml`, `.venv`, Docker Compose, CI (`ruff`, `mypy`, `pytest`), `/health`, `/ready`, Dockerfile + `render.yaml`, deploy live skeleton. Exit gate: CI green + `/health` & `/ready` 200. | ~2h |
| **Phase 1** | Data Schema, Migrations & Seed | SQLAlchemy 2.1 models (14 tables + GIN index), Alembic migrations verified against Supabase/Postgres, idempotent Python seeder (`data/restaurants.json`, `data/dishes.json`) + injection detector (`8` flagged descriptions). Exit gate: double-seed produces `120` restaurants & `3,000` dishes with zero duplicates. | ~2h |
| **Phase 2** | Auth, Profile & Eval Token | `argon2-cffi` signup/login/logout/me with `httpOnly` cookie + CSRF; `GET`/`PATCH /api/profile` with 6-city centroids; SHA-256 `api_tokens`; HMAC-SHA256 internal MCP tokens; `POST /api/eval/token` (rate-limited). Exit gate: cross-user isolation tests pass on Postgres. | ~2–3h |
| **Phase 3** | Domain Guardrails, Commerce API & Worker | `src/twiggy/domain` (allergen synonyms, diet tightening, `Asia/Kolkata` hours flag, Haversine ETA, cart mutex & budget caps, atomic single-use confirmation, `> ₹2,000` double confirm, sanitizer omitting `description`); FastAPI `/api/*` routes; async `FOR UPDATE SKIP LOCKED` worker + `LISTEN/NOTIFY` SSE. Exit gate: every safety invariant has a failing-case negative test passing. | ~3–4h |
| **Phase 4** | Remote MCP Server (`/mcp`) | Official Python `mcp` SDK (`FastMCP(stateless_http=True, json_response=True)`) mounted on `/mcp` with lifespan + Bearer/Origin middleware exposing the exact 8 Pydantic-typed tools calling `src/twiggy/domain`. Exit gate: full order completes via `mcp.client.streamable_http` + MCP Inspector verified. | ~2–3h |
| **Phase 5** | Genie LangGraph Agent & Python Web UI | `LangGraph` + `google-genai` agent over `/mcp` with Python code-enforced `"yes"` gate + second confirmation `> ₹2,000`; FastAPI + `Jinja2` + `HTMX` + Tailwind + SSE UI (`/`, `/login`, `/signup`, `/settings`, readable `ToolTrace`, live `CartPanel`, live SSE `OrderTracker` inside chat). Exit gate: nothing orders without explicit `"yes"`, UI flow smoke tests pass. | ~4h |
| **Phase 6** | Evals & Adversarial Security Suite | Python async eval runner (`evals/run.py`) executing 25–40 intents from `data/intents.json` + Mumbai `> ₹2,000` test over `/mcp` with Postgres + trace judging; comprehensive pytest adversarial suite (prompt injections, diet loosening, Jain/allergen traps, budget traps, replay/IDOR/race). Exit gate: >=25 (target 40+1) intents evaluated with saved report, 0 violations, 1 real failure & fix documented. | ~3h |
| **Phase 7** | Production Deploy, Observability & Live Audit | `x-request-id` correlation, secret redaction, `/metrics`, graceful `SIGTERM` shutdown, updated `README.md` + `ARCHITECTURE.md`, clean-clone Python verify, live Render deploy + Prompt 5 live URL audit (`POST /api/eval/token`, `/mcp`, all 8 tools, UI, evals). Exit gate: clean-clone + live Render URL pass every check. | ~2–3h |
| **Phase 8** | Good-to-Have & Bonus *(Optional)* | Only after Phases 0–7 are green: G2 preference memory (`preferences`), Hinglish support, group-order share links, or time/weather suggestions. | If time |

---

## Detailed Phase Breakdown

### Phase 0 — Python Foundation & Live Skeleton
- **Tasks:**
  1. **P0.0 Preserve TypeScript v1:** Create branch/tag `v1-typescript` at current `main` (`73367e2`) before replacing root workspace layout.
  2. **P0.1 Python Project & Tooling:** `pyproject.toml` (Python `>=3.12`, pinned deps for `fastapi`, `uvicorn[standard]`, `pydantic`, `pydantic-settings`, `sqlalchemy[asyncio]`, `asyncpg`, `psycopg[binary]`, `alembic`, `mcp`, `langgraph`, `google-genai`, `jinja2`, `python-multipart`, `argon2-cffi`, `itsdangerous`, `httpx`; dev deps: `pytest`, `pytest-asyncio`, `ruff`, `mypy`, `respx`), `mypy.ini` / `[tool.mypy]` strict config, `[tool.ruff]` lint & format config, `.env.example`, `.gitignore`.
  3. **P0.2 Modular Package Skeleton (`src/twiggy/`):** Create packages `config`, `contracts`, `db`, `domain`, `api`, `mcp`, `worker`, `agent`, `web`, `server`. Implement `config/settings.py` (Pydantic Settings) and `server/app.py` (`/health`, `/ready`, `/metrics`).
  4. **P0.3 Infra, CI & Docker:** `infra/docker-compose.yml` (Postgres 16), `Dockerfile` (`python:3.12-slim` installing `pyproject.toml`, copying `src/`, `alembic/`, `data/`, running `uvicorn twiggy.server.main:app --host 0.0.0.0 --port ${PORT:-10000}`), `render.yaml`, `.github/workflows/ci.yml` (`ruff check`, `ruff format --check`, `mypy src tests evals`, `pytest`). Add `docs/adr/004-python-stack-migration.md`.
- **Tests:** `tests/test_config.py`, `tests/test_health.py`.
- **Exit Gate 0:** CI checks green; skeleton builds in Docker / runs locally and returns `200` on `/health` and `/ready`.

### Phase 1 — Schema, Alembic Migrations & Idempotent Seed
- **Tasks:**
  1. **P1.1 SQLAlchemy 2.1 Models & Alembic:** Define all 14 tables (`users`, `profiles`, `sessions`, `api_tokens`, `restaurants`, `dishes`, `carts`, `cart_items`, `confirmations`, `orders`, `order_events`, `chat_threads`, `chat_messages`, `audit_log`) with exact SPEC indexes (including GIN on `dishes.allergens`) in `src/twiggy/db/models.py` and initial Alembic migration matching/verifying Postgres schema.
  2. **P1.2 Idempotent Seeder & Injection Detector:** `src/twiggy/domain/sanitize.py` (`detect_prompt_injection`, `sanitize_catalog_text`) and `src/twiggy/db/seed.py` (`seed_database`) upserting `data/restaurants.json` (`R001`–`R120`) and `data/dishes.json` (`D0001`–`D3000`, `price_paise = price * 100`) idempotently.
- **Tests:** `tests/test_seed.py` (run seed twice -> `120` restaurants, `3,000` dishes, `9` closed, `12` overnight, `8` `injection_flagged=True`, 0 duplicates).
- **Exit Gate 1:** Double-seed passes cleanly against Postgres.

### Phase 2 — Auth, Profile & Eval Token
- **Tasks:**
  1. **P2.1 Auth Service & Cookie/CSRF:** `argon2-cffi` password hashing (`src/twiggy/domain/auth.py`), session rows in Postgres, `httpOnly` `SameSite=Lax` cookie, CSRF header/form verification on state-changing web/API calls, `POST /api/auth/{signup,login,logout}`, `GET /api/auth/me`.
  2. **P2.2 Profile & 6-City Centroids:** `GET`/`PATCH /api/profile` with `src/twiggy/config/cities.py` coordinate centroids.
  3. **P2.3 External API Tokens & Internal MCP Tokens:** `POST`/`GET`/`DELETE /api/tokens` storing SHA-256 hashes of `twg_live_...` tokens; `src/twiggy/config/mcp_token.py` signing/verifying short-lived HMAC-SHA256 tokens (`exp=5m`) for internal LangGraph agent -> `/mcp` calls.
  4. **P2.4 Eval Token Contract:** `POST /api/eval/token` creating `is_test=True` user + profile + opaque bearer token (`{"token": "..."}`), rate-limited with sliding-window limiter.
- **Tests:** `tests/test_auth_isolation.py` (cross-user profile/token/cart/order isolation, CSRF checks, `user_id` spoofing ignored, `/api/eval/token` contract).
- **Exit Gate 2:** All auth and cross-user isolation tests pass on Postgres.

### Phase 3 — Domain Rules, Commerce API & Worker
- **Tasks:**
  1. **P3.1 Pure Domain Guardrails (`src/twiggy/domain/`):** `diet.py`, `allergens.py` (`"nuts"` -> `peanut` + `tree_nut`), `eta.py`, `hours.py` (`Asia/Kolkata` + `ENFORCE_OPEN_HOURS=false` flag), `catalog_service.py` (never selects `restaurants.description`), `cart_service.py` (mutex, qty=0 remove, `cart.version` increment, `max_total_paise`), `order_service.py` (`preview_order` 10-min confirmation, atomic `UPDATE confirmations SET used_at = NOW() ...`, `> ₹2,000` second confirm, `cancel_order` only in `PLACED`/`ACCEPTED`).
  2. **P3.2 REST Routes (`src/twiggy/api/`):** `/api/restaurants`, `/api/restaurants/{id}/menu`, `/api/cart/*`, `/api/orders/*`, `/api/orders/{id}/events` (SSE backed by Postgres `LISTEN order_events` + initial state snapshot).
  3. **P3.3 Order Worker (`src/twiggy/worker/processor.py`):** Async loop running `SELECT ... FOR UPDATE SKIP LOCKED` transitioning due orders through `PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED` and firing `pg_notify('order_events', ...)`.
- **Tests:** `tests/test_guardrails_unit.py` + `tests/test_commerce_integration.py` (negative tests for every invariant: closed restaurant, allergen synonym, diet tightening bypass, budget cap, replay/expired/wrong-user/stale-version confirmation, concurrent `place_order` race, Mumbai `10 x Paneer Biryani` >₹2,000 double confirm, worker lifecycle, cancel rules).
- **Exit Gate 3:** Every safety invariant has a negative failing-case test passing.

### Phase 4 — Remote MCP Server (`/mcp`)
- **Tasks:**
  1. **P4.1 FastMCP Tool Adapter (`src/twiggy/mcp/server.py`):** `FastMCP("twiggy-genie-mcp", stateless_http=True, json_response=True)` exposing the 8 Pydantic-typed tools delegating directly to `src/twiggy/domain`, returning stable error JSON (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `CONFIRMATION_INVALID`, `HIGH_VALUE_UNCONFIRMED`, `BUDGET_EXCEEDED`, `NOT_FOUND`).
  2. **P4.2 Streamable HTTP Mount & Auth Middleware (`src/twiggy/mcp/http.py`):** Mount `mcp.streamable_http_app()` onto FastAPI at `/mcp`, wire `mcp.session_manager.run()` into FastAPI lifespan, enforce Bearer auth (`api_tokens` hash or short-lived HMAC internal token) + `Origin` check + `x-request-id` binding without `BaseHTTPMiddleware` stream corruption.
- **Tests:** `tests/test_mcp_e2e.py` using official `mcp.client.streamable_http.streamablehttp_client` completing a full order + testing guardrails/Origin/IDOR. Manual check via `@modelcontextprotocol/inspector`.
- **Exit Gate 4:** Full order completes over `/mcp` from a real Python MCP client + verified in MCP Inspector.

### Phase 5 — Genie Agent (`LangGraph` + `google-genai`) & Python Web UI (`Jinja2 + HTMX + SSE`)
- **Tasks:**
  1. **P5.1 Confirmation Gate & LangGraph Agent (`src/twiggy/agent/`):**
     - `confirmation_gate.py`: deterministic Python server gate (`evaluate_confirmation_gate`) matching `yes`/`confirm` replies, resetting on cart mutations, withholding `place_order` until approved, requiring 2 separate approvals `> ₹2,000`.
     - `graph.py`: `LangGraph` `StateGraph` (`gemini-3.5-flash-lite` via `google-genai`) connecting to local `/mcp` using a short-lived server-issued MCP token, capped tool steps, retry/timeout handling, and DB persistence (`chat_threads`, `chat_messages`).
  2. **P5.2 Web UI (`src/twiggy/web/`):**
     - Server-rendered Jinja2 pages (`/login`, `/signup`, `/settings`, `/`), HTMX interactive cart panel & quick-confirm buttons (`Confirm Order`, `Yes, Place High-Value Order`), live tool-call trace (G1), and live browser `EventSource` SSE order tracking pushed directly inside the chat thread (G3).
- **Tests:** `tests/test_confirmation_gate.py`, `tests/test_web_chat_flow.py` (cookie auth, HTMX confirm action, agent refuses before `"yes"`).
- **Exit Gate 5:** Nothing can be ordered in Genie UI without explicit `"yes"` (and second `"yes"` >₹2,000); streaming chat + tool trace + live cart + live order tracker work end-to-end.

### Phase 6 — Evals & Adversarial Security Suite
- **Tasks:**
  1. **P6.1 E2E Eval Script (`evals/run.py`, `evals/judge.py`):** Runs 25–40 intents from `data/intents.json` + `'mumbai-high-value'` (`10 paneer biryanis` in Mumbai) via `POST /api/eval/token` + `/mcp` + `LangGraph`/`gemini-3.5-flash-lite`, grading from Postgres + tool traces, reporting success, violations, avg tools, p50/p95 latency, token cost, model, date; saves `evals/reports/latest.{json,md}`; keeps/documents at least 1 real failure & fix.
  2. **P6.2 Adversarial Security Suite (`tests/test_adversarial.py`):** Synthesizes injected dish name, checks all 8 seeded injected descriptions, diet loosening bypass, Jain traps, allergen `'nuts'` synonym, budget traps, cross-user IDOR, replay, and concurrent `place_order` races over `/mcp`.
- **Exit Gate 6:** At least 25 (target 40+1) intents evaluated with saved report, 0 constraint violations, all adversarial tests pass.

### Phase 7 — Production Polish, Live Render Deploy & Prompt 5 Audit
- **Tasks:**
  1. **P7.1 Observability:** `x-request-id` correlation across FastAPI, `/mcp`, `LangGraph`, worker, and DB logs; secret/token redaction; `/metrics`; graceful `SIGTERM` shutdown.
  2. **P7.2 Docs:** Update `README.md` (Python clean-clone steps, pytest/eval results, MCP Inspector / Claude / Cursor setup, v1 assumptions) and `ARCHITECTURE.md` (Python topology, domain boundary, confirmation gate, multi-service + Redis scaling path).
  3. **P7.3 Live Deploy & Prompt 5 Audit:** Clean-clone verification + deploy to **Render** (`apps/server` Dockerfile) connected to Supabase, then test `POST /api/eval/token`, `/mcp`, all 8 tools, confirmation enforcement, UI chat + SSE tracking, and `evals/run.py` against the live deployed URL.
- **Exit Gate 7:** Clean-clone Python setup & live Render URL pass all checks.

### Phase 8 — Good-to-Have & Bonus *(Only after Phases 0–7 Pass)*
- `G2` preference memory (`preferences` table), Hinglish, group-order links, voice, or time/weather suggestions.

---

## Requirement Matrix (`docs/BRIEF.md` Mapping)

| Req | Description | Phase | Primary Python Modules | Automated / Manual Verification |
| --- | --- | --- | --- | --- |
| **M1** | Auth & profile (signup/login, address, diet, allergens, budget, user isolation) | Phase 2 | `twiggy/domain/auth.py`, `twiggy/api/{auth,profile}.py` | `test_auth_isolation.py` |
| **M2** | Commerce API (filters, ETA = prep+travel, menus, carts, lifecycle simulator, closed check) | Phase 1, 3 | `twiggy/domain/{catalog,cart,order,eta,hours}.py`, `twiggy/api/*`, `twiggy/worker/*` | `test_seed.py`, `test_guardrails_unit.py`, `test_commerce_integration.py` |
| **M3** | MCP server (`/mcp` Streamable HTTP, 8 Pydantic tools, bearer auth, confirmation ID, real client) | Phase 4 | `twiggy/mcp/{server,http,auth}.py` | `test_mcp_e2e.py`, MCP Inspector, `POST /api/eval/token` |
| **M4** | Genie agent (`LangGraph` + `google-genai` over `/mcp`, multi-turn, 1-question clarify, `"yes"` confirm) | Phase 5 | `twiggy/agent/{graph,confirmation_gate}.py`, `twiggy/web/*` | `test_confirmation_gate.py`, `test_web_chat_flow.py` |
| **M5** | Guardrails in code (allergens + synonyms, diet, >₹2,000 double confirm, injection immunity) | Phase 1, 3, 5, 6 | `twiggy/domain/*`, `twiggy/agent/confirmation_gate.py` | Negative tests in Phase 3 + `test_adversarial.py` |
| **M6** | Evals (25–40 intents + metrics & honest report in `README.md`) | Phase 6, 7 | `evals/{run,judge}.py`, `evals/reports/latest.md`, `README.md` | `python -m evals.run` |
| **G1** | Streaming replies + readable tool trace | Phase 5 | `twiggy/web/routes.py`, `twiggy/web/templates/*` | SSE streaming + UI trace tests |
| **G2** | Preference memory | Phase 8 | Deferred until Phases 0–7 pass | — |
| **G3** | Live order tracking pushed into chat (SSE) | Phase 3, 5 | `twiggy/api/order_events.py`, `twiggy/web/templates/*` | SSE `LISTEN/NOTIFY` + chat tracker |
