from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import get_db_session, require_auth
from twiggy.contracts.weather import WeatherSuggestionsResponse
from twiggy.domain.auth import AuthContext
from twiggy.domain.profile_service import get_profile
from twiggy.domain.weather_service import get_weather_suggestions

router = APIRouter(prefix="/api/weather", tags=["weather"])


@router.get("/suggestions", response_model=WeatherSuggestionsResponse)
async def fetch_weather_suggestions(
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> WeatherSuggestionsResponse:
    """Return current city weather, Asia/Kolkata time slot, and 5 weather mood suggestions."""
    profile = await get_profile(session, auth.user_id)
    return await get_weather_suggestions(profile.city)
