from __future__ import annotations

import contextvars
import json
import uuid
from typing import Protocol
from urllib.parse import urlparse

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from twiggy.api.deps import AppRuntime
from twiggy.domain.auth import authenticate_bearer_token

_MCP_USER_CTX: contextvars.ContextVar[uuid.UUID | None] = contextvars.ContextVar(
    "twiggy_mcp_user_id", default=None
)


def get_current_mcp_user_id() -> uuid.UUID:
    """Return authenticated user_id bound to the current MCP tool execution."""
    uid = _MCP_USER_CTX.get()
    if uid is None:
        raise RuntimeError("MCP request missing authenticated user_id context")
    return uid


def _origin_key(raw: str) -> tuple[str, str, int] | None:
    try:
        parsed = urlparse(raw)
    except ValueError:
        return None
    if not parsed.scheme or not parsed.hostname:
        return None
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        return None
    port = parsed.port or (443 if scheme == "https" else 80)
    return (scheme, parsed.hostname.lower(), port)


def is_allowed_origin(origin_header: str | None, web_origin: str, *, is_prod: bool = False) -> bool:
    """Verify Origin against web_origin (localhost allowed only outside production)."""
    if not origin_header:
        return True
    parsed = _origin_key(origin_header)
    if parsed is None:
        return False
    _, hostname, _ = parsed
    if not is_prod and hostname in {"localhost", "127.0.0.1"}:
        return True
    for candidate in web_origin.split(","):
        allowed = _origin_key(candidate.strip())
        if allowed is not None and parsed == allowed:
            return True
    return False


async def _send_json_error(
    send: Send, *, status: int, code: str, message: str, request_id: str | None
) -> None:
    body = json.dumps({"error": {"code": code, "message": message}}).encode("utf-8")
    headers: list[tuple[bytes, bytes]] = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode("ascii")),
    ]
    if request_id:
        headers.append((b"x-request-id", request_id.encode("latin-1")))
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class _HeaderReader(Protocol):
    pass


class McpAuthMiddleware:
    """Pure ASGI middleware enforcing Origin, Bearer auth, user context, and x-request-id."""

    def __init__(self, app: ASGIApp, runtime: AppRuntime) -> None:
        self.app = app
        self.runtime = runtime

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        raw_headers = dict(scope.get("headers", []))
        origin = raw_headers.get(b"origin", b"").decode("latin-1") or None
        req_id = raw_headers.get(b"x-request-id", b"").decode("latin-1") or str(uuid.uuid4())
        method = str(scope.get("method", "GET")).upper()

        if not is_allowed_origin(origin, self.runtime.web_origin, is_prod=self.runtime.is_prod):
            await _send_json_error(
                send,
                status=403,
                code="FORBIDDEN",
                message="Disallowed Origin for /mcp",
                request_id=req_id,
            )
            return

        if method == "OPTIONS":
            preflight_headers: list[tuple[bytes, bytes]] = [
                (b"access-control-allow-methods", b"GET, POST, DELETE, OPTIONS"),
                (
                    b"access-control-allow-headers",
                    (
                        b"Content-Type, Authorization, Accept, "
                        b"mcp-session-id, mcp-protocol-version, x-request-id"
                    ),
                ),
                (b"vary", b"Origin"),
                (b"x-request-id", req_id.encode("latin-1")),
            ]
            if origin:
                preflight_headers.append((b"access-control-allow-origin", origin.encode("latin-1")))
            await send({"type": "http.response.start", "status": 204, "headers": preflight_headers})
            await send({"type": "http.response.body", "body": b""})
            return

        auth_val = raw_headers.get(b"authorization", b"").decode("latin-1")
        token = ""
        if auth_val.lower().startswith("bearer "):
            token = auth_val[7:].strip()
        if not token:
            await _send_json_error(
                send,
                status=401,
                code="UNAUTHORIZED",
                message="Bearer token required on /mcp",
                request_id=req_id,
            )
            return

        async with self.runtime.session_factory() as db_sess:
            ctx = await authenticate_bearer_token(
                db_sess,
                raw_token=token,
                internal_secret=self.runtime.internal_mcp_secret,
            )
        if ctx is None:
            await _send_json_error(
                send,
                status=401,
                code="UNAUTHORIZED",
                message="Invalid or expired /mcp bearer token",
                request_id=req_id,
            )
            return
        if ctx.auth_type != "internal_mcp" and not self.runtime.mcp_rate_limiter.check(
            str(ctx.user_id)
        ):
            await _send_json_error(
                send,
                status=429,
                code="RATE_LIMITED",
                message="MCP rate limit exceeded",
                request_id=req_id,
            )
            return

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.append((b"x-request-id", req_id.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        token_ctx = _MCP_USER_CTX.set(ctx.user_id)
        try:
            await self.app(scope, receive, send_with_request_id)
        finally:
            _MCP_USER_CTX.reset(token_ctx)
