from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import cast

from sqlalchemy import and_, delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import AddToCartInput, CartItemView, CartView, VegType
from twiggy.db.models import (
    Cart,
    CartItem,
    ChatThread,
    Dish,
    GroupOrderSession,
    Profile,
    Restaurant,
)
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
    stmt = select(Cart).where(Cart.user_id == user_id)
    if lock_for_update:
        stmt = stmt.with_for_update()
    cart = await session.scalar(stmt)
    if cart is not None:
        return cart
    await session.execute(
        pg_insert(Cart)
        .values(user_id=user_id, version=1, override_allergens=[])
        .on_conflict_do_nothing(index_elements=[Cart.user_id])
    )
    cart = await session.scalar(stmt)
    assert cart is not None
    return cart


async def _invalidate_pending_confirmations(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(
        update(ChatThread)
        .where(
            and_(
                ChatThread.user_id == user_id,
                ChatThread.pending_confirmation_id.is_not(None),
            )
        )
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


def _assemble_cart_view(
    *,
    cart: Cart,
    profile: Profile,
    effective_diet: DietType,
    effective_allergens: list[CanonicalAllergen],
    item_rows: list[tuple[int, Dish]],
    rest_name: str | None,
    rest_lat: float | None,
    rest_lng: float | None,
    config: DomainRuntimeConfig,
    added_by_names: dict[str, str | None] | None = None,
) -> CartView:
    items: list[CartItemView] = []
    total_paise = 0
    max_prep = 0
    for qty, d in item_rows:
        line_total = d.price_paise * qty
        total_paise += line_total
        max_prep = max(max_prep, d.prep_minutes)
        items.append(
            CartItemView(
                dishId=d.id,
                name=sanitize_catalog_text(d.name, 120),
                quantity=qty,
                unitPricePaise=d.price_paise,
                lineTotalPaise=line_total,
                prepMinutes=d.prep_minutes,
                spiceLevel=d.spice_level,
                addedByName=(added_by_names.get(d.id) if added_by_names else None),
            )
        )

    eta_minutes: int | None = None
    if items and rest_lat is not None and rest_lng is not None:
        eta_minutes = calculate_eta_minutes(
            prep_minutes=max_prep,
            user_lat=profile.lat,
            user_lng=profile.lng,
            restaurant_lat=rest_lat,
            restaurant_lng=rest_lng,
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
        restaurantName=sanitize_catalog_text(rest_name, 120) if rest_name else None,
        version=cart.version,
        items=items,
        totalPaise=total_paise,
        etaMinutes=eta_minutes,
        effectiveDiet=effective_diet,
        effectiveAllergens=effective_allergens,
        maxTotalPaise=cart.max_total_paise,
        warnings=warnings,
    )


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

    if cart.restaurant_id is None:
        return _assemble_cart_view(
            cart=cart,
            profile=profile,
            effective_diet=effective_diet,
            effective_allergens=effective_allergens,
            item_rows=[],
            rest_name=None,
            rest_lat=None,
            rest_lng=None,
            config=config,
        )

    rows = (
        await session.execute(
            select(CartItem.quantity, Dish, CartItem.added_by_name)
            .join(Dish, Dish.id == CartItem.dish_id)
            .where(CartItem.cart_id == cart.id)
        )
    ).all()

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

    return _assemble_cart_view(
        cart=cart,
        profile=profile,
        effective_diet=effective_diet,
        effective_allergens=effective_allergens,
        item_rows=[(qty, d) for qty, d, _ in rows],
        rest_name=rest_row.name if rest_row else None,
        rest_lat=rest_row.lat if rest_row else None,
        rest_lng=rest_row.lng if rest_row else None,
        config=config,
        added_by_names={d.id: added_by for _, d, added_by in rows},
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
    added_by_name: str | None = None,
    verify_group_session_id: uuid.UUID | None = None,
) -> CartView:
    """Add/update/remove a dish with strict closed, diet, allergen, mutex, and budget checks."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)

    dish_rest = (
        await session.execute(
            select(
                Dish,
                Restaurant.id.label("rest_id"),
                Restaurant.name.label("rest_name"),
                Restaurant.city.label("rest_city"),
                Restaurant.is_open.label("rest_is_open"),
                Restaurant.open_hours.label("rest_open_hours"),
                Restaurant.lat.label("rest_lat"),
                Restaurant.lng.label("rest_lng"),
            )
            .join(Restaurant, Restaurant.id == Dish.restaurant_id)
            .where(Dish.id == params.dishId)
        )
    ).first()
    if dish_rest is None:
        raise DomainError("NOT_FOUND", f"Dish {params.dishId} not found", 404)

    dish = dish_rest[0]
    now_utc = config.fixed_now_utc or datetime.now(UTC)
    cart = await _ensure_cart(session, user_id, lock_for_update=True)

    # Lock in consistent Cart -> GroupOrderSession order so concurrent Lock/Checkout cannot race
    if verify_group_session_id is not None:
        gs_row = await session.scalar(
            select(GroupOrderSession)
            .where(GroupOrderSession.id == verify_group_session_id)
            .with_for_update()
        )
        if gs_row is None or gs_row.expires_at <= now_utc or gs_row.status == "CLOSED":
            raise DomainError("CONFLICT", "This group order link has closed or expired", 409)
        if gs_row.status == "LOCKED":
            raise DomainError("CONFLICT", "The host has locked this group basket for checkout", 409)

    existing_rows = (
        await session.execute(
            select(CartItem, Dish)
            .join(Dish, Dish.id == CartItem.dish_id)
            .where(CartItem.cart_id == cart.id)
        )
    ).all()

    if params.quantity == 0:
        await session.execute(
            delete(CartItem).where(and_(CartItem.cart_id == cart.id, CartItem.dish_id == dish.id))
        )
        kept_rows = [(ci.quantity, d) for ci, d in existing_rows if d.id != dish.id]
        if not kept_rows:
            cart.restaurant_id = None
            cart.override_diet = None
            cart.override_allergens = []
            cart.max_total_paise = None
        cart.version += 1
        cart.updated_at = now_utc
        await _invalidate_pending_confirmations(session, user_id)
        await session.commit()
        if kept_rows and cart.restaurant_id != dish_rest.rest_id:
            return await _build_cart_view(session, cart=cart, profile=profile, config=config)
        eff_diet = tighten_diet(
            cast(DietType, profile.diet), cast(DietType | None, cart.override_diet)
        )
        eff_allergens = _merge_allergens(profile.allergens, cart.override_allergens, [])
        return _assemble_cart_view(
            cart=cart,
            profile=profile,
            effective_diet=eff_diet,
            effective_allergens=eff_allergens,
            item_rows=kept_rows,
            rest_name=dish_rest.rest_name if kept_rows else None,
            rest_lat=dish_rest.rest_lat if kept_rows else None,
            rest_lng=dish_rest.rest_lng if kept_rows else None,
            config=config,
            added_by_names={
                ci.dish_id: ci.added_by_name for ci, d in existing_rows if d.id != dish.id
            },
        )

    if not is_restaurant_open_now(
        is_open=dish_rest.rest_is_open,
        open_hours=dish_rest.rest_open_hours,
        enforce_open_hours=config.enforce_open_hours,
        now_utc=now_utc,
    ):
        raise DomainError(
            "RESTAURANT_CLOSED",
            f"{sanitize_catalog_text(dish_rest.rest_name, 80)} is currently closed",
            409,
        )

    if dish_rest.rest_city.lower() != profile.city.lower():
        raise DomainError(
            "CONFLICT",
            f"{sanitize_catalog_text(dish_rest.rest_name, 80)} is in {dish_rest.rest_city} "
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

    if cart.restaurant_id is not None and cart.restaurant_id != dish_rest.rest_id and existing_rows:
        raise DomainError(
            "MIXED_RESTAURANT_CART",
            "Cart already contains items from another restaurant. Clear cart first.",
            409,
        )

    new_cap_paise = cart.max_total_paise
    if params.maxTotalRupees is not None:
        req_cap = int(round(params.maxTotalRupees * 100))
        new_cap_paise = min(new_cap_paise, req_cap) if new_cap_paise is not None else req_cap

    existing_ci: CartItem | None = None
    updated_item_rows: list[tuple[int, Dish]] = []
    for ci, d in existing_rows:
        if d.id == dish.id:
            existing_ci = ci
            updated_item_rows.append((params.quantity, d))
        else:
            updated_item_rows.append((ci.quantity, d))
    if existing_ci is None:
        updated_item_rows.append((params.quantity, dish))

    projected_total = sum(qty * d.price_paise for qty, d in updated_item_rows)
    if new_cap_paise is not None and projected_total > new_cap_paise:
        raise DomainError(
            "BUDGET_EXCEEDED",
            f"Cart total ₹{projected_total // 100} exceeds cap ₹{new_cap_paise // 100}",
            409,
        )

    added_by_map = {ci.dish_id: ci.added_by_name for ci, _ in existing_rows}
    sanitized_added_by = (
        sanitize_catalog_text(added_by_name, 40)
        if added_by_name and added_by_name.strip()
        else None
    )
    if existing_ci is not None:
        existing_ci.quantity = params.quantity
        if sanitized_added_by is not None:
            existing_ci.added_by_name = sanitized_added_by
            added_by_map[dish.id] = sanitized_added_by
    else:
        session.add(
            CartItem(
                cart_id=cart.id,
                dish_id=dish.id,
                quantity=params.quantity,
                added_by_name=sanitized_added_by,
            )
        )
        added_by_map[dish.id] = sanitized_added_by

    cart.restaurant_id = dish_rest.rest_id
    cart.override_diet = effective_diet
    cart.override_allergens = [a for a in effective_allergens if a not in set(profile.allergens)]
    cart.max_total_paise = new_cap_paise
    cart.version += 1
    cart.updated_at = now_utc
    await _invalidate_pending_confirmations(session, user_id)

    await session.commit()
    return _assemble_cart_view(
        cart=cart,
        profile=profile,
        effective_diet=effective_diet,
        effective_allergens=effective_allergens,
        item_rows=updated_item_rows,
        rest_name=dish_rest.rest_name,
        rest_lat=dish_rest.rest_lat,
        rest_lng=dish_rest.rest_lng,
        config=config,
        added_by_names=added_by_map,
    )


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
    return _assemble_cart_view(
        cart=cart,
        profile=profile,
        effective_diet=cast(DietType, profile.diet),
        effective_allergens=[cast(CanonicalAllergen, a) for a in profile.allergens],
        item_rows=[],
        rest_name=None,
        rest_lat=None,
        rest_lng=None,
        config=config,
    )
