# ADR 002: Stateless MCP v2 Streamable HTTP (`createMcpHandler`)

**Date:** 2026-12-23
**Status:** Accepted

## Context

`/mcp` must serve remote Streamable HTTP MCP clients (Genie's `@ai-sdk/mcp` client, MCP Inspector, Claude Desktop, and Cursor) without retaining in-memory session state across requests. The MCP TypeScript SDK v2 (`@modelcontextprotocol/server@2.6.0` + `@modelcontextprotocol/node@2.1.3`) targets the `2026-07-28` specification while some external clients still use `2025-11-25` initialize/stateless requests.

## Decision

1. Use `createMcpHandler(factory, { legacy: 'stateless' })` wrapped with `toNodeHandler` inside Fastify (`POST /mcp` / `GET /mcp` / `DELETE /mcp`).
2. Authenticate every `/mcp` request before dispatching to `nodeHandler` via Origin header verification (when `Origin` is present) and Bearer token lookup (`verifyInternalMcpToken` or hashed `api_tokens`).
3. Pass the verified `userId` via `req.auth` so `factory` constructs a fresh per-request `McpServer` bound strictly to that user.
4. Keep every tool a thin Zod-validated wrapper delegating directly to `packages/domain`.

## Consequences

- Zero in-memory session state on `/mcp`, safe across restarts and ready to scale horizontally later.
- Both `2026-07-28` (`server/discover`) and `2025-era` (`initialize` + `tools/list` + `tools/call`) clients interoperate against one tool registry.
