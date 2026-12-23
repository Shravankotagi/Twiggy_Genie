from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.contracts.auth_profile import CreateTokenRequest, CreateTokenResponse
from twiggy.domain.auth import AuthContext, create_api_token, list_api_tokens, revoke_api_token
from twiggy.domain.errors import DomainError

router = APIRouter(prefix="/api/tokens", tags=["tokens"])


@router.get("")
async def get_tokens(
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    tokens = await list_api_tokens(session, user_id=auth.user_id)
    return {"tokens": [t.model_dump() for t in tokens]}


@router.post("", response_model=CreateTokenResponse, status_code=201)
async def post_token(
    payload: CreateTokenRequest,
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> CreateTokenResponse:
    if not runtime.token_rate_limiter.check(str(auth.user_id)):
        raise DomainError("RATE_LIMITED", "Too many API token requests", 429)
    return await create_api_token(
        session,
        user_id=auth.user_id,
        name=payload.name,
        expires_in_days=payload.expiresInDays,
    )


@router.delete("/{token_id}")
async def delete_token(
    token_id: str,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, bool]:
    await revoke_api_token(session, user_id=auth.user_id, token_id=token_id)
    return {"revoked": True}
