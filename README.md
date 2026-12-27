# Twiggy Genie

**Twiggy Genie** is an AI-native food ordering platform across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`) powered by a **100% Python backend & AI stack** (`FastAPI`, `Pydantic v2`, `SQLAlchemy 2.1 Async`, `Alembic`, official `mcp` Python SDK, `LangGraph` + `google-genai`) paired with a standalone `Next.js` browser UI (`apps/web`).

Bonus features on the live UI: browser voice ordering (speech in and spoken replies), group-order share links, and 5 weather / time-of-day suggestion chips.

---

## Key Safety Invariants (Enforced in Python Code)

1. **Domain Layer Only (`src/twiggy/domain/`):** Dietary filtering (`jain`, `veg`, `eggetarian`, `nonveg`), strict allergen synonym expansion (`nuts`, `kaju`, `dry fruits`, `peanut allergy`, `peanut butter`, `soy sauce`, `prawn curry` — unknown allergens return HTTP `400 VALIDATION_ERROR` everywhere including `/api/eval/token`), ETA calculation, `Asia/Kolkata` open hours, cross-city cart/order blocking, single-restaurant cart mutex, budget caps, single-use confirmation consumption, and `> ₹2,000` checks live strictly in `src/twiggy/domain/`. API, MCP, and Agent never duplicate rules.
2. **Confirmation Before Ordering (`place_order`):** `place_order` atomically consumes an unexpired, unused `confirmation_id` scoped to `(user_id, cart_id, cart.version)` in Postgres. In Genie (`src/twiggy/agent/confirmation_gate.py`), `place_order` is withheld from LangGraph's tool declarations until explicit human `"yes"` (and a **second** explicit `"yes"` above `₹2,000`).
3. **Untrusted Catalog Data:** Restaurant `description` fields (including 8 seeded prompt-injection payloads) are never returned by any SQL projection, API response, MCP tool, or LLM prompt; dish and restaurant names are sanitized.
4. **Per-User Isolation:** Carts, confirmations, orders, chat threads, and tokens are scoped to `user_id` derived solely from authentication (`httpOnly` cookie session + CSRF, SHA-256 `api_tokens`, or short-lived HMAC-SHA256 internal MCP tokens).
5. **Integer Paise & UTC Time:** All prices/totals are stored in integer paise (`1 INR = 100 paise`); timestamps are UTC, restaurant hours evaluated in `Asia/Kolkata`.

---

## Clean-Clone Local Setup

### Prerequisites
- Python `>= 3.12`
- Node.js `>= 22.0.0` & `pnpm@11.1.0` (for the standalone `apps/web` Next.js UI)
- Docker Desktop (local Postgres 16) or a managed Postgres / Supabase Session Pooler (`:5432`) URL
- Google Gemini (`GOOGLE_GENERATIVE_AI_API_KEY`) and/or Groq API key (`GROQ_API_KEY`, `LLM_PROVIDER=auto|groq|gemini`, default `openai/gpt-oss-120b`)

### 1. Clone, Python Environment, and Configuration
```bash
git clone https://github.com/Shravankotagi/Twiggy_Genie.git
cd Twiggy_Genie
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
pnpm --dir apps/web install
cp .env.example .env
```
Edit `.env` to set `GOOGLE_GENERATIVE_AI_API_KEY` (and `DATABASE_URL` if pointing at Supabase instead of local Docker Postgres).

### 2. Start Postgres, Migrate Schema, and Seed Dataset
```bash
docker compose -f infra/docker-compose.yml up -d
alembic upgrade head
python -m twiggy.db.seed
```
- `python -m twiggy.db.seed` is idempotent: running twice yields **120 restaurants**, **3,000 dishes**, and **8 injection-flagged** descriptions with zero duplicates.

### 3. Run Locally (Two Terminals)
```bash
# Terminal 1: FastAPI Commerce API + /mcp + LangGraph Genie Agent + Order Worker (port 10000)
uvicorn twiggy.server.main:app --host 0.0.0.0 --port 10000 --reload

# Terminal 2: Standalone Next.js Browser UI (port 3000)
pnpm --dir apps/web dev
```
If Next cannot start, run `pnpm --dir apps/web install` and retry `pnpm --dir apps/web dev`.

---

## Verification, Tests, and Evals

```bash
# Python lint, formatting, and strict typing
ruff format --check src tests evals alembic
ruff check src tests evals alembic
mypy src tests evals

