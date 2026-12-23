# ADR 004: Migration of Backend, MCP, Worker, Agent & Evals to 100% Python (with Standalone Next.js UI)

- **Date:** 2026-12-23
- **Status:** Accepted (Active)

## Context

Phases 0–7 of v1 were built and verified in TypeScript (`main` commit `73367e2`, archived on branch `v1-typescript`). The user requested rebuilding the entire backend, MCP server, agent, worker, and evals in **100% Python** (`FastAPI`, `SQLAlchemy`, `Pydantic v2`, official `mcp` Python SDK, `LangGraph` + `google-genai`, `pytest`, `ruff`, `mypy`) while retaining `apps/web` (`Next.js`) strictly as a standalone browser UI proxy.

## Decision

1. **Preserve the verified TypeScript snapshot:** Archived at branch `v1-typescript` (`73367e2`).
2. **100% Python Backend & Agent Architecture (`src/twiggy/`):**
   - **Validation & Contracts:** `pydantic` + `pydantic-settings`, checked with `mypy --strict` and `ruff`.
   - **Database & Migrations:** `sqlalchemy[asyncio]`, `asyncpg`, `psycopg[binary]` (for `LISTEN/NOTIFY` SSE and Alembic), and `alembic` targeting Supabase Postgres (`:5432`) and local Docker Postgres 16.
   - **Domain Layer (`src/twiggy/domain`):** Pure Python business & safety invariants matching all 6 `AGENTS.md` safety rules (zero FastAPI/MCP/LLM imports).
   - **Commerce API, Order Worker & Remote `/mcp`:** `fastapi` + `uvicorn[standard]`, mounting official `mcp` Python SDK `FastMCP(..., stateless_http=True, json_response=True)` at `/mcp` via `mcp.streamable_http_app()` inside FastAPI lifespan (`mcp.session_manager.run()`), plus ASGI Bearer + Origin + `x-request-id` auth middleware.
   - **Genie Agent (`src/twiggy/agent`):** `langgraph` + official `google-genai` (`gemini-3.5-flash-lite`) calling `/mcp` over `mcp.client.streamable_http`, gated in Python server code (`confirmation_gate.py`) and emitting Vercel AI SDK `UIMessageChunk` SSE at `POST /api/chat`.
   - **Browser UI (`apps/web`):** Standalone Next.js App Router frontend proxying `/api/bff/*` and streaming `/api/chat` cleanly to Python FastAPI with zero backend business or AI logic in Node.js.

## Consequences

- Every line of Commerce API, domain guardrail, MCP tool, LangGraph/Gemini agent, worker, test, and eval code is 100% Python (`pyproject.toml`, `ruff`, `mypy --strict`, `pytest`).
- Deployment splits cleanly across **Render** (Python Docker container for API + `/mcp` + `LangGraph` Genie + worker) + **Vercel** (`apps/web` standalone Next.js UI) + **Supabase Postgres (`:5432`)**.

