# Twiggy Genie

**Twiggy Genie** is an AI-native food ordering platform across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`) powered by a **100% Python backend & AI stack** (`FastAPI`, `Pydantic v2`, `SQLAlchemy 2.1 Async`, `Alembic`, official `mcp` Python SDK, `LangGraph` + `google-genai`) paired with a standalone `Next.js` browser UI (`apps/web`).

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
- **Stack / Model:** `FastAPI + MCPServer + LangGraph + google-genai` (`gemini-3.1-flash-lite`, production response cache disabled)
- **Date:** `2026-12-25T05:37:23.718284+00:00`
- **Task Success:** `40/41` (`97.6%`) across full batch (`39/40` on `data/intents.json` + **`mumbai-high-value` PASS**) with **`0` constraint violations**
  - **Honest Failure Note (`#1`):** The last saved report recorded `Satisfiable intent did not complete an order`. That 2026-12-25 run used Turn 2 in `evals/run.py` without `current_cart`; the model guessed a placeholder dish ID and hit `max_steps=8` after `view_cart` instead of `preview_order`. Current `evals/run.py` loads `view_cart` and passes `current_cart` into each eval turn. The last report remains **40/41** with intent 1 failing until a rerun finishes.
  - **Mumbai `> ₹2,000` Rule (`mumbai-high-value`):** `[mumbai-high-value] PASS | tools=4 | 7736ms | order=True` (`15` paneer biryanis, enforcing 2 explicit confirmations).
- **Average Tool Calls / Latency (Sleep-Excluded):** `3.61` tools/intent · `p50: 8,252 ms` · `p95: 58,891 ms`
- **Token Usage:** `571,283` input / `11,367` output (`~$0.04626 USD`)
- **Targeted Groq Verification (`openai/gpt-oss-120b`):** `[1] PASS | tools=4 | 37448ms | order=True` and `[mumbai-high-value] PASS | tools=4 | 40450ms | order=True`
- **Rerun:** Intent 1 and the full eval set were not rerun on `2026-12-26` (no `GROQ_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY` in that environment). The last report remains **40/41** with intent 1 failing.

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
