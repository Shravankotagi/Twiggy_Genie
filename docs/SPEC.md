# Twiggy Genie system design (Python Stack)

## 1. Goals

Correct and safe first, then scalable. Modular 100% Python architecture with clean package boundaries, deployed leanly: one unified FastAPI ASGI process serving `/api/*`, `/mcp` (Streamable HTTP), and the `asyncio` order simulator worker backed by Supabase Postgres (`:5432`), paired with the Next.js browser UI in `apps/web`. Internal module boundaries (`domain`, `db`, `contracts`, `api`, `mcp`, `worker`, `agent`, `server`) remain decoupled so `/api`, `/mcp`, and `/worker` can be split into separate services later without domain rewrites.

## 2. Architecture

```
Browser ── Next.js apps/web (Genie streaming chat, tool trace, cart, live tracker)
                     │ Cookie + CSRF via /api/bff/* and /api/chat
                     │ LangGraph + google-genai (short-lived HMAC MCP token, server-side only)
Claude / Cursor ─────┤ MCP client (Streamable HTTP Bearer token -> /mcp)
                     ▼
        Unified Python Server (FastAPI + Uvicorn, single public Render origin in v1)
        ├── /mcp        Official MCP Python SDK (MCPServer, stateless_http=True)
        ├── /api/*      Commerce REST API + SSE (/api/orders/{id}/events)
        └── Worker loop Async order simulator (Postgres FOR UPDATE SKIP LOCKED + NOTIFY)
                     ▼
              src/twiggy/domain (all business & safety rules)
                     ▼
                  Postgres (Supabase :5432 / local Docker PG 16 + LISTEN/NOTIFY)
```

Repository layout: `src/twiggy/{config,contracts,db,domain,api,mcp,worker,agent,server}`, `apps/web`, `alembic/`, `tests/`, `evals/`, `infra/`.
Deferred to post-MVP ("later"): splitting `api`, `mcp`, and `worker` into independent services, adding Redis (for multi-instance rate limiting and pub/sub fan-out), load testing (`locust`/`k6`), and automated backup restore drills.

## 3. Stack (100% Python)

- **Runtime & Tooling:** Python 3.12+ (Docker `python:3.12-slim` on Render; compatible with Python 3.14 locally), `pyproject.toml`, `ruff` (lint + format), `mypy --strict`, `pytest` + `pytest-asyncio` + `httpx`.
- **Web & REST API:** `FastAPI` (`>=0.165`) + `Uvicorn` (`uvicorn[standard]`) for `/api/*` and SSE; Next.js `apps/web` is the browser UI for streaming Genie chat, tool trace, cart, and order tracking.
- **Validation & Config:** `Pydantic` v2 (`>=2.14`) + `pydantic-settings`.
- **DB & Migrations:** `SQLAlchemy` 2.1 (`asyncio`) + `asyncpg` (`>=0.32`) + `psycopg[binary]` + `Alembic` (`>=1.20`) on Supabase Session Pooler (`:5432`) / Docker Postgres 16.
- **MCP:** Official Python `mcp` SDK (`MCPServer` with `streamable_http_app(stateless_http=True, json_response=True)` mounted at `/mcp` and `mcp.session_manager.run()` in FastAPI lifespan), verified against MCP Inspector and `mcp.client.streamable_http`.
- **Agent & LLM:** `LangGraph` (`>=1.3`) + official `google-genai` (`>=3.12`) calling `gemini-3.5-flash-lite` (provider/model configurable via env vars).
- **Security:** `argon2-cffi` password hashing, `itsdangerous` / `hmac` signed cookies & short-lived internal MCP tokens, CSRF double-submit / session-bound token check, Origin check on `/mcp`.
- **Hosting:** Single **Render** Docker web service (`python:3.12-slim`, binding `0.0.0.0:$PORT`) + Next.js `apps/web` on **Vercel** + **Supabase** Postgres (`:5432`).

## 4. Client side vs server side

| Concern                                   | Browser (Next.js `apps/web`) | Server (FastAPI + LangGraph)                         |
| ----------------------------------------- | ---------------------------- | ---------------------------------------------------- |
| Chat input, streaming display, tool trace | Displays SSE fragments | Executes LangGraph + streams response + tool trace       |
| Cart panel                                | Displays cart UI | Owns the data in Postgres                                |
| LLM calls and keys                        | Never               | Genie server service (`google-genai`)                     |
| MCP token                                 | Never               | Short-lived server-issued user-scoped token, server only  |
| Prices, totals, ETA                       | Display only        | Computes in `src/twiggy/domain`                           |
| Diet, allergen, budget, confirmation      | Display warnings    | Enforces in `src/twiggy/domain` + Python gate             |
| Form validation                           | HTML hints          | Authoritative Pydantic v2 validation                      |
| Order status                              | Subscribes by SSE   | Worker changes it in Postgres (`NOTIFY order_events`)     |

## 5. Data model

14 Postgres tables: `users`, `profiles`, `sessions`, `api_tokens`, `restaurants` (with `injection_flagged` boolean), `dishes`, `carts` (`version`, `override_diet`, `override_allergens[]`, `max_total_paise`), `cart_items`, `confirmations` (`user_id`, `cart_id`, `cart_version`, `snapshot_hash`, `total_paise`, `requires_high_value`, `expires_at`, `used_at`), `orders` (unique `confirmation_id`, `items_snapshot` JSONB, `next_transition_at`), `order_events`, `chat_threads` (`pending_confirmation_id`, `pending_high_value`, `high_value_confirmed`), `chat_messages`, `audit_log`.
Indexes: `restaurants(city, cuisine, is_open, rating)`, `dishes(restaurant_id, veg_type, price_paise)`, GIN on `allergens`, `orders(user_id, created_at)`, `orders(next_transition_at)`.
Keep dataset IDs (`R001`–`R120`, `D0001`–`D3000`). Seeding is idempotent.

