from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import get_db_session, require_auth
from twiggy.contracts.auth_profile import ProfileResponse, UpdateProfileRequest
from twiggy.domain.auth import AuthContext
from twiggy.domain.profile_service import get_profile, update_profile

router = APIRouter(prefix="/api/profile", tags=["profile"])


@router.get("", response_model=ProfileResponse)
async def get_my_profile(
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> ProfileResponse:
    return await get_profile(session, auth.user_id)


@router.patch("", response_model=ProfileResponse)
async def patch_my_profile(
    payload: UpdateProfileRequest,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> ProfileResponse:
    return await update_profile(session, auth.user_id, payload)
