# Twiggy Genie Architecture (Python Backend & AI Stack)

## 1. System Topology

```mermaid
flowchart LR
  Browser["Next.js Browser UI (apps/web)"] -->|"Cookie + CSRF (/api/bff/*, /api/chat)"| Server["Unified Python FastAPI Server (:10000)"]
  Browser -->|"EventSource SSE (/api/orders/{id}/events)"| Server
  MCPClient["External MCP Clients (Inspector / Claude / Evaluator)"] -->|"Bearer Token (Streamable HTTP /mcp)"| Server
  Server -->|"LangGraph + google-genai / GroqCaller"| Gemini["Google Gemini / Groq APIs"]
  Server -->|"/api/* -> src/twiggy/domain"| Domain["src/twiggy/domain (All Business & Safety Rules)"]
  Server -->|"/mcp -> src/twiggy/domain"| Domain
  Server -->|"src/twiggy/worker (FOR UPDATE SKIP LOCKED)"| DB["Postgres (Supabase :5432 / Docker PG 16)"]
  Domain -->|"SQLAlchemy 2.1 Async (UTC / Integer Paise)"| DB
  DB -->|"LISTEN / NOTIFY order_events"| Server
```

---

## 2. Module Boundaries

| Module | Responsibility | Dependency Rules |
|---|---|---|
| `src/twiggy/config` | `pydantic-settings` env config, 6-city centroid defaults, HMAC-SHA256 internal MCP tokens. | Leaf module (no DB or HTTP imports). |
| `src/twiggy/contracts` | Pydantic v2 DTOs & strict input/output schemas. | Depends only on `config` & `pydantic`. |
| `src/twiggy/db` | SQLAlchemy 2.1 14-table models, asyncpg pool, Alembic migrations (`alembic/`), idempotent `seed.py`. | Depends on `config` & `domain.sanitize`. |
| `src/twiggy/domain` | **All business & safety rules**: diet tightening, allergen synonyms, ETA, IST hours, catalog projections (omitting `description`), cart mutex/budget, atomic `confirmations`, chat persistence, auth/tokens, rate limiting. | Pure Python + SQLAlchemy queries; zero FastAPI, MCP, or LLM imports. |
| `src/twiggy/api` | FastAPI routers (`/api/auth`, `/api/profile`, `/api/tokens`, `/api/eval/token`, `/api/restaurants`, `/api/cart`, `/api/orders`, `/api/orders/{id}/events` SSE, `/api/chat/threads`, `/api/chat`, `/api/group-orders`, `/api/weather/suggestions`). | Thin Pydantic/auth adapter calling `domain` & `agent`. |
| `src/twiggy/mcp` | Official Python `mcp` SDK (`MCPServer` stateless Streamable HTTP on `/mcp`), pure-ASGI Bearer + Origin + `x-request-id` middleware, 8 Pydantic tools. | Thin MCP adapter calling `domain` (100% parity with REST API). |
| `src/twiggy/agent` | `LangGraph` `StateGraph` + `google-genai` / `GroqCaller` connecting to `/mcp` via short-lived internal HMAC token, preserving Gemini `thought_signature` parts and enforcing `confirmation_gate.py`. | Never imports `db` tables directly; acts through `/mcp`. |
| `src/twiggy/worker` | `asyncio` polling worker (`FOR UPDATE SKIP LOCKED`) advancing due orders and emitting `pg_notify('order_events', ...)`. | Independent background task started in FastAPI lifespan. |
| `apps/web` | Standalone Next.js 16 + React 19 UI (streaming chat, live cards, Web Speech voice input & spoken replies, weather chips, host group-order controls, guest page `/group/{token}`) + `/api/bff/*`, `/api/chat`, and `/api/group/{token}` thin proxy. | Zero database or AI/business logic; talks solely to Python FastAPI. |

---

## 3. Why Confirmation Enforcement Lives in Code

1. **Domain Layer (`src/twiggy/domain/order_service.py`):** `preview_order` binds a 10-minute confirmation row to `(user_id, cart_id, cart.version, requires_high_value)`. `place_order` performs a transactional `UPDATE confirmations SET used_at = NOW() WHERE id = :id AND user_id = :uid AND cart_version = :ver AND used_at IS NULL AND expires_at > NOW() RETURNING id`, rejecting replays, expired/stolen IDs, modified carts, or missing `confirmHighValue=True` above `₹2,000`.
2. **LangGraph Server Gate (`src/twiggy/agent/confirmation_gate.py` & `graph.py`):** `place_order` is removed from Gemini's `FunctionDeclaration` list until the user sends an explicit `"yes"` (and a second `"yes"` when total exceeds `₹2,000`), and server code injects the bound `confirmationId` and `confirmHighValue` flag directly.

---

## 4. Bonus: voice, group orders, weather

- **Voice:** Browser-only Web Speech in `apps/web/src/lib/voice.ts`. Audio never goes to the Python server.
- **Group orders:** `group_order_sessions` plus `cart_items.added_by_name`. Guest writes go through `group_order_service.group_update_item`, which reuses host cart diet/allergen checks and allows a guest to change or remove only items tagged with their name. Host diet and allergies are the only safety profile on the shared link.
- **Weather:** `weather_service` calls Open-Meteo for the profile city, maps `Asia/Kolkata` time slots, and returns 5 suggestion chips. Failures fall back to a local default; catalog text is still treated as untrusted.

---

## 5. Scaling & Future Multi-Service Split

v1 runs `/api`, `/mcp`, `/api/chat`, and `@twiggy/worker` inside a single stateless Render container without Redis (`x-request-id` propagation, `/health`, `/ready`, `/metrics`). When horizontal scaling is needed:
1. Mount `twiggy.api`, `twiggy.mcp`, and `twiggy.worker` in separate ASGI/worker containers (all already decoupled modules).
2. Back `SlidingWindowRateLimiter` and `order_events` fan-out with Redis if multi-instance concurrency exceeds Postgres connection limits.
