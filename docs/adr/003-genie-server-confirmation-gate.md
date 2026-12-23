# ADR 003: Server-Side Confirmation Gate and Web BFF Proxy

**Date:** 2026-12-23
**Status:** Accepted

## Context

Prompt injections in restaurant/dish data or eager LLM tool calls must never place an order without genuine human approval, and orders above ₹2,000 require a second explicit confirmation. Additionally, `apps/web` (Vercel) and `apps/server` (Render) live on separate origins, while `apps/web` must never touch Postgres directly.

## Decision

1. **Server-side confirmation gate (`apps/web/src/lib/confirmation-gate.ts` + `chat_threads`):** `POST /api/chat` loads the thread's pending confirmation state from `apps/api`. Unless the user explicitly confirms (UI confirm button or unambiguous affirmative text), `place_order` is excluded from the active MCP toolset passed to `streamText`. For orders > ₹2,000, the first confirmation advances `highValueConfirmed` and still withholds `place_order` until a second explicit confirmation arrives. When unlocked, `confirmationId` and `confirmHighValue` are pinned from server state.
2. **Short-lived internal MCP tokens:** `apps/web` mints short-lived HMAC-SHA256 tokens bound to the authenticated `userId` (`MCP_INTERNAL_TOKEN_SECRET`) server-side to call `/mcp`. Plaintext tokens and LLM API keys never reach the browser.
3. **Web BFF (`/api/bff/[...path]`):** Proxies auth, profile, token, cart, order, chat-thread, and SSE streams to `BACKEND_ORIGIN` while keeping the `httpOnly` `tg_session` cookie on the web origin.

## Consequences

- Impossible for the LLM to call `preview_order` and `place_order` in the same turn or bypass the ₹2,000 double confirmation.
- `apps/web` maintains zero direct database dependencies.
