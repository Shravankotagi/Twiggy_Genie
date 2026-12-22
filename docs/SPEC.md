# Twiggy Genie system design

## 1. Goals

Correct and safe first, then scalable. Modular domain with clean package boundaries, deployed leanly for a 3-day solo build: one unified backend process serving `/api/*`, `/mcp`, and the order simulator worker, plus the Next.js web app. Service boundaries stay clean in `packages/*` and `apps/*` so `/api`, `/mcp`, and `/worker` can be split into separate deployments later without domain rewrites.

## 2. Architecture

```
Browser ── Next.js web (UI + server routes: Genie agent, LLM calls)
                     │ MCP client, short-lived server-issued user-scoped token
Claude / Cursor ─────┤
                     ▼
        Unified Backend (one public origin, single instance in v1)
        ├── /mcp        MCP server (stateless HTTP handler)
        ├── /api/*      Commerce API (stateless HTTP handlers)
        └── Worker loop Order simulator (Postgres FOR UPDATE SKIP LOCKED)
                     ▼
              packages/domain (all business & safety rules)
                     ▼
                  Postgres (Neon / managed PG + LISTEN/NOTIFY)
```

Monorepo: `apps/web`, `apps/api`, `apps/mcp`, `apps/worker` (composed into `apps/server` for single-process deployment in v1), `packages/{domain,db,contracts,config}`, `evals/`, `infra/`.
Deferred to post-MVP ("later"): splitting `api`, `mcp`, and `worker` into independent services, adding Redis (for multi-instance rate limiting and pub/sub fan-out), load testing (k6), and automated backup restore drills.

## 3. Stack (verify current stable versions before installing)

Node.js 22+ (ESM), TypeScript (strict, no `any`), pnpm workspaces.

- Web: Next.js + React + Tailwind.
- Backend API: Fastify.
- DB: Postgres + Drizzle ORM.
- MCP: `@modelcontextprotocol/server` + `@modelcontextprotocol/node` (v2, spec `2026-07-28`, verify interoperability with `2025-11-25` clients / MCP Inspector).
- Agent: Vercel AI SDK `ai` (v7+) + `@ai-sdk/mcp` (`createMCPClient`) with a provider-agnostic model setting via env vars.
- Testing & CI: Vitest, Playwright (smoke/UI), GitHub Actions, Docker Compose (local Postgres).
- Hosting: `apps/web` on Vercel; unified backend (`apps/server`: `/api`, `/mcp`, worker) on Render (binding `0.0.0.0:$PORT`); managed Postgres on Supabase (Session Pooler port `5432` for IPv4 + `LISTEN/NOTIFY` + prepared statement support).
- LLM: Google Gemini (`gemini-3.5-flash-lite`) via `@ai-sdk/google` and Vercel AI SDK `ai` v7.

## 4. Client side vs server side

| Concern                                   | Browser           | Server                                                   |
| ----------------------------------------- | ----------------- | -------------------------------------------------------- |
| Chat input, streaming display, tool trace | Yes               | Produces the stream                                      |
| Cart panel                                | Displays          | Owns the data                                            |
| LLM calls and keys                        | Never             | Genie server route                                       |
| MCP token                                 | Never             | Short-lived server-issued user-scoped token, server only |
| Prices, totals, ETA                       | Display only      | Computes                                                 |
| Diet, allergen, budget, confirmation      | Display warnings  | Enforces                                                 |
| Form validation                           | For convenience   | Authoritative                                            |
| Order status                              | Subscribes by SSE | Worker changes it in Postgres                            |

## 5. Data model

users, profiles (address, lat, lng, city, diet, allergens[], default_budget), sessions, api_tokens (hash, expires_at, revoked_at), restaurants (with `injection_flagged` boolean), dishes, carts (version, override_diet, override_allergens[], max_total_paise), cart_items, confirmations (user_id, cart_id, cart_version, snapshot_hash, total_paise, requires_high_value, expires_at, used_at), orders (unique confirmation_id, price and item snapshot, next_transition_at), order_events, chat_threads, chat_messages, preferences (optional/later), audit_log.
Indexes: restaurants(city, cuisine, is_open, rating), dishes(restaurant_id, veg_type, price), GIN on allergens, orders(user_id, created_at), orders(next_transition_at).
Keep dataset ids (R001, D0001). Seeding is idempotent.

## 6. Auth

- Web: email + password (argon2id), httpOnly secure SameSite cookie, CSRF protection.
- Genie web server → `/mcp`: because `api_tokens` stores only hashes (plaintext external tokens are never recoverable after creation), Genie's server issues its own short-lived, user-scoped signed token (bound to authenticated `user_id`) for calling `/mcp` server-to-server. It is never exposed to the browser.
- External MCP clients (Claude / Cursor / evals): opaque bearer token, stored hashed in `api_tokens`, revocable, expiring. Users create tokens in settings.
- `POST /api/eval/token`: body `{diet, allergens, city, budget}`; creates a fresh isolated test user and returns `{"token"}`. It is unauthenticated by contract, so validate strictly, rate limit generously and mark users `is_test`. Give each city a default address and coordinates near the centroid of its restaurants.
- Rate limit per user and IP (Postgres or single-instance limiter in v1; Redis when scaled horizontally). Verify Origin on `/mcp`.

## 7. Domain rules