# Standalone Next.js UI typecheck & production build
pnpm --dir apps/web typecheck
pnpm --dir apps/web build

# Full Python unit + Postgres integration + /mcp E2E + LangGraph + adversarial security suite (45 tests)
export TEST_DATABASE_URL="$DATABASE_URL"   # PowerShell: $env:TEST_DATABASE_URL = $env:DATABASE_URL
export REQUIRE_DB_TESTS=1                  # Fail CI/runs if any safety or DB test skips
pytest -ra

# End-to-end Genie eval suite (40 intents from data/intents.json + Mumbai >₹2,000 check; excludes pacing/retry sleeps)
python -m evals.run
```

### Latest Eval Results (`evals/reports/latest.md`)
- **Stack / Model:** `FastAPI + MCPServer + LangGraph + groq` (`openai/gpt-oss-20b` across rotated active keys, production response cache disabled)
- **Date:** `2026-12-27T13:28:27.158194+00:00`
- **Task Success:** `35/41` (`85.4%`) with **`0` constraint violations**
- **High-Value Safeguard (`mumbai-high-value`):** `PASS | tools=6 | 29466ms | order=True`
- **Average Tool Calls / Latency (Sleep-Excluded):** `3.61` tools/intent · `p50: 13,068 ms` · `p95: 18,751 ms`
- **Token Usage:** `563,345` input / `51,661` output (`~$0.05775 USD`)
- All 6 remaining failures (two `413` fallback cases, one malformed tool-arg JSON, one incomplete order, and two refusal wording gaps) are recorded unchanged in `evals/reports/latest.md`.

---

## Connecting External MCP Clients & Automated Evaluators

### 1. Obtain a Bearer Token for `/mcp`
```bash
curl -s -X POST http://localhost:10000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["nuts"],"city":"Bengaluru","budget":500}'
```
Returns `{"token": "twg_live_..."}`. Registered users can also create/revoke personal API tokens in `/settings`.

### 2. Connect MCP Inspector, Claude, or Cursor to `/mcp`
- **Endpoint:** `https://<your-render-host>/mcp` (or `http://localhost:10000/mcp` locally)
- **Transport:** Stateless Streamable HTTP (`MCPServer` official Python `mcp` SDK)
- **Header:** `Authorization: Bearer <token>`
- **Exposed Tools (8, all with typed Pydantic `outputSchema` in `tools/list`):** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

---

## Live Deployment URLs

- **Genie Web App (Vercel / Next.js UI):** https://twiggy-genie-sigma-three.vercel.app
- **Commerce API & Remote `/mcp` Server (Render / Python FastAPI):** https://twiggy-genie-ziw0.onrender.com
  - Health: `GET https://twiggy-genie-ziw0.onrender.com/health`
  - Readiness: `GET https://twiggy-genie-ziw0.onrender.com/ready`
  - MCP Endpoint: `https://twiggy-genie-ziw0.onrender.com/mcp`
  - Eval Token Contract: `POST https://twiggy-genie-ziw0.onrender.com/api/eval/token`

---

## v1 Assumptions & Deployment Notes
- **Pricing:** `total_paise == subtotal_paise` in v1 (zero tax or delivery fees).
- **Restaurant Hours:** `is_open` always blocks closed restaurants; `Asia/Kolkata` clock checks (`18:00-02:00`) are toggled via `ENFORCE_OPEN_HOURS=false` by default for time-independent tests.
- **Hosting:** Unified Python server (`Dockerfile` + `render.yaml`) on **Render**, **Supabase Postgres** Session Pooler (`:5432` for IPv4 + `LISTEN/NOTIFY`), and standalone `apps/web` UI on **Vercel**.
- **Voice:** `apps/web` uses the browser Web Speech API (`en-IN` dictation and spoken replies). Microphone access is limited to this origin.
- **Group orders:** The host creates a share link from the basket. Guests open `/group/{token}`, add dishes under the **host's** diet and allergies only, and may change or remove only items they added. Only the host can preview, confirm, and place the order.
- **Weather picks:** Authenticated `GET /api/weather/suggestions` returns city weather from Open-Meteo plus 5 time-of-day suggestion chips.

