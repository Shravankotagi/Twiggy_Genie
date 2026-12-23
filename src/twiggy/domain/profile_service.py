from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.config import CITY_DEFAULTS, CityName
from twiggy.contracts.auth_profile import DietType, ProfileResponse, UpdateProfileRequest
from twiggy.db.models import Profile
from twiggy.domain.allergens import CanonicalAllergen, normalize_allergens
from twiggy.domain.errors import DomainError


def _to_profile_response(row: Profile) -> ProfileResponse:
    return ProfileResponse(
        userId=str(row.user_id),
        city=cast(CityName, row.city),
        address=row.address,
        lat=row.lat,
        lng=row.lng,
        diet=cast(DietType, row.diet),
        allergens=[cast(CanonicalAllergen, a) for a in row.allergens],
        defaultBudgetPaise=row.default_budget_paise,
        updatedAt=row.updated_at.isoformat(),
    )


async def get_profile(session: AsyncSession, user_id: uuid.UUID) -> ProfileResponse:
    """Return profile for the authenticated user."""
    row = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if row is None:
        raise DomainError("NOT_FOUND", "Profile not found", 404)
    return _to_profile_response(row)


async def update_profile(
    session: AsyncSession, user_id: uuid.UUID, payload: UpdateProfileRequest
) -> ProfileResponse:
    """Update profile fields scoped strictly to authenticated user_id."""
    row = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if row is None:
        raise DomainError("NOT_FOUND", "Profile not found", 404)

    if payload.city is not None:
        row.city = payload.city
        city_defaults = CITY_DEFAULTS[payload.city]
        if payload.address is None and (payload.lat is None or payload.lng is None):
            row.address = city_defaults.address
            row.lat = city_defaults.lat
            row.lng = city_defaults.lng
    if payload.address is not None:
        row.address = payload.address.strip()
    if payload.lat is not None:
        row.lat = payload.lat
    if payload.lng is not None:
        row.lng = payload.lng
    if payload.diet is not None:
        row.diet = payload.diet
    if payload.allergens is not None:
        row.allergens = list(normalize_allergens(payload.allergens))
    if "defaultBudgetRupees" in payload.model_fields_set:
        row.default_budget_paise = (
            payload.defaultBudgetRupees * 100 if payload.defaultBudgetRupees is not None else None
        )
    row.updated_at = datetime.now(UTC)

    await session.commit()
    await session.refresh(row)
    return _to_profile_response(row)
