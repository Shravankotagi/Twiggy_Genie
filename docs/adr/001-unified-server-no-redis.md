# ADR 001: Unified Backend Process and Supabase Postgres Without Redis (v1)

**Date:** 2026-12-23
**Status:** Accepted

## Context

The initial system design separated `apps/api`, `apps/mcp`, and `apps/worker` into independent deployments backed by Redis for pub/sub fan-out and rate limiting. With a 3-day solo build deadline, deploying and wiring four separate backend services plus Redis adds operational overhead without changing the scored functionality.

## Decision

1. Keep modular package boundaries (`packages/domain`, `packages/db`, `packages/contracts`, `packages/config`, and `apps/{api,mcp,worker}`) so every business rule stays isolated in `packages/domain`.
2. Compose `apps/api`, `apps/mcp`, and `apps/worker` into a single Render container (`apps/server`) listening on `0.0.0.0:$PORT`, serving `/api/*`, `/mcp`, and running the order simulator loop.
3. Use **Supabase Postgres** via the **Session Pooler (`port 5432`)** rather than the Transaction Pooler (`port 6543`) so IPv4 Render containers support both Drizzle prepared statements and Postgres `LISTEN/NOTIFY` for SSE order updates, plus `FOR UPDATE SKIP LOCKED` for safe worker claims.
4. Defer Redis, horizontal multi-instance fan-out, k6 load testing, and backup restore drills to post-MVP.

## Consequences

- Single origin (`apps/server`) naturally serves both `/api/*` and `/mcp` with one Render deployment and zero Redis dependency.
- If scaled beyond one backend instance later, `apps/api`, `apps/mcp`, and `apps/worker` can be deployed from their existing workspace packages with Redis added for cross-instance pub/sub and rate limiting, without modifying `packages/domain`.