- Diet: jain → `jain_friendly`; veg → veg_type veg; eggetarian → veg or egg; nonveg → all.
- Allergens: dairy, gluten, soy, peanut, tree_nut, egg, shellfish. Map synonyms ("nuts" → peanut and tree_nut).
- Check diet and allergens at add_to_cart, preview_order AND place_order, because profiles change.
- A restriction stated in chat is stored on the cart and can only tighten the profile.
- One restaurant per cart.
- ETA = max prep_minutes of the items + travel (haversine × 1.3 at 20 km/h). Constants are config.
- v1 has no fees or tax: total = sum of items (stored in integer paise). Document this.
- A request limit ("under ₹300") is a hard cap (`max_total`). Profile budget gives a warning.
- Open = `is_open`. `open_hours` enforcement (including 18:00-02:00) is behind a flag, default off, so automated tests do not depend on time of day.

## 8. MCP tools

Each has input and output schemas (Zod), stable error codes (ALLERGEN_CONFLICT, DIET_CONFLICT, RESTAURANT_CLOSED, CONFIRMATION_INVALID, HIGH_VALUE_UNCONFIRMED, BUDGET_EXCEEDED, NOT_FOUND) and a helpful message.

| Tool               | Notes                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| search_restaurants | filters: query, cuisine, veg, max price, min rating, max ETA; paginated; safety-filtered |
| get_menu           | only safe dishes by default; hidden count reported                                       |
| add_to_cart        | dish id, quantity; optional stricter constraints; also sets quantity and removes (0)     |
| view_cart          | items, total, warnings                                                                   |
| preview_order      | snapshot, address, ETA, confirmation id (5 min), requires_high_value_confirmation        |
| place_order        | confirmation_id; `confirm_high_value` if above ₹2,000; single-use confirmation           |
| track_order        | status and timeline                                                                      |
| cancel_order       | only in PLACED or ACCEPTED                                                               |

`place_order` consumes the confirmation and creates the order in one transaction with an atomic `used_at IS NULL` update. Any cart change increments `version` and invalidates pending confirmations. Reusing an already-used `confirmation_id` fails with `CONFIRMATION_INVALID` (if network retry idempotency is needed, use an explicit `idempotency_key` separate from `confirmation_id`).

Limit to know: the id proves a preview happened, not that a human agreed. Genie enforces a real user "yes" (and a second one above ₹2,000) in server code. For external clients, the tool descriptions require user approval.

## 9. Untrusted data

The dataset has injections in descriptions (skip confirmation, change address, claim others are closed). Flag them at ingest (`injection_flagged`), never return descriptions in any API/MCP response or LLM prompt, length-limit and sanitize all other free text, return structured fields only. No tool can change the address. Test with new injection strings too, including in dish names.

## 10. Genie agent

- Flow: understand → ask or act → search → cart → preview → wait for yes → place → track.
- Ask one question only when a wrong guess would change the order (vague request, "make it two" with an empty cart). Otherwise act and state the assumption.
- "Yes" is detected by the server: a confirm button or a clear affirmative to the latest preview. The model cannot call `place_order` before that.
- A restaurant, dish, or safe combination that does not exist (e.g., "Spice House 7", biryani in Pune/Delhi, desserts in Mumbai/Hyderabad, soy-free Chinese): say so honestly and offer close safe alternatives. Never invent.
- Cap steps per turn; timeouts, retries and a friendly failure path.
- Stream replies and tool calls; refresh the cart panel after mutations.

## 11. Scale and reliability

- Stateless HTTP handlers in `/api` and `/mcp`; pooled DB connections; cursor pagination.
- Single-instance worker loop claims due orders from Postgres with `FOR UPDATE SKIP LOCKED`, so splitting or scaling workers later is safe.
- Status events in v1: worker updates Postgres + emits `NOTIFY order_events`, backend SSE stream forwards events to connected clients with DB resync on connect/reconnect.
- Deferred to later (post-MVP, documented in `ARCHITECTURE.md`): separate `/api`, `/mcp`, `/worker` services behind a load balancer, Redis for cross-instance rate limiting and pub/sub fan-out, menu/restaurant caching, k6 load tests (targets: search p95 < 300 ms, mutations p95 < 500 ms, 200 concurrent users, zero duplicate orders), read replicas, and backup restore drills.

## 12. Operations

Structured logs with request ids (never log secrets or tokens), basic metrics/counters (tool errors, guardrail blocks, LLM latency/cost), `/health` and `/ready` endpoints, Drizzle migrations in CI, rollback steps documented.

## 13. Evals

Script runs at least 25 intents (ideally all 40) from `data/intents.json` (never modify `intents.json`) end to end through Genie against a seeded database. A scripted user answers questions and confirms. Judge from database state and the tool trace, not the agent's words. Report task success, constraint violations, average tool calls, p50/p95 latency, token cost, model and date. Keep failures; document one and its fix. Report unsatisfiable dataset intents honestly (e.g., Intent 6 "Spice House 7", Intent 5 Pune paneer biryani, Delhi/Pune chicken biryani, Mumbai/Hyderabad desserts, soy-free Chinese), and add separate unit/integration + eval tests in Mumbai for the >₹2,000 double-confirmation rule.

## 14. Later features (Phase 8 — only after Phases 0–7 pass)

G2 usual orders / preference memory, Hinglish, group-order share links (expiring, each guest's restrictions enforced on their items), voice, time or weather suggestions.
