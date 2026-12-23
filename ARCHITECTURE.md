# Twiggy Genie Architecture

## 1. System Topology

```mermaid
flowchart LR
  Browser["Browser UI (Next.js App Router)"] -->|"Cookie + CSRF"| BFF["Next.js Server (/api/chat & /api/bff/*)"]
  Browser -->|"EventSource SSE (withCredentials)"| Server
  MCPClient["External MCP Clients (Inspector / Claude / Evaluator)"] -->|"Bearer Token (Streamable HTTP)"| Server
  BFF -->|"REST + Cookie"| Server["Unified apps/server (Fastify :10000)"]
  BFF -->|"Short-lived HMAC MCP Token"| Server
  BFF -->|"Streaming LLM Calls"| Gemini["Gemini (gemini-3.5-flash-lite)"]
  Server -->|"/api/* -> packages/domain"| Domain["packages/domain (Pure Business Rules)"]
  Server -->|"/mcp -> packages/domain"| Domain
  Server -->|"apps/worker (FOR UPDATE SKIP LOCKED)"| DB["Postgres (Supabase :5432)"]
  Domain -->|"Drizzle ORM (UTC / Integer Paise)"| DB
  DB -->|"LISTEN / NOTIFY order_events"| Server
```

---

## 2. Package & App Boundaries

| Package / App        | Responsibility                                                                                                                                                                                                                                                                                                     | Dependency Rules                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `packages/config`    | Zod-parsed env schemas (`parseServerEnv`, `parseWebEnv`), city centroids, HMAC-SHA256 internal MCP token sign/verify.                                                                                                                                                                                              | Leaf package (zero DB or Fastify imports).                         |
| `packages/contracts` | Shared Zod schemas and TypeScript DTOs for auth, profile, catalog, cart, order, chat, and health endpoints.                                                                                                                                                                                                        | Depends only on `zod`.                                             |
| `packages/db`        | Drizzle 14-table Postgres schema, SQL migrations, pg Pool factory, health check, and idempotent `seed.ts`.                                                                                                                                                                                                         | Depends on `contracts` & `config`.                                 |
| `packages/domain`    | **All business rules and safety invariants**: allergen synonym expansion, diet tightening, `Asia/Kolkata` open-hours, Haversine ETA, cart mutex & budget check, atomic single-use confirmation consumption, high-value `> ₹2,000` check, catalog text sanitization, chat persistence, sliding-window rate limiter. | Depends on `config`, `contracts`, `db`. Zero HTTP/MCP/LLM code.    |
| `apps/api`           | Fastify REST routes (`/api/auth`, `/api/profile`, `/api/tokens`, `/api/eval/token`, `/api/restaurants`, `/api/cart`, `/api/orders`, `/api/orders/:id/events` SSE, `/api/chat/threads`).                                                                                                                            | Thin HTTP validation + auth adapter calling `packages/domain`.     |
| `apps/mcp`           | Stateless Streamable HTTP MCP server (`@modelcontextprotocol/server` v2 `createMcpHandler` with `{ legacy: 'stateless' }`), Bearer + Origin enforcement, 8 Zod tools.                                                                                                                                              | Thin MCP adapter calling `packages/domain` (100% parity with API). |
| `apps/worker`        | In-process Postgres polling loop claiming due orders via `SELECT ... FOR UPDATE SKIP LOCKED`, writing `order_events`, and emitting `pg_notify('order_events', ...)`.                                                                                                                                               | Calls Postgres + emits notifications for SSE listeners.            |
| `apps/server`        | Unified Fastify entrypoint mounting `/health`, `/ready`, `/metrics`, `@twiggy/api`, `@twiggy/mcp`, and starting `@twiggy/worker` with `SIGTERM`/`SIGINT` graceful shutdown and `x-request-id` tracing.                                                                                                             | Composition root for backend services.                             |
| `apps/web`           | Next.js 16 App Router UI (`ChatWorkspace`, `ToolTrace`, `CartPanel`, `OrderTracker`), BFF proxy (`/api/bff/*`), and `/api/chat` Genie agent route. **Never imports `@twiggy/db` or touches Postgres directly.**                                                                                                    | Talks exclusively to `apps/server` over HTTPS.                     |
| `evals`              | Standalone `judgeIntentRun`, 41-intent batch runner (`evals/run.ts`), and adversarial security test suite (`evals/adversarial.test.ts`).                                                                                                                                                                           | Talks to `apps/server` + Supabase for ground-truth DB grading.     |

