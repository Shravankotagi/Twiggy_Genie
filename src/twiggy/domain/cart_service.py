from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import cast

from sqlalchemy import and_, delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import AddToCartInput, CartItemView, CartView, VegType
from twiggy.db.models import Cart, CartItem, ChatThread, Dish, Profile, Restaurant
from twiggy.domain.allergens import CanonicalAllergen, normalize_allergens
from twiggy.domain.diet import find_allergen_conflicts, is_dish_allowed_for_diet, tighten_diet
from twiggy.domain.errors import DomainError
from twiggy.domain.eta import calculate_eta_minutes
from twiggy.domain.hours import is_restaurant_open_now
from twiggy.domain.runtime import DomainRuntimeConfig
from twiggy.domain.sanitize import sanitize_catalog_text


async def _ensure_cart(
    session: AsyncSession, user_id: uuid.UUID, *, lock_for_update: bool = False
) -> Cart:
    await session.execute(
        pg_insert(Cart)
        .values(user_id=user_id, version=1, override_allergens=[])
        .on_conflict_do_nothing(index_elements=[Cart.user_id])
    )
    stmt = select(Cart).where(Cart.user_id == user_id)
    if lock_for_update:
        stmt = stmt.with_for_update()
    cart = await session.scalar(stmt)
    assert cart is not None
    return cart