---

## Test Logins (Browser UI & API)

- **Browser UI (`/signup` & `/login`):** `python -m twiggy.db.seed` seeds the 120 restaurants and 3,000 dishes without hardcoded demo user passwords. To test in an incognito window, open `https://twiggy-genie-sigma-three.vercel.app/signup` (or `/login`), create a fresh account (choose city, address, diet, allergens, and optional default budget), and you are signed in immediately with an `httpOnly` session cookie.
- **Automated / MCP Evaluator Bearer Token (`POST /api/eval/token`):** Call `POST https://twiggy-genie-ziw0.onrender.com/api/eval/token` with `{"diet":"veg","allergens":["nuts"],"city":"Bengaluru","budget":500}` to mint a fresh isolated user + bearer token (`{"token": "twg_live_..."}`) usable directly against `/mcp` and `/api/*`.

---

## Feature Status

| Category | Feature | Status | Notes |
|---|---|---|---|
| **M1** | Auth & dietary/allergen profile | Complete | Argon2id sessions, CSRF, SHA-256 `api_tokens`, strict allergen validation, per-user isolation. |
| **M2** | Commerce API & order lifecycle | Complete | Filters, Haversine ETA, `Asia/Kolkata` hours, closed-restaurant checks, `asyncio` worker (`PLACED → DELIVERED`). |
| **M3** | Remote MCP server (`/mcp`) | Complete | Stateless Streamable HTTP, 8 Pydantic-typed tools with `outputSchema`, `confirmationId` enforcement. |
| **M4** | Genie conversational agent | Complete | Multi-turn cart edits, clarifying questions, structured preview, `"yes"` confirmation gate. |
| **M5** | Code-level safety guardrails | Complete | Domain-layer allergen/diet/budget/`> ₹2,000`/cross-city/closed-restaurant checks; restaurant `description` stripped. |
| **M6** | End-to-end eval harness | Complete | Reproducible runner (`python -m evals.run`) across all 40 `data/intents.json` + Mumbai `> ₹2,000` case. |
| **G1** | Streaming chat + tool trace | Complete | Real-time SSE response & collapsible tool-call trace UI (`ToolTrace`). |
| **G2** | Recent-order preference memory | Complete | `get_recent_order_preferences` injected into Genie system prompt. |
| **G3** | Live order tracking (SSE) | Partial / Panel | Postgres `LISTEN/NOTIFY` SSE updates the live `OrderTracker` panel alongside an inline `Order Confirmed` card + `Track Live` link in chat. |
| **Bonus** | Voice ordering (speech in & out) | Complete | Browser Web Speech dictation (manual start/stop across pauses) and spoken replies (`en-IN`). |
| **Bonus** | Group ordering share links | Complete | Host share/lock/close controls, `/group/{token}` guest view, guest item-ownership & host safety enforcement. |
| **Bonus** | Time-of-day & weather picks | Complete | Open-Meteo city weather + `Asia/Kolkata` time slot + 5 quick mood chips + Genie prompt context. |
| **Bonus** | Hinglish | Not built | No dedicated Hinglish prompt/eval track added in v1. |

---

## AI Usage Log

| Stage | AI Tool / Model | How Used & Human Verification |
|---|---|---|
| **Architecture & Coding** | Antigravity AI coding assistant (assisted drafting Python FastAPI, MCP server, LangGraph agent, Next.js UI, Alembic migrations, and tests) | All business & safety invariants (`src/twiggy/domain/`), DB migrations, and API contracts were reviewed and verified with `ruff`, `mypy --strict` (83 files), `tsc`, `next build`, and `pytest -ra` (`REQUIRE_DB_TESTS=1`). |
| **Runtime Agent LLM** | `google-genai` (`gemini-3.5-flash-lite` / `gemini-3.1-flash-lite`) and Groq (`openai/gpt-oss-120b` with `qwen/qwen3.8-27b` fallback) | Used solely for natural-language intent understanding and tool selection over `/mcp`; all diet, allergen, budget, confirmation, and `> ₹2,000` enforcement executes deterministically in Python code. |
| **Evals & Auditing** | Automated E2E judge (`evals/run.py`, `evals/judge.py`) | Executed end-to-end against real seeded Postgres and `/mcp` tools (`evals/reports/latest.md` committed unchanged). |