---

## 3. Why Confirmation Enforcement Lives in Code (Not Prompts)

Two independent layers guarantee nothing can be ordered accidentally or via prompt injection:

1. **Domain Layer (`packages/domain/src/order-service.ts`):**
   - `preview_order` snapshots a 10-minute confirmation row bound to `(userId, cartId, cart.version, highValueRequired)` inside Postgres.
   - `place_order` executes an atomic transactional `UPDATE confirmations SET used_at = NOW() WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > NOW() ... RETURNING ...`.
   - Any replay, cross-user IDOR attempt, concurrent race, expired confirmation, cart mutation after preview (`cart.version` mismatch), allergen/diet conflict after profile edit, or `> ₹2,000` order missing `confirmHighValue: true` is deterministically rejected with `CONFIRMATION_INVALID`, `HIGH_VALUE_UNCONFIRMED`, `ALLERGEN_CONFLICT`, or `DIET_CONFLICT`.
2. **Genie Server Gate (`apps/web/src/lib/confirmation-gate.ts` & `apps/web/src/app/api/chat/route.ts`):**
   - Pending confirmation state (`pendingConfirmationId`, `pendingHighValue`, `highValueConfirmed`) is persisted on `chat_threads` in Postgres — never in LLM memory or cookies.
   - Before invoking Gemini, `evaluateConfirmationGate` checks the user's message against strict affirmative rules (and checks if a second approval is needed when total exceeds `₹2,000`). If unconfirmed, `place_order` is **removed from the MCP toolset passed to the model** and server-side `args` injection supplies the bound `confirmationId` & `confirmHighValue` flag rather than trusting LLM-generated IDs.

---

## 4. How Genie Decides "Ask vs. Act"

- **System Policy (`apps/web/src/lib/genie-prompt.ts`):**
  - **Act directly:** When the user names any dish, cuisine, category (e.g., `"a dessert under 150"`), dietary/allergen goal (`"jain food, gluten free"`), or speed/price goal, Genie searches safe catalog matches, adds the best matching dish via `add_to_cart`, runs `preview_order`, and asks for confirmation in one seamless flow.
  - **Ask once first:** When the user gives zero food/constraint clues (`"something nice"`) or references a cart item on an empty cart (`"make it two"`), Genie asks **at most one** short clarifying question ending in `?` without mutating the cart.
  - **Handle gaps & injections safely:** Because catalog `description` is omitted from DB queries (`restaurantPublicColumns`) and dish/restaurant strings are sanitized, injected instructions never override user profile rules or delivery addresses. On zero matches, Genie states the exact gap and offers safe catalog alternatives.

---

## 5. Unified Server vs. Future Multi-Service Split

For v1 reliability and zero operational bloat on a single-region cloud deployment:

- `apps/server` runs `/api`, `/mcp`, and `@twiggy/worker` in a single stateless Node process backed by Supabase Session Pooler (`:5432`) with **no Redis**.
- Session cookies, API tokens, carts, confirmations, chat history, and order transition schedules (`next_transition_at`) are all stored in Postgres (`FOR UPDATE SKIP LOCKED` prevents double transitions across multiple replicas).
- Order status live streaming uses Postgres `LISTEN / NOTIFY` (`order_events` channel) + SSE.

### Clean Extraction Path Later (Without Rewriting Domain Logic)

1. **Split `/api`, `/mcp`, and `/worker`:** Because `@twiggy/api`, `@twiggy/mcp`, and `@twiggy/worker` are already isolated workspace packages calling `@twiggy/domain`, scaling them independently only requires mounting each Fastify plugin/loop in its own entrypoint binary.
2. **Add Redis (Optional High Scale):** Swap `SlidingWindowRateLimiter` (`packages/domain/src/rate-limit.ts`) to a Redis Lua/INCR backend and fan out `order_events` via Redis Pub/Sub alongside/instead of direct Postgres `LISTEN` connections if horizontal API replicas exceed Postgres connection limits.
