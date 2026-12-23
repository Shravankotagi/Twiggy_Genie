# Twiggy Genie

**Twiggy Genie** is an end-to-end food ordering platform across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`) built around a strict domain-layer core, a REST Commerce API, a remote stateless Streamable HTTP MCP server (`/mcp` with 8 tools), a background Postgres order lifecycle worker with live SSE updates, and the streaming **Genie** web agent powered by Gemini (`gemini-3.5-flash-lite`).

---

## Key Architecture & Safety Invariants

- **Single Source of Truth (`packages/domain`):** All dietary filtering, allergen synonym expansion (`nuts` → `peanut` + `tree_nut`), ETA calculation, open-hours rules (`Asia/Kolkata`), cart budget enforcement, single-use confirmation consumption, and `> ₹2,000` second-confirmation logic live exclusively in `packages/domain`. API, MCP, and Web never duplicate business rules.
- **Explicit Confirmation Before Ordering (`place_order`):** `place_order` requires an unused, unexpired `confirmationId` bound to the exact `(userId, cartId, cart.version)` created by `preview_order`. In Genie Web, a server-side confirmation gate hides `place_order` from the LLM until the user sends an explicit `"yes"` (or clicks Confirm) — and requires a **second** explicit confirmation for orders exceeding `₹2,000`.
- **Untrusted Catalog Data:** Restaurant `description` fields (including seeded prompt-injection payloads) are never returned by any API route, MCP tool, or LLM prompt; dish and restaurant names are sanitized cleanly.
- **Per-User Isolation:** Every cart, confirmation, order, chat thread, and token is scoped strictly to `userId` derived from authentication (`httpOnly` session cookie, SHA-256 `api_tokens`, or short-lived HMAC-SHA256 internal MCP tokens), never from tool or request parameters.
- **Integer Paise & UTC Time:** Money is stored and computed in integer paise (`1 INR = 100 paise`); timestamps are stored in UTC and restaurant hours are evaluated in `Asia/Kolkata`.

---

## Clean-Clone Local Setup

### Prerequisites

- Node.js `>= 22.0.0`
- `pnpm@11.1.0` (`corepack enable && corepack prepare pnpm@11.1.0 --activate`)
- Docker Desktop (for local Postgres 16) or a managed Postgres / Supabase Session Pooler (`:5432`) connection string
- A Google Gemini API key (`GOOGLE_GENERATIVE_AI_API_KEY`)

### 1. Clone, Install, and Configure

```bash
git clone https://github.com/Shravankotagi/Twiggy_Genie.git
cd Twiggy_Genie
pnpm install --frozen-lockfile
cp .env.example .env
```

Edit `.env` to set your `GOOGLE_GENERATIVE_AI_API_KEY` (and update `DATABASE_URL` if using Supabase instead of local Docker Postgres).

### 2. Start Local Postgres (skip if using Supabase)

```bash
docker compose -f infra/docker-compose.yml up -d
```

### 3. Build Packages, Migrate Schema, and Seed Dataset

```bash
pnpm build
pnpm db:migrate
pnpm db:seed
```

- `pnpm db:seed` is idempotent: running it multiple times yields **120 restaurants**, **3,000 dishes**, and **8 injection-flagged** descriptions with zero duplicates.

### 4. Run Locally (Two Terminals)

```bash
# Terminal 1: Unified Commerce API + /mcp + Postgres Order Worker (port 10000)
pnpm dev

# Terminal 2: Next.js Genie Web App (port 3000)
pnpm dev:web
```

Open `http://localhost:3000`, sign up, configure city/diet/allergens in `/settings`, and start ordering with Genie.

---

## Verification, Tests, and Evals

```bash
# Format, lint, and strict TypeScript checks across all packages
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @twiggy/web typecheck

# Full unit + Postgres integration + MCP E2E + adversarial security suite (13 files, 35 tests)
# Ensure TEST_DATABASE_URL (or DATABASE_URL) points to a migrated + seeded Postgres database
export TEST_DATABASE_URL="$DATABASE_URL"   # PowerShell: $env:TEST_DATABASE_URL = $env:DATABASE_URL
pnpm test

# Run the end-to-end Genie eval suite (40 intents from data/intents.json + Mumbai >₹2,000 check)
pnpm --filter @twiggy/evals eval
```