async def _invalidate_pending_confirmations(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(
        update(ChatThread)
        .where(ChatThread.user_id == user_id)
        .values(pending_confirmation_id=None, pending_high_value=False, high_value_confirmed=False)
    )


def _merge_allergens(
    profile_allergens: list[str], cart_overrides: list[str], extra: list[CanonicalAllergen]
) -> list[CanonicalAllergen]:
    merged: list[CanonicalAllergen] = []
    for item in [*profile_allergens, *cart_overrides, *extra]:
        cast_item = cast(CanonicalAllergen, item)
        if cast_item not in merged:
            merged.append(cast_item)
    return merged


async def _build_cart_view(
    session: AsyncSession,
    *,
    cart: Cart,
    profile: Profile,
    config: DomainRuntimeConfig,
) -> CartView:
    effective_diet = tighten_diet(
        cast(DietType, profile.diet), cast(DietType | None, cart.override_diet)
    )
    effective_allergens = _merge_allergens(profile.allergens, cart.override_allergens, [])

    rows = (
        await session.execute(
            select(CartItem, Dish)
            .join(Dish, Dish.id == CartItem.dish_id)
            .where(CartItem.cart_id == cart.id)
        )
    ).all()

    rest_row = None
    if cart.restaurant_id is not None:
        rest_row = (
            await session.execute(
                select(
                    Restaurant.id,
                    Restaurant.name,
                    Restaurant.lat,
                    Restaurant.lng,
                ).where(Restaurant.id == cart.restaurant_id)
            )
        ).first()

    items: list[CartItemView] = []
    total_paise = 0
    max_prep = 0
    for ci, d in rows:
        line_total = d.price_paise * ci.quantity
        total_paise += line_total
        max_prep = max(max_prep, d.prep_minutes)
        items.append(
            CartItemView(
                dishId=d.id,
                name=sanitize_catalog_text(d.name, 120),
                quantity=ci.quantity,
                unitPricePaise=d.price_paise,
                lineTotalPaise=line_total,
                prepMinutes=d.prep_minutes,
                spiceLevel=d.spice_level,
            )
        )

    eta_minutes: int | None = None
    if items and rest_row is not None:
        eta_minutes = calculate_eta_minutes(
            prep_minutes=max_prep,
            user_lat=profile.lat,
            user_lng=profile.lng,
            restaurant_lat=rest_row.lat,
            restaurant_lng=rest_row.lng,
            road_factor=config.eta_road_factor,
            speed_kmh=config.eta_speed_kmh,
        )

    warnings: list[str] = []
    if profile.default_budget_paise is not None and total_paise > profile.default_budget_paise:
        warnings.append(
            f"Cart total ₹{total_paise // 100} exceeds your profile budget "
            f"of ₹{profile.default_budget_paise // 100}."
        )
    if total_paise > 200_000:
        warnings.append("Order exceeds ₹2,000 and will require a second confirmation.")

    return CartView(
        cartId=str(cart.id),
        restaurantId=cart.restaurant_id,
        restaurantName=sanitize_catalog_text(rest_row.name, 120) if rest_row else None,
        version=cart.version,
        items=items,
        totalPaise=total_paise,
        etaMinutes=eta_minutes,
        effectiveDiet=effective_diet,
        effectiveAllergens=effective_allergens,
        maxTotalPaise=cart.max_total_paise,
        warnings=warnings,
    )


async def view_cart(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> CartView:
    """Return the authenticated user's cart view."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)
    cart = await _ensure_cart(session, user_id)
    await session.commit()
    return await _build_cart_view(session, cart=cart, profile=profile, config=config)


async def add_to_cart(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    params: AddToCartInput,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> CartView:
    """Add/update/remove a dish with strict closed, diet, allergen, mutex, and budget checks."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)

    dish = await session.scalar(select(Dish).where(Dish.id == params.dishId))
    if dish is None:
        raise DomainError("NOT_FOUND", f"Dish {params.dishId} not found", 404)

    rest_row = (
        await session.execute(
            select(
                Restaurant.id,
                Restaurant.name,
                Restaurant.city,
                Restaurant.is_open,
                Restaurant.open_hours,
            ).where(Restaurant.id == dish.restaurant_id)
        )
    ).first()
    if rest_row is None:
        raise DomainError("NOT_FOUND", "Restaurant not found", 404)

    now_utc = config.fixed_now_utc or datetime.now(UTC)
    cart = await _ensure_cart(session, user_id, lock_for_update=True)

    if params.quantity == 0:
        await session.execute(
            delete(CartItem).where(and_(CartItem.cart_id == cart.id, CartItem.dish_id == dish.id))
        )
        remaining = (
            await session.scalars(select(CartItem.id).where(CartItem.cart_id == cart.id))
        ).all()
        if not remaining:
            cart.restaurant_id = None
            cart.override_diet = None
            cart.override_allergens = []
            cart.max_total_paise = None
        cart.version += 1
        cart.updated_at = now_utc
        await _invalidate_pending_confirmations(session, user_id)
        await session.commit()
        return await _build_cart_view(session, cart=cart, profile=profile, config=config)

    if not is_restaurant_open_now(
        is_open=rest_row.is_open,
        open_hours=rest_row.open_hours,
        enforce_open_hours=config.enforce_open_hours,
        now_utc=now_utc,
    ):
        raise DomainError(
            "RESTAURANT_CLOSED",
            f"{sanitize_catalog_text(rest_row.name, 80)} is currently closed",
            409,
        )

    if rest_row.city.lower() != profile.city.lower():
        raise DomainError(
            "CONFLICT",
            f"{sanitize_catalog_text(rest_row.name, 80)} is in {rest_row.city} "
            f"and cannot deliver to your profile city {profile.city}",
            409,
        )

    extra_allergens = normalize_allergens(params.overrideAllergens or [])
    effective_diet = tighten_diet(
        cast(DietType, profile.diet),
        tighten_diet(cast(DietType, cart.override_diet or profile.diet), params.overrideDiet),
    )
    effective_allergens = _merge_allergens(
        profile.allergens, cart.override_allergens, extra_allergens
    )

    if not is_dish_allowed_for_diet(
        veg_type=cast(VegType, dish.veg_type),
        jain_friendly=dish.jain_friendly,
        diet=effective_diet,
    ):
        raise DomainError(
            "DIET_CONFLICT",
            f"{sanitize_catalog_text(dish.name, 80)} conflicts with {effective_diet} diet",
            409,
        )

    conflicts = find_allergen_conflicts(dish.allergens, effective_allergens)
    if conflicts:
        raise DomainError(
            "ALLERGEN_CONFLICT",
            f"{sanitize_catalog_text(dish.name, 80)} contains {', '.join(conflicts)}",
            409,
            details={"conflicts": conflicts},
        )

    if cart.restaurant_id is not None and cart.restaurant_id != rest_row.id:
        existing_items = (
            await session.scalars(select(CartItem.id).where(CartItem.cart_id == cart.id))
        ).all()
        if existing_items:
            raise DomainError(
                "MIXED_RESTAURANT_CART",
                "Cart already contains items from another restaurant. Clear cart first.",
                409,
            )

    new_cap_paise = cart.max_total_paise
    if params.maxTotalRupees is not None:
        req_cap = int(round(params.maxTotalRupees * 100))
        new_cap_paise = min(new_cap_paise, req_cap) if new_cap_paise is not None else req_cap

    existing_ci = await session.scalar(
        select(CartItem).where(and_(CartItem.cart_id == cart.id, CartItem.dish_id == dish.id))
    )
    if existing_ci is not None:
        existing_ci.quantity = params.quantity
    else:
        session.add(CartItem(cart_id=cart.id, dish_id=dish.id, quantity=params.quantity))
    await session.flush()

    projected_rows = (
        await session.execute(
            select(CartItem.quantity, Dish.price_paise)
            .join(Dish, Dish.id == CartItem.dish_id)
            .where(CartItem.cart_id == cart.id)
        )
    ).all()
    projected_total = sum(qty * price for qty, price in projected_rows)
    if new_cap_paise is not None and projected_total > new_cap_paise:
        await session.rollback()
        raise DomainError(
            "BUDGET_EXCEEDED",
            f"Cart total ₹{projected_total // 100} exceeds cap ₹{new_cap_paise // 100}",
            409,
        )

    cart.restaurant_id = rest_row.id
    cart.override_diet = effective_diet
    cart.override_allergens = [a for a in effective_allergens if a not in set(profile.allergens)]
    cart.max_total_paise = new_cap_paise
    cart.version += 1
    cart.updated_at = now_utc
    await _invalidate_pending_confirmations(session, user_id)

    await session.commit()
    return await _build_cart_view(session, cart=cart, profile=profile, config=config)


async def clear_cart(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> CartView:
    """Clear all items and reset overrides in user's cart."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)
    cart = await _ensure_cart(session, user_id, lock_for_update=True)
    await session.execute(delete(CartItem).where(CartItem.cart_id == cart.id))
    cart.restaurant_id = None
    cart.override_diet = None
    cart.override_allergens = []
    cart.max_total_paise = None
    cart.version += 1
    cart.updated_at = datetime.now(UTC)
    await _invalidate_pending_confirmations(session, user_id)
    await session.commit()
    return await _build_cart_view(session, cart=cart, profile=profile, config=config)
