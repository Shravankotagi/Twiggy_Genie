from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Final, Literal

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from twiggy.domain.auth import (
    AuthContext,
    authenticate_bearer_token,
    authenticate_session,
    verify_csrf_token,
)
from twiggy.domain.errors import DomainError
from twiggy.domain.rate_limit import SlidingWindowRateLimiter
from twiggy.domain.runtime import DomainRuntimeConfig

SESSION_COOKIE_NAME: Final[str] = "tg_session"


@dataclass(slots=True)
class AppRuntime:
    database_url: str
    engine: AsyncEngine
    session_factory: async_sessionmaker[AsyncSession]
    internal_mcp_secret: str
    web_origin: str
    is_prod: bool = False
    enable_response_cache: bool = False
    llm_provider: Literal["auto", "groq", "gemini"] = "auto"
    google_api_key: str | None = None
    gemini_model: str = "gemini-3.5-flash-lite"
    groq_api_key: str | None = None
    groq_model: str = "openai/gpt-oss-120b"
    domain_config: DomainRuntimeConfig = field(default_factory=DomainRuntimeConfig)
    eval_rate_limiter: SlidingWindowRateLimiter = field(
        default_factory=lambda: SlidingWindowRateLimiter(max_requests=60, window_seconds=60.0)
    )
    auth_rate_limiter: SlidingWindowRateLimiter = field(
        default_factory=lambda: SlidingWindowRateLimiter(max_requests=30, window_seconds=60.0)
    )
    chat_rate_limiter: SlidingWindowRateLimiter = field(
        default_factory=lambda: SlidingWindowRateLimiter(max_requests=20, window_seconds=60.0)
    )
    mcp_rate_limiter: SlidingWindowRateLimiter = field(
        default_factory=lambda: SlidingWindowRateLimiter(max_requests=120, window_seconds=60.0)
    )
    token_rate_limiter: SlidingWindowRateLimiter = field(
        default_factory=lambda: SlidingWindowRateLimiter(max_requests=20, window_seconds=60.0)
    )
    group_rate_limiter: SlidingWindowRateLimiter = field(
        default_factory=lambda: SlidingWindowRateLimiter(max_requests=90, window_seconds=60.0)
    )

    def resolve_llm(self) -> tuple[Literal["groq", "gemini"], str, str]:
        """Resolve active LLM provider, API key, and model name from runtime configuration."""
        if self.llm_provider == "groq" or (self.llm_provider == "auto" and self.groq_api_key):
            if not self.groq_api_key:
                raise DomainError("CONFLICT", "GROQ_API_KEY not configured", 503)
            return ("groq", self.groq_api_key, self.groq_model)
        if self.google_api_key:
            return ("gemini", self.google_api_key, self.gemini_model)
        raise DomainError(
            "CONFLICT",
            "No LLM API key configured (set GROQ_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY)",
            503,
        )


def get_client_ip(request: Request, *, trust_proxy: bool) -> str:
    """Extract client IP, reading rightmost X-Forwarded-For hop only behind trusted prod proxy."""
    if trust_proxy:
        xff = request.headers.get("x-forwarded-for")
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                return parts[-1]
    return request.client.host if request.client else "unknown"


def get_runtime(request: Request) -> AppRuntime:
    runtime: AppRuntime | None = getattr(request.app.state, "runtime", None)
    if runtime is None:
        raise DomainError("CONFLICT", "Database runtime not configured", 503)
    return runtime


async def get_db_session(runtime: AppRuntime = Depends(get_runtime)) -> AsyncIterator[AsyncSession]:
    async with runtime.session_factory() as session:
        yield session


def extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization")
    if not auth_header:
        return None
    parts = auth_header.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    tok = parts[1].strip()
    return tok or None


async def require_auth(
    request: Request,
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> AuthContext:
    """Authenticate either Bearer token or session cookie (with CSRF check on mutations)."""
    bearer = extract_bearer_token(request)
    if bearer is not None:
        ctx = await authenticate_bearer_token(
            session, raw_token=bearer, internal_secret=runtime.internal_mcp_secret
        )
        if ctx is None:
            raise DomainError("UNAUTHORIZED", "Invalid or expired bearer token", 401)
        if ctx.auth_type == "internal_mcp":
            raise DomainError(
                "FORBIDDEN", "Internal MCP tokens are restricted to the /mcp endpoint", 403
            )
        return ctx

    raw_cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if not raw_cookie:
        raise DomainError("UNAUTHORIZED", "Authentication required", 401)
    sess = await authenticate_session(session, raw_cookie)
    if sess is None:
        raise DomainError("UNAUTHORIZED", "Session expired or invalid", 401)

    if request.method.upper() not in {"GET", "HEAD", "OPTIONS"}:
        csrf_hdr = request.headers.get("x-csrf-token")
        if not verify_csrf_token(sess.csrf_secret, csrf_hdr):
            raise DomainError("FORBIDDEN", "Invalid or missing CSRF token", 403)

    return AuthContext(user_id=sess.user_id, auth_type="session", csrf_secret=sess.csrf_secret)
