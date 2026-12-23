from __future__ import annotations

import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from twiggy.api.deps import AppRuntime
from twiggy.api.router import register_api_routes
from twiggy.contracts.health import HealthResponse, MetricsResponse, ReadinessResponse
from twiggy.db import check_db_health
from twiggy.domain.errors import DomainError
from twiggy.mcp.http import mount_mcp_server

logger = logging.getLogger("twiggy.server")


class _RequestMetricsMiddleware:
    """Pure ASGI middleware tracking request counts, 5xx, and x-request-id."""

    def __init__(self, app: ASGIApp, counters: dict[str, int]) -> None:
        self.app = app
        self.counters = counters

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        self.counters["requests"] += 1
        raw_headers = dict(scope.get("headers", []))
        req_id = raw_headers.get(b"x-request-id", b"").decode("latin-1") or str(uuid.uuid4())
        req_path = str(scope.get("path", ""))
        scope.setdefault("state", {})["request_id"] = req_id

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                status = int(message.get("status", 200))
                if status >= 500:
                    self.counters["status5xx"] += 1
                skip = {
                    b"x-request-id",
                    b"x-content-type-options",
                    b"x-frame-options",
                    b"referrer-policy",
                }
                headers = [(k, v) for (k, v) in message.get("headers", []) if k.lower() not in skip]
                headers.append((b"x-request-id", req_id.encode("latin-1")))
                headers.append((b"x-content-type-options", b"nosniff"))
                headers.append((b"x-frame-options", b"DENY"))
                headers.append((b"referrer-policy", b"strict-origin-when-cross-origin"))
                if req_path.startswith(("/api/auth/", "/api/tokens", "/api/eval/")):
                    headers = [(k, v) for (k, v) in headers if k.lower() != b"cache-control"]
                    headers.append((b"cache-control", b"no-store"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_wrapper)


def build_app(
    *,
    runtime: AppRuntime | None = None,
    check_db_ready: Callable[[], Awaitable[bool]] | None = None,
    extra_lifespan: Callable[[FastAPI], AbstractAsyncContextManager[None]] | None = None,
) -> FastAPI:
    """Build the unified FastAPI application mounting /health, /ready, /metrics, and /api/*."""
    started_at = time.monotonic()
    counters = {"requests": 0, "status5xx": 0}

    async def _default_db_ready() -> bool:
        return True

    if check_db_ready is not None:
        db_probe = check_db_ready
    elif runtime is not None:

        async def _engine_probe() -> bool:
            assert runtime is not None
            return await check_db_health(runtime.engine)

        db_probe = _engine_probe
    else:
        db_probe = _default_db_ready

    mcp_lifespan_fn: Callable[[FastAPI], AbstractAsyncContextManager[None]] | None = None

    @asynccontextmanager
    async def lifespan(app_inst: FastAPI) -> AsyncIterator[None]:
        if mcp_lifespan_fn is not None:
            async with mcp_lifespan_fn(app_inst):
                if extra_lifespan is not None:
                    async with extra_lifespan(app_inst):
                        yield
                else:
                    yield
        elif extra_lifespan is not None:
            async with extra_lifespan(app_inst):
                yield
        else:
            yield
        if runtime is not None:
            await runtime.engine.dispose()

    app = FastAPI(title="Twiggy Genie Python Server", version="0.2.0", lifespan=lifespan)
    if runtime is not None:
        app.state.runtime = runtime
        app.add_middleware(
            CORSMiddleware,
            allow_origins=[runtime.web_origin],
            allow_credentials=True,
            allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
            allow_headers=["Content-Type", "Authorization", "x-csrf-token", "x-request-id"],
        )

    @app.exception_handler(DomainError)
    async def domain_error_handler(request: Request, exc: DomainError) -> JSONResponse:
        req_id = getattr(request.state, "request_id", None)
        logger.warning(
            "domain_error code=%s status=%s request_id=%s", exc.code, exc.http_status, req_id
        )
        payload: dict[str, object] = {"code": exc.code, "message": exc.message}
        if exc.details is not None:
            payload["details"] = exc.details
        return JSONResponse(status_code=exc.http_status, content={"error": payload})

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "Invalid request payload",
                    "issues": exc.errors(),
                }
            },
        )

    app.add_middleware(_RequestMetricsMiddleware, counters=counters)

    @app.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service="twiggy-server-py",
            timestamp=datetime.now(UTC).isoformat(),
        )

    @app.get("/ready", response_model=ReadinessResponse)
    async def ready() -> Response:
        db_up = await db_probe()
        payload = ReadinessResponse(
            status="ready" if db_up else "not_ready",
            db="up" if db_up else "down",
            timestamp=datetime.now(UTC).isoformat(),
        )
        return JSONResponse(status_code=200 if db_up else 503, content=payload.model_dump())

    @app.get("/metrics", response_model=MetricsResponse)
    async def metrics() -> MetricsResponse:
        return MetricsResponse(
            service="twiggy-server-py",
            uptimeSeconds=int(time.monotonic() - started_at),
            requests=counters["requests"],
            status5xx=counters["status5xx"],
            timestamp=datetime.now(UTC).isoformat(),
        )

    if runtime is not None:
        register_api_routes(app)
        mcp_lifespan_fn = mount_mcp_server(app, runtime)

    return app
