from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager

from fastapi import FastAPI
from mcp.server.transport_security import TransportSecuritySettings
from starlette.routing import Route

from twiggy.api.deps import AppRuntime
from twiggy.mcp.auth import McpAuthMiddleware
from twiggy.mcp.server import build_twiggy_mcp_server


def mount_mcp_server(
    app: FastAPI, runtime: AppRuntime
) -> Callable[[FastAPI], AbstractAsyncContextManager[None]]:
    """Mount stateless Streamable HTTP /mcp onto FastAPI and return its session manager lifespan."""
    mcp_server = build_twiggy_mcp_server(runtime)
    mcp_starlette = mcp_server.streamable_http_app(
        streamable_http_path="/mcp",
        json_response=True,
        stateless_http=True,
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )

    inner_route = mcp_starlette.routes[0]
    raw_asgi_app = getattr(inner_route, "app", mcp_starlette)
    protected_mcp = McpAuthMiddleware(raw_asgi_app, runtime)

    app.router.routes.append(
        Route("/mcp", endpoint=protected_mcp, methods=["GET", "POST", "DELETE", "OPTIONS"])
    )

    @app.get("/mcp/health")
    async def mcp_health() -> dict[str, object]:
        return {"ok": True, "module": "mcp"}

    @asynccontextmanager
    async def mcp_lifespan(_app: FastAPI) -> AsyncIterator[None]:
        async with mcp_server.session_manager.run():
            yield

    return mcp_lifespan
