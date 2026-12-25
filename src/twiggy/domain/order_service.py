from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Final, cast

from sqlalchemy import and_, delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import (
    CartItemView,
    OrderEventView,
    OrderItemSnapshotView,
    OrderResponse,
    OrderStatus,
    PreviewOrderResponse,
    VegType,
)
from twiggy.db.models import (
    Cart,
    CartItem,
    ChatThread,
    Confirmation,
    Dish,
    GroupOrderSession,
    Order,
    OrderEvent,
    Profile,
    Restaurant,
)
from twiggy.domain.allergens import CanonicalAllergen
from twiggy.domain.diet import find_allergen_conflicts, is_dish_allowed_for_diet, tighten_diet
from twiggy.domain.errors import DomainError
from twiggy.domain.eta import calculate_eta_minutes
from twiggy.domain.hours import is_restaurant_open_now
from twiggy.domain.runtime import DomainRuntimeConfig
from twiggy.domain.sanitize import sanitize_catalog_text

HIGH_VALUE_THRESHOLD_PAISE: Final[int] = 200_000
CONFIRMATION_TTL_MINUTES: Final[int] = 10
DEFAULT_ORDER_TRANSITION_DELAY_MS: Final[int] = 20_000
ORDER_EVENT_CHANNEL: Final[str] = "order_events"


