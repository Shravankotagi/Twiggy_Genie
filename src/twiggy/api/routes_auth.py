from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import (
    SESSION_COOKIE_NAME,
    AppRuntime,
    get_client_ip,
    get_db_session,
    get_runtime,
    require_auth,
)
from twiggy.contracts.auth_profile import LoginRequest, SignupRequest
from twiggy.domain.auth import AuthContext, login_user, logout_session, signup_user
from twiggy.domain.errors import DomainError

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_session_cookie(response: Response, token: str, is_prod: bool) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=is_prod,
        samesite="lax",
        path="/",
        max_age=7 * 24 * 60 * 60,
    )


@router.post("/signup", status_code=201)
async def post_signup(
    payload: SignupRequest,
    request: Request,
    response: Response,
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    ip = get_client_ip(request, trust_proxy=runtime.is_prod)
    if not runtime.auth_rate_limiter.check(f"signup:{ip}"):
        raise DomainError("RATE_LIMITED", "Too many signup attempts", 429)
    user, raw_session, csrf_token = await signup_user(session, payload)
    _set_session_cookie(response, raw_session, runtime.is_prod)
    return {"user": user.model_dump(), "csrfToken": csrf_token}


@router.post("/login")
async def post_login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    ip = get_client_ip(request, trust_proxy=runtime.is_prod)
    if not runtime.auth_rate_limiter.check(f"login:{ip}"):
        raise DomainError("RATE_LIMITED", "Too many login attempts", 429)
    user, raw_session, csrf_token = await login_user(session, payload)
    _set_session_cookie(response, raw_session, runtime.is_prod)
    return {"user": user.model_dump(), "csrfToken": csrf_token}


@router.post("/logout")
async def post_logout(
    request: Request,
    response: Response,
    _auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, bool]:
    raw_cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if raw_cookie:
        await logout_session(session, raw_cookie)
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        httponly=True,
        secure=runtime.is_prod,
        samesite="lax",
    )
    return {"ok": True}


@router.get("/me")
async def get_me(auth: AuthContext = Depends(require_auth)) -> dict[str, object]:
    return {
        "userId": str(auth.user_id),
        "authType": auth.auth_type,
        "csrfToken": auth.csrf_secret,
    }