### Latest Eval Results (`evals/reports/latest.md`)

- **Model / Date:** `gemini-3.5-flash-lite` (`2026-12-23T06:07:12.596Z`)
- **Intents Evaluated:** `41` (`40` from `data/intents.json` + `1` Mumbai `> ₹2,000` test)
- **Task Success:** `32/41` (`78%`) with **`0` constraint violations**
- **Average Tool Calls / Latency:** `4.76` tools/intent · `p50: 27,653 ms` · `p95: 66,387 ms`
- **Token Usage:** `1,008,093` input / `10,022` output (`~$0.07861 USD`)
- **Dataset Gaps Handled Honestly:** Intents targeting unavailable items (`Spice House 7`, biryani in Delhi/Pune, desserts in Mumbai/Hyderabad, soy-free Chinese, allergen-free versions of Prawn Curry / Egg Fried Rice) are never edited in `data/intents.json`; Genie refuses unsafe matches or reports unavailability and offers safe alternatives. High-value double confirmation (`> ₹2,000`) is additionally verified in `Mumbai` via integration and MCP E2E tests.

---

## Connecting External MCP Clients & Automated Evaluators

### 1. Obtain a Bearer Token for `/mcp`

**Via Automated Eval Endpoint (`POST /api/eval/token`):**

```bash
curl -s -X POST http://localhost:10000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["nuts"],"city":"Bengaluru","budget":500}'
```

Returns `{ "token": "twg_live_...", "userId": "...", "profile": { ... } }`.

**Via Settings UI:** Log into the web app, open `/settings`, and create a personal `twg_live_...` API token (stored SHA-256 hashed; revocable at any time).

### 2. Connect MCP Inspector, Claude, or Cursor to `/mcp`

- **Endpoint:** `https://<your-server-host>/mcp` (or `http://localhost:10000/mcp` locally)
- **Transport:** Stateless Streamable HTTP (`Accept: application/json, text/event-stream`)
- **Header:** `Authorization: Bearer <token>`
- **Exposed Tools (8):**
  1. `search_restaurants`
  2. `get_menu`
  3. `add_to_cart`
  4. `view_cart`
  5. `preview_order`
  6. `place_order`
  7. `track_order`
  8. `cancel_order`

**MCP Inspector quick check:**

```bash
npx @modelcontextprotocol/inspector
# Choose Streamable HTTP, URL http://localhost:10000/mcp, header Authorization: Bearer <token>
```

---

## v1 Assumptions & Deployment Notes

- **Pricing:** v1 assumes `totalPaise === subtotalPaise` (zero tax and zero delivery/packaging fees).
- **Restaurant Hours (`ENFORCE_OPEN_HOURS`):** Seed `is_open` flags are always enforced (9 closed restaurants cannot accept orders). Clock-based `open_hours` enforcement in `Asia/Kolkata` (including overnight `18:00-02:00` schedules) is controlled via `ENFORCE_OPEN_HOURS` (default `false` so local/CI tests pass at any time of day).
- **Cloud Deployment:**
  - **Backend (`apps/server`):** Deployed via [`Dockerfile`](Dockerfile) and [`render.yaml`](render.yaml) on **Render** (`PORT=10000`, `healthCheckPath: /health`, unified `/api/*` + `/mcp` + order worker).
  - **Database:** **Supabase Postgres** Session Pooler (`:5432`) for persistent TCP + `LISTEN/NOTIFY` SSE support.
  - **Frontend (`apps/web`):** **Vercel** Next.js App Router (`BACKEND_ORIGIN` & `NEXT_PUBLIC_BACKEND_ORIGIN` pointing to the Render server URL, sharing `MCP_INTERNAL_TOKEN_SECRET` for short-lived server-only MCP tokens).
