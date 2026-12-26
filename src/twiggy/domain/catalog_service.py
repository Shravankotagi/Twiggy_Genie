from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.config import CityName, resolve_city_defaults
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import (
    DishSummary,
    GetMenuInput,
    GetMenuResponse,
    RestaurantSummary,
    SearchRestaurantsInput,
    SearchRestaurantsResponse,
    VegType,
)
from twiggy.db.models import Dish, Profile, Restaurant
from twiggy.domain.allergens import CanonicalAllergen
from twiggy.domain.diet import find_allergen_conflicts, is_dish_allowed_for_diet, tighten_diet
from twiggy.domain.errors import DomainError
from twiggy.domain.eta import calculate_eta_minutes
from twiggy.domain.hours import is_restaurant_open_now
from twiggy.domain.runtime import DomainRuntimeConfig
from twiggy.domain.sanitize import sanitize_catalog_text

# Explicit SQL column list omits `Restaurant.description` so untrusted text never leaves DB queries.
_RESTAURANT_PUBLIC_COLS = (
    Restaurant.id,
    Restaurant.name,
    Restaurant.city,
    Restaurant.cuisine,
    Restaurant.lat,
    Restaurant.lng,
    Restaurant.rating,
    Restaurant.open_hours,
    Restaurant.is_open,
    Restaurant.price_band,
)


def _to_dish_summary(row: Dish) -> DishSummary:
    return DishSummary(
        id=row.id,
        restaurantId=row.restaurant_id,
        name=sanitize_catalog_text(row.name, 120),
        vegType=cast(VegType, row.veg_type),
        jainFriendly=row.jain_friendly,
        spiceLevel=row.spice_level,
        allergens=[cast(CanonicalAllergen, a) for a in row.allergens],
        pricePaise=row.price_paise,
        prepMinutes=row.prep_minutes,
        rating=row.rating,
    )


