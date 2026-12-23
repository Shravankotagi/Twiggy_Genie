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


def is_allowed_origin(origin_header: str | None, web_origin: str) -> bool:
    """Verify Origin against web_origin and localhost (omitted allowed for non-browser)."""
    if not origin_header:
        return True
    try:
        parsed = urlparse(origin_header)
        web_parsed = urlparse(web_origin)
    except ValueError:
        return False
    if not parsed.hostname:
        return False
    hostname = parsed.hostname.lower()
    if hostname in {"localhost", "127.0.0.1"}:
        return True
    return bool(web_parsed.hostname and hostname == web_parsed.hostname.lower())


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

        if method == "OPTIONS":
            await send(
                {
                    "type": "http.response.start",
                    "status": 204,
                    "headers": [
                        (b"access-control-allow-origin", (origin or "*").encode("latin-1")),
                        (b"access-control-allow-methods", b"GET, POST, DELETE, OPTIONS"),
                        (
                            b"access-control-allow-headers",
                            (
                                b"Content-Type, Authorization, Accept, "
                                b"mcp-session-id, mcp-protocol-version, x-request-id"
                            ),
                        ),
                        (b"x-request-id", req_id.encode("latin-1")),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": b""})
            return

        if not is_allowed_origin(origin, self.runtime.web_origin):
            await _send_json_error(
                send,
                status=403,
                code="FORBIDDEN",
                message="Disallowed Origin for /mcp",
                request_id=req_id,
            )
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