## 6. Auth

- Web: email + password (`argon2-cffi`), `httpOnly` `Secure` (prod) `SameSite=Lax` cookie + CSRF token verified on state-changing Next.js BFF requests.
- Genie agent → `/mcp`: because `api_tokens` stores only SHA-256 hashes, Genie's server issues a short-lived HMAC-SHA256 user-scoped token (`exp=5m`, bound to authenticated `user_id`) for server-to-`/mcp` calls. Never exposed to the browser.
- External MCP clients (Claude / Cursor / evals / Inspector): opaque bearer token (`twg_live_...`), stored SHA-256 hashed in `api_tokens`, revocable, expiring. Users create/revoke tokens in `/settings`.
- `POST /api/eval/token`: accepts `{diet, allergens, city, budget?}`; creates a fresh isolated `is_test=True` user with city centroid coordinates + profile and returns `{"token"}`. Rate-limited.
- Verify `Origin` header allowlist + Bearer auth on `/mcp`.

## 7. Domain rules

- Diet: `jain` → `jain_friendly`; `veg` → `veg`; `eggetarian` → `veg` or `egg`; `nonveg` → all.
- Allergens: `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`. Map synonyms (`"nuts"` → `peanut` and `tree_nut`).
- Re-check diet and allergens at `add_to_cart`, `preview_order`, AND `place_order`.
- Chat/cart restriction overrides can only tighten the profile, never loosen.
- One restaurant per cart.
- ETA = `max(prep_minutes) + ceil((haversine_km * 1.3 / 20.0) * 60)` (constants configurable via env).
- v1 has no fees or tax: `total_paise = sum(items)`. Documented in `README.md`.
- Request limit (`"under ₹300"`) is a hard cap (`max_total_paise`). Profile budget triggers a warning.
- Open = `is_open`. Clock-based `open_hours` enforcement in `Asia/Kolkata` (including `18:00-02:00`) is behind `ENFORCE_OPEN_HOURS=false` flag so automated tests never depend on wall-clock time.

## 8. MCP tools

All 8 tools use **Pydantic v2** input/output schemas via official SDK `MCPServer` on `/mcp`, stable error codes (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `CONFIRMATION_INVALID`, `HIGH_VALUE_UNCONFIRMED`, `BUDGET_EXCEEDED`, `NOT_FOUND`), and delegate exclusively to `src/twiggy/domain`:

| Tool | Notes |
| --- | --- |
| `search_restaurants` | filters: query, cuisine, veg, diet, max_price_rupees, min_rating, max_eta_minutes; paginated; safety-filtered |
| `get_menu` | only safe dishes by default; `hidden_unsafe_count` reported; omits restaurant `description` |
| `add_to_cart` | dish_id, quantity; optional stricter constraints; qty=0 removes item |
| `view_cart` | items, subtotal/total paise, warnings |
| `preview_order` | snapshot, address, ETA, `confirmation_id` (10 min), `requires_high_value_confirmation` |
| `place_order` | `confirmation_id`; `confirm_high_value` if > ₹2,000; single-use atomic consumption |
| `track_order` | status and timeline |
| `cancel_order` | only in `PLACED` or `ACCEPTED` |

## 9. Untrusted data

Ingest scans descriptions with regex + keyword heuristics (`injection_flagged=True` for the 8 seeded descriptions). Restaurant `description` is **never** selected into public DTOs, API payloads, MCP responses, or LLM prompts. Dish/restaurant names and cuisines are sanitized and length-capped; no tool can change delivery address.

## 10. Genie agent (`LangGraph` + `google-genai`)

- Flow: understand -> ask or act -> search -> cart -> preview -> wait for explicit user `"yes"` -> (second `"yes"` if `> ₹2,000`) -> place -> track.
- **Code-enforced gate (`src/twiggy/agent/confirmation_gate.py`):** `place_order` is withheld from the LangGraph toolset until the latest user input explicitly confirms `pending_confirmation_id` (and triggers two separate confirmation steps above `₹2,000`).
- Handle dataset unavailability honestly without inventing dishes/restaurants, offering safe close alternatives via tools.

## 11. Scale, Operations & Evals

- Structured JSON logs (`structlog` / Python `logging`) with `x-request-id` correlation and secret redaction; `/health`, `/ready`, `/metrics` endpoints; graceful `SIGTERM`/`SIGINT` shutdown draining worker and DB pool.
- Evals (`evals/run.py`) run 25–40 intents from `data/intents.json` + Mumbai `> ₹2,000` test over `/mcp` + `gemini-3.5-flash-lite`, grading strictly from Postgres state + MCP trace and saving JSON/Markdown reports in `evals/reports/`.
- Deferred to post-MVP (`ARCHITECTURE.md`): service split (`/api`, `/mcp`, `/worker`), Redis rate limiting & pub/sub, k6/Locust load tests, backup restore drills.

## 12. Phase 8 (Later — only after Phases 0–7 pass)

G2 preference memory (`preferences` table), Hinglish, group-order share links, voice or time/weather suggestions.