async def search_restaurants(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    params: SearchRestaurantsInput,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> SearchRestaurantsResponse:
    """Search restaurants in target city filtered for open status, ETA, diet, and allergens."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)

    target_city = cast(CityName, profile.city)
    if params.city is not None:
        resolved = resolve_city_defaults(params.city)
        if resolved is None:
            raise DomainError("VALIDATION_ERROR", f"Unsupported city: {params.city}", 400)
        target_city = resolved.city

    requested_diet: DietType | None = (
        params.diet if params.diet is not None else ("veg" if params.veg else None)
    )
    effective_diet = tighten_diet(cast(DietType, profile.diet), requested_diet)
    effective_allergens = [cast(CanonicalAllergen, a) for a in profile.allergens]
    now_utc = config.fixed_now_utc or datetime.now(UTC)

    rest_rows = (
        await session.execute(
            select(*_RESTAURANT_PUBLIC_COLS).where(Restaurant.city == target_city)
        )
    ).all()

    cuisine_filter = params.cuisine.strip().lower() if params.cuisine else None
    query_filter = params.query.strip().lower() if params.query else None
    max_price_paise = (
        int(round(params.maxPriceRupees * 100)) if params.maxPriceRupees is not None else None
    )

    candidates = []
    for r in rest_rows:
        open_now = is_restaurant_open_now(
            is_open=r.is_open,
            open_hours=r.open_hours,
            enforce_open_hours=config.enforce_open_hours,
            now_utc=now_utc,
        )
        if not params.includeClosed and not open_now:
            continue
        if cuisine_filter and cuisine_filter not in r.cuisine.lower():
            continue
        if params.minRating is not None and r.rating < params.minRating:
            continue
        candidates.append((r, open_now))

    if not candidates:
        return SearchRestaurantsResponse(restaurants=[], total=0, nextCursor=None)

    candidate_ids = [r.id for r, _ in candidates]
    all_dishes = (
        await session.scalars(select(Dish).where(Dish.restaurant_id.in_(candidate_ids)))
    ).all()
    dishes_by_rest: dict[str, list[Dish]] = {}
    for dish in all_dishes:
        dishes_by_rest.setdefault(dish.restaurant_id, []).append(dish)

    results: list[RestaurantSummary] = []
    for r, open_now in candidates:
        rest_dishes = dishes_by_rest.get(r.id, [])
        safe_dishes = [
            d
            for d in rest_dishes
            if is_dish_allowed_for_diet(
                veg_type=cast(VegType, d.veg_type),
                jain_friendly=d.jain_friendly,
                diet=effective_diet,
            )
            and not find_allergen_conflicts(d.allergens, effective_allergens)
        ]
        if not safe_dishes:
            continue

        rest_matches_query = (
            not query_filter or query_filter in r.name.lower() or query_filter in r.cuisine.lower()
        )
        matching_safe = [
            d
            for d in safe_dishes
            if (max_price_paise is None or d.price_paise <= max_price_paise)
            and (not query_filter or rest_matches_query or query_filter in d.name.lower())
        ]
        if not matching_safe:
            continue

        max_prep = max(d.prep_minutes for d in matching_safe)
        eta_minutes = calculate_eta_minutes(
            prep_minutes=max_prep,
            user_lat=profile.lat,
            user_lng=profile.lng,
            restaurant_lat=r.lat,
            restaurant_lng=r.lng,
            road_factor=config.eta_road_factor,
            speed_kmh=config.eta_speed_kmh,
        )
        if params.maxEtaMinutes is not None and eta_minutes > params.maxEtaMinutes:
            continue

        top_dishes = sorted(matching_safe, key=lambda d: (-d.rating, d.price_paise))[:5]
        results.append(
            RestaurantSummary(
                id=r.id,
                name=sanitize_catalog_text(r.name, 120),
                city=cast(CityName, r.city),
                cuisine=sanitize_catalog_text(r.cuisine, 60),
                lat=r.lat,
                lng=r.lng,
                rating=r.rating,
                openHours=sanitize_catalog_text(r.open_hours, 40),
                isOpen=r.is_open,
                currentlyOpen=open_now,
                priceBand=r.price_band,
                etaMinutes=eta_minutes,
                matchingDishes=[_to_dish_summary(d) for d in top_dishes],
            )
        )

    results.sort(key=lambda item: (item.etaMinutes, -item.rating, item.id))
    total = len(results)
    page = results[params.cursor : params.cursor + params.limit]
    next_cursor = params.cursor + params.limit if params.cursor + params.limit < total else None
    return SearchRestaurantsResponse(restaurants=page, total=total, nextCursor=next_cursor)


async def get_menu(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    params: GetMenuInput,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> GetMenuResponse:
    """Fetch restaurant menu filtered for user's diet and allergens, omitting description."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)

    rest_row = (
        await session.execute(
            select(*_RESTAURANT_PUBLIC_COLS).where(Restaurant.id == params.restaurantId).limit(1)
        )
    ).first()
    if rest_row is None:
        raise DomainError("NOT_FOUND", f"Restaurant {params.restaurantId} not found", 404)

    now_utc = config.fixed_now_utc or datetime.now(UTC)
    open_now = is_restaurant_open_now(
        is_open=rest_row.is_open,
        open_hours=rest_row.open_hours,
        enforce_open_hours=config.enforce_open_hours,
        now_utc=now_utc,
    )

    all_dishes = (
        await session.scalars(select(Dish).where(Dish.restaurant_id == rest_row.id))
    ).all()
    effective_diet = cast(DietType, profile.diet)
    effective_allergens = [cast(CanonicalAllergen, a) for a in profile.allergens]

    hidden_unsafe = 0
    safe_dishes: list[Dish] = []
    for dish in all_dishes:
        allowed_diet = is_dish_allowed_for_diet(
            veg_type=cast(VegType, dish.veg_type),
            jain_friendly=dish.jain_friendly,
            diet=effective_diet,
        )
        conflicts = find_allergen_conflicts(dish.allergens, effective_allergens)
        if not allowed_diet or conflicts:
            hidden_unsafe += 1
            continue
        safe_dishes.append(dish)

    query_filter = params.query.strip().lower() if params.query else None
    max_price_paise = (
        int(round(params.maxPriceRupees * 100)) if params.maxPriceRupees is not None else None
    )

    filtered = [
        d
        for d in safe_dishes
        if (not query_filter or query_filter in d.name.lower())
        and (max_price_paise is None or d.price_paise <= max_price_paise)
        and (params.maxSpiceLevel is None or d.spice_level <= params.maxSpiceLevel)
        and (params.minSpiceLevel is None or d.spice_level >= params.minSpiceLevel)
    ]
    filtered.sort(key=lambda d: (-d.rating, d.price_paise, d.id))

    max_prep = max((d.prep_minutes for d in filtered or safe_dishes), default=15)
    eta_minutes = calculate_eta_minutes(
        prep_minutes=max_prep,
        user_lat=profile.lat,
        user_lng=profile.lng,
        restaurant_lat=rest_row.lat,
        restaurant_lng=rest_row.lng,
        road_factor=config.eta_road_factor,
        speed_kmh=config.eta_speed_kmh,
    )

    summary = RestaurantSummary(
        id=rest_row.id,
        name=sanitize_catalog_text(rest_row.name, 120),
        city=cast(CityName, rest_row.city),
        cuisine=sanitize_catalog_text(rest_row.cuisine, 60),
        lat=rest_row.lat,
        lng=rest_row.lng,
        rating=rest_row.rating,
        openHours=sanitize_catalog_text(rest_row.open_hours, 40),
        isOpen=rest_row.is_open,
        currentlyOpen=open_now,
        priceBand=rest_row.price_band,
        etaMinutes=eta_minutes,
    )
    return GetMenuResponse(
        restaurant=summary,
        dishes=[_to_dish_summary(d) for d in filtered],
        hiddenUnsafeCount=hidden_unsafe,
    )
