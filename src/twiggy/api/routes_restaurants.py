from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import (
    GetMenuInput,
    GetMenuResponse,
    SearchRestaurantsInput,
    SearchRestaurantsResponse,
)
from twiggy.domain.auth import AuthContext
from twiggy.domain.catalog_service import get_menu, search_restaurants

router = APIRouter(prefix="/api/restaurants", tags=["restaurants"])


@router.get("", response_model=SearchRestaurantsResponse)
async def list_restaurants(
    query: str | None = Query(default=None, max_length=120),
    cuisine: str | None = Query(default=None, max_length=80),
    city: str | None = Query(default=None, max_length=80),
    veg: bool | None = Query(default=None),
    diet: DietType | None = Query(default=None),
    maxPriceRupees: float | None = Query(default=None, gt=0, le=100_000),
    minRating: float | None = Query(default=None, ge=0, le=5),
    maxEtaMinutes: int | None = Query(default=None, gt=0, le=240),
    includeClosed: bool = Query(default=False),
    cursor: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=50),
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> SearchRestaurantsResponse:
    params = SearchRestaurantsInput(
        query=query,
        cuisine=cuisine,
        city=city,
        veg=veg,
        diet=diet,
        maxPriceRupees=maxPriceRupees,
        minRating=minRating,
        maxEtaMinutes=maxEtaMinutes,
        includeClosed=includeClosed,
        cursor=cursor,
        limit=limit,
    )
    return await search_restaurants(
        session, user_id=auth.user_id, params=params, config=runtime.domain_config
    )


@router.get("/{restaurant_id}/menu", response_model=GetMenuResponse)
async def fetch_restaurant_menu(
    restaurant_id: str,
    query: str | None = Query(default=None, max_length=120),
    maxPriceRupees: float | None = Query(default=None, gt=0, le=100_000),
    maxSpiceLevel: int | None = Query(default=None, ge=0, le=5),
    minSpiceLevel: int | None = Query(default=None, ge=0, le=5),
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> GetMenuResponse:
    params = GetMenuInput(
        restaurantId=restaurant_id,
        query=query,
        maxPriceRupees=maxPriceRupees,
        maxSpiceLevel=maxSpiceLevel,
        minSpiceLevel=minSpiceLevel,
    )
    return await get_menu(
        session, user_id=auth.user_id, params=params, config=runtime.domain_config
    )