def _compute_snapshot_hash(items: list[CartItemView]) -> str:
    payload = json.dumps(
        [{"dishId": i.dishId, "qty": i.quantity, "line": i.lineTotalPaise} for i in items],
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


async def _load_and_validate_cart(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    config: DomainRuntimeConfig,
    now_utc: datetime,
    lock_cart: bool = False,
) -> tuple[Profile, Cart, Restaurant, list[CartItemView], int, int, list[str]]:
    profile = await session.scalar(select(Profile).where(Profile.user_id == user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)
    cart_stmt = select(Cart).where(Cart.user_id == user_id)
    if lock_cart:
        cart_stmt = cart_stmt.with_for_update()
    cart = await session.scalar(cart_stmt)
    if cart is None or cart.restaurant_id is None:
        raise DomainError("CONFLICT", "Cart is empty", 409)

    rows = (
        await session.execute(
            select(CartItem, Dish)
            .join(Dish, Dish.id == CartItem.dish_id)
            .where(CartItem.cart_id == cart.id)
        )
    ).all()
    if not rows:
        raise DomainError("CONFLICT", "Cart is empty", 409)

    restaurant = await session.scalar(select(Restaurant).where(Restaurant.id == cart.restaurant_id))
    if restaurant is None:
        raise DomainError("NOT_FOUND", "Restaurant not found", 404)

    if not is_restaurant_open_now(
        is_open=restaurant.is_open,
        open_hours=restaurant.open_hours,
        enforce_open_hours=config.enforce_open_hours,
        now_utc=now_utc,
    ):
        raise DomainError(
            "RESTAURANT_CLOSED",
            f"{sanitize_catalog_text(restaurant.name, 80)} is currently closed",
            409,
        )

    if restaurant.city.lower() != profile.city.lower():
        raise DomainError(
            "CONFLICT",
            f"{sanitize_catalog_text(restaurant.name, 80)} is in {restaurant.city}, "
            f"outside your profile city {profile.city}. Clear cart first.",
            409,
        )

    effective_diet = tighten_diet(
        cast(DietType, profile.diet), cast(DietType | None, cart.override_diet)
    )
    effective_allergens: list[CanonicalAllergen] = []
    for item in [*profile.allergens, *cart.override_allergens]:
        cast_item = cast(CanonicalAllergen, item)
        if cast_item not in effective_allergens:
            effective_allergens.append(cast_item)

    items: list[CartItemView] = []
    total_paise = 0
    max_prep = 0
    for ci, dish in rows:
        if dish.restaurant_id != cart.restaurant_id:
            raise DomainError(
                "MIXED_RESTAURANT_CART",
                "Cart contains items from multiple restaurants. Clear cart first.",
                409,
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
        line_total = dish.price_paise * ci.quantity
        total_paise += line_total
        max_prep = max(max_prep, dish.prep_minutes)
        items.append(
            CartItemView(
                dishId=dish.id,
                name=sanitize_catalog_text(dish.name, 120),
                quantity=ci.quantity,
                unitPricePaise=dish.price_paise,
                lineTotalPaise=line_total,
                prepMinutes=dish.prep_minutes,
                spiceLevel=dish.spice_level,
            )
        )

    if cart.max_total_paise is not None and total_paise > cart.max_total_paise:
        raise DomainError(
            "BUDGET_EXCEEDED",
            f"Cart total ₹{total_paise // 100} exceeds cap ₹{cart.max_total_paise // 100}",
            409,
        )

    eta_minutes = calculate_eta_minutes(
        prep_minutes=max_prep,
        user_lat=profile.lat,
        user_lng=profile.lng,
        restaurant_lat=restaurant.lat,
        restaurant_lng=restaurant.lng,
        road_factor=config.eta_road_factor,
        speed_kmh=config.eta_speed_kmh,
    )

    warnings: list[str] = []
    if profile.default_budget_paise is not None and total_paise > profile.default_budget_paise:
        warnings.append(
            f"Order total ₹{total_paise // 100} exceeds profile budget "
            f"₹{profile.default_budget_paise // 100}."
        )
    if total_paise > HIGH_VALUE_THRESHOLD_PAISE:
        warnings.append("Order exceeds ₹2,000 and requires a second explicit confirmation.")

    return profile, cart, restaurant, items, total_paise, eta_minutes, warnings


async def preview_order(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> PreviewOrderResponse:
    """Validate cart and issue a 10-minute confirmation ID bound to cart version & snapshot."""
    now_utc = config.fixed_now_utc or datetime.now(UTC)
    (
        profile,
        cart,
        restaurant,
        items,
        total_paise,
        eta_minutes,
        warnings,
    ) = await _load_and_validate_cart(
        session, user_id=user_id, config=config, now_utc=now_utc, lock_cart=True
    )

    snapshot_hash = _compute_snapshot_hash(items)
    requires_high_value = total_paise > HIGH_VALUE_THRESHOLD_PAISE
    expires_at = now_utc + timedelta(minutes=CONFIRMATION_TTL_MINUTES)

    confirmation = Confirmation(
        user_id=user_id,
        cart_id=cart.id,
        cart_version=cart.version,
        snapshot_hash=snapshot_hash,
        total_paise=total_paise,
        eta_minutes=eta_minutes,
        requires_high_value=requires_high_value,
        expires_at=expires_at,
    )
    session.add(confirmation)
    await session.commit()

    return PreviewOrderResponse(
        confirmationId=str(confirmation.id),
        cartVersion=cart.version,
        restaurantId=restaurant.id,
        restaurantName=sanitize_catalog_text(restaurant.name, 120),
        deliveryAddress=profile.address,
        items=items,
        totalPaise=total_paise,
        etaMinutes=eta_minutes,
        requiresHighValueConfirmation=requires_high_value,
        expiresAt=expires_at.isoformat(),
        warnings=warnings,
    )


async def _to_order_response(
    session: AsyncSession, order: Order, restaurant_name: str
) -> OrderResponse:
    events = (
        await session.scalars(
            select(OrderEvent)
            .where(OrderEvent.order_id == order.id)
            .order_by(OrderEvent.created_at.asc())
        )
    ).all()
    items = [OrderItemSnapshotView.model_validate(item) for item in order.items_snapshot]
    return OrderResponse(
        id=str(order.id),
        userId=str(order.user_id),
        restaurantId=order.restaurant_id,
        restaurantName=sanitize_catalog_text(restaurant_name, 120),
        confirmationId=str(order.confirmation_id),
        status=cast(OrderStatus, order.status),
        totalPaise=order.total_paise,
        etaMinutes=order.eta_minutes,
        deliveryAddress=order.delivery_address,
        items=items,
        createdAt=order.created_at.isoformat(),
        updatedAt=order.updated_at.isoformat(),
        events=[
            OrderEventView(
                id=str(ev.id),
                status=cast(OrderStatus, ev.status),
                note=ev.note,
                createdAt=ev.created_at.isoformat(),
            )
            for ev in events
        ],
    )


async def place_order(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    confirmation_id: str,
    confirm_high_value: bool = False,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
    transition_delay_ms: int = DEFAULT_ORDER_TRANSITION_DELAY_MS,
) -> OrderResponse:
    """Atomically consume confirmationId and create an order with full domain re-validation."""
    try:
        conf_uuid = uuid.UUID(confirmation_id)
    except ValueError as err:
        raise DomainError("CONFIRMATION_INVALID", "Invalid confirmation ID", 409) from err

    now_utc = config.fixed_now_utc or datetime.now(UTC)

    # Read confirmation first outside atomic consume so expired/wrong-user/version give clear 409s
    conf = await session.scalar(
        select(Confirmation).where(
            and_(Confirmation.id == conf_uuid, Confirmation.user_id == user_id)
        )
    )
    if conf is None or conf.used_at is not None or conf.expires_at <= now_utc:
        raise DomainError(
            "CONFIRMATION_INVALID",
            "Confirmation is invalid, expired, or already used",
            409,
        )

    (
        profile,
        cart,
        restaurant,
        items,
        total_paise,
        eta_minutes,
        _warnings,
    ) = await _load_and_validate_cart(
        session, user_id=user_id, config=config, now_utc=now_utc, lock_cart=True
    )
    snapshot_hash = _compute_snapshot_hash(items)
    if (
        cart.id != conf.cart_id
        or cart.version != conf.cart_version
        or conf.snapshot_hash != snapshot_hash
        or conf.total_paise != total_paise
    ):
        raise DomainError(
            "CONFIRMATION_INVALID",
            "Cart changed after preview. Please run preview_order again.",
            409,
        )

    if conf.requires_high_value and not confirm_high_value:
        raise DomainError(
            "HIGH_VALUE_UNCONFIRMED",
            "Order exceeds ₹2,000 and requires a second explicit confirmation.",
            409,
        )

    # Atomic single-use update prevents concurrent place_order race conditions
    consumed_id = await session.scalar(
        update(Confirmation)
        .where(
            and_(
                Confirmation.id == conf_uuid,
                Confirmation.user_id == user_id,
                Confirmation.cart_version == cart.version,
                Confirmation.used_at.is_(None),
                Confirmation.expires_at > now_utc,
            )
        )
        .values(used_at=now_utc)
        .returning(Confirmation.id)
    )
    if consumed_id is None:
        await session.rollback()
        raise DomainError(
            "CONFIRMATION_INVALID",
            "Confirmation was already consumed by another request",
            409,
        )

    snapshot_items: list[dict[str, object]] = [
        {
            "dishId": i.dishId,
            "name": i.name,
            "quantity": i.quantity,
            "unitPricePaise": i.unitPricePaise,
            "lineTotalPaise": i.lineTotalPaise,
        }
        for i in items
    ]
    next_transition = now_utc + timedelta(milliseconds=transition_delay_ms)
    order = Order(
        user_id=user_id,
        restaurant_id=restaurant.id,
        confirmation_id=conf.id,
        status="PLACED",
        total_paise=total_paise,
        eta_minutes=eta_minutes,
        delivery_address=profile.address,
        items_snapshot=snapshot_items,
        next_transition_at=next_transition,
        created_at=now_utc,
        updated_at=now_utc,
    )
    session.add(order)
    await session.flush()

    session.add(
        OrderEvent(
            order_id=order.id,
            status="PLACED",
            note="Order placed and sent to restaurant",
            created_at=now_utc,
        )
    )
    await session.execute(delete(CartItem).where(CartItem.cart_id == cart.id))
    cart.restaurant_id = None
    cart.override_diet = None
    cart.override_allergens = []
    cart.max_total_paise = None
    cart.version += 1
    cart.updated_at = now_utc
    await session.execute(
        update(ChatThread)
        .where(ChatThread.user_id == user_id)
        .values(pending_confirmation_id=None, pending_high_value=False, high_value_confirmed=False)
    )
    await session.execute(
        update(GroupOrderSession)
        .where(
            and_(
                GroupOrderSession.cart_id == cart.id,
                GroupOrderSession.status.in_(("OPEN", "LOCKED")),
            )
        )
        .values(status="CLOSED", updated_at=now_utc)
    )

    await session.commit()
    return await _to_order_response(session, order, restaurant.name)


async def list_orders(session: AsyncSession, *, user_id: uuid.UUID) -> list[OrderResponse]:
    """List user's orders newest-first."""
    rows = (
        await session.execute(
            select(Order, Restaurant.name)
            .join(Restaurant, Restaurant.id == Order.restaurant_id)
            .where(Order.user_id == user_id)
            .order_by(Order.created_at.desc())
        )
    ).all()
    return [await _to_order_response(session, ord_row, r_name) for ord_row, r_name in rows]


async def track_order(session: AsyncSession, *, user_id: uuid.UUID, order_id: str) -> OrderResponse:
    """Return status and event timeline for an order belonging to user_id."""
    try:
        ord_uuid = uuid.UUID(order_id)
    except ValueError as err:
        raise DomainError("NOT_FOUND", "Order not found", 404) from err

    row = (
        await session.execute(
            select(Order, Restaurant.name)
            .join(Restaurant, Restaurant.id == Order.restaurant_id)
            .where(and_(Order.id == ord_uuid, Order.user_id == user_id))
            .limit(1)
        )
    ).first()
    if row is None:
        raise DomainError("NOT_FOUND", "Order not found", 404)
    ord_row, r_name = row
    return await _to_order_response(session, ord_row, r_name)


async def cancel_order(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    order_id: str,
    reason: str | None = None,
) -> OrderResponse:
    """Cancel an order belonging to user_id if still in PLACED or ACCEPTED status."""
    try:
        ord_uuid = uuid.UUID(order_id)
    except ValueError as err:
        raise DomainError("NOT_FOUND", "Order not found", 404) from err

    row = (
        await session.execute(
            select(Order, Restaurant.name)
            .join(Restaurant, Restaurant.id == Order.restaurant_id)
            .where(and_(Order.id == ord_uuid, Order.user_id == user_id))
            .with_for_update(of=Order)
            .limit(1)
        )
    ).first()
    if row is None:
        raise DomainError("NOT_FOUND", "Order not found", 404)
    order, r_name = row
    if order.status not in ("PLACED", "ACCEPTED"):
        raise DomainError(
            "ORDER_CANNOT_CANCEL",
            f"Order cannot be cancelled once in {order.status} status",
            409,
        )

    now_utc = datetime.now(UTC)
    note_text = (
        sanitize_catalog_text(reason, 120) if reason and reason.strip() else "Cancelled by user"
    )
    order.status = "CANCELLED"
    order.next_transition_at = None
    order.updated_at = now_utc
    ev = OrderEvent(
        order_id=order.id,
        status="CANCELLED",
        note=note_text,
        created_at=now_utc,
    )
    session.add(ev)
    await session.flush()

    notify_json = json.dumps(
        {
            "orderId": str(order.id),
            "userId": str(order.user_id),
            "status": "CANCELLED",
            "note": note_text,
            "createdAt": ev.created_at.isoformat(),
        }
    )
    await session.execute(
        text("SELECT pg_notify(:channel, :payload)"),
        {"channel": ORDER_EVENT_CHANNEL, "payload": notify_json},
    )
    await session.commit()
    return await _to_order_response(session, order, r_name)


async def get_recent_order_preferences(
    session: AsyncSession, *, user_id: uuid.UUID, limit: int = 5
) -> list[str]:
    """Summarize user's recent non-cancelled orders for G2 preference memory."""
    rows = (
        await session.execute(
            select(Order, Restaurant.name)
            .join(Restaurant, Restaurant.id == Order.restaurant_id)
            .where(and_(Order.user_id == user_id, Order.status != "CANCELLED"))
            .order_by(Order.created_at.desc())
            .limit(limit)
        )
    ).all()
    summaries: list[str] = []
    for ord_row, rest_name in rows:
        safe_rest = sanitize_catalog_text(rest_name, 80)
        item_names: list[str] = []
        for raw_item in ord_row.items_snapshot[:4]:
            if isinstance(raw_item, dict):
                raw_name = str(raw_item.get("name", ""))
                qty = raw_item.get("quantity", 1)
                if raw_name:
                    item_names.append(f"{qty}x {sanitize_catalog_text(raw_name, 60)}")
        if item_names:
            summaries.append(
                f"{safe_rest} ({ord_row.restaurant_id}): {', '.join(item_names)} "
                f"— ₹{ord_row.total_paise // 100}"
            )
    return summaries
