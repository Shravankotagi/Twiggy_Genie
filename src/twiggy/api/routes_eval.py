from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_client_ip, get_db_session, get_runtime
from twiggy.contracts.auth_profile import EvalTokenRequest, EvalTokenResponse
from twiggy.domain.auth import create_eval_token
from twiggy.domain.errors import DomainError

router = APIRouter(prefix="/api/eval", tags=["eval"])


@router.post("/token", response_model=EvalTokenResponse)
async def post_eval_token(
    payload: EvalTokenRequest,
    request: Request,
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> EvalTokenResponse:
    ip = get_client_ip(request, trust_proxy=runtime.is_prod)
    if not runtime.eval_rate_limiter.check(f"eval:{ip}"):
        raise DomainError("RATE_LIMITED", "Eval token rate limit exceeded", 429)
    tok = await create_eval_token(session, payload)
    return EvalTokenResponse(token=tok)
