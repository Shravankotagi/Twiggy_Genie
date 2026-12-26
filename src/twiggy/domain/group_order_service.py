from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Final, cast

from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.config import CityName
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import (
    AddToCartInput,
    CartView,
    GetMenuInput,
    GetMenuResponse,
    SearchRestaurantsInput,
)
from twiggy.contracts.group_orders import (
    GroupOrderHostView,
    GroupOrderShareView,
    GroupSessionStatus,
)
from twiggy.db.models import Cart, CartItem, GroupOrderSession, Profile
from twiggy.domain.allergens import CanonicalAllergen
from twiggy.domain.auth import sha256_hex
from twiggy.domain.cart_service import _ensure_cart, add_to_cart, view_cart
from twiggy.domain.catalog_service import get_menu, search_restaurants
from twiggy.domain.errors import DomainError
from twiggy.domain.runtime import DomainRuntimeConfig
from twiggy.domain.sanitize import sanitize_catalog_text

GROUP_SESSION_TTL_HOURS: Final[int] = 2


def _to_host_view(row: GroupOrderSession, *, share_token: str | None = None) -> GroupOrderHostView:
    return GroupOrderHostView(
        sessionId=str(row.id),
        cartId=str(row.cart_id),
        title=row.title,
        status=cast(GroupSessionStatus, row.status),
        expiresAt=row.expires_at.isoformat(),
        createdAt=row.created_at.isoformat(),
        shareToken=share_token,
    )


async def create_group_session(
    session: AsyncSession,
    *,
    host_user_id: uuid.UUID,
    title: str | None = None,
) -> GroupOrderHostView:
    """Create a fresh high-entropy group ordering link for the host's cart."""
    profile = await session.scalar(select(Profile).where(Profile.user_id == host_user_id))
    if profile is None:
        raise DomainError("NOT_FOUND", "User profile not found", 404)

    cart = await _ensure_cart(session, host_user_id, lock_for_update=True)
    now_utc = datetime.now(UTC)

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

    clean_title = sanitize_catalog_text(title or "Group Order", 80).strip() or "Group Order"
    raw_token = secrets.token_urlsafe(24)
    row = GroupOrderSession(
        host_user_id=host_user_id,
        cart_id=cart.id,
        title=clean_title,
        share_token_hash=sha256_hex(raw_token),
        status="OPEN",
        expires_at=now_utc + timedelta(hours=GROUP_SESSION_TTL_HOURS),
        created_at=now_utc,
        updated_at=now_utc,
    )
    session.add(row)
    await session.commit()
    return _to_host_view(row, share_token=raw_token)


async def get_active_group_session(
    session: AsyncSession,
    *,
    host_user_id: uuid.UUID,
) -> GroupOrderHostView | None:
    """Return the host's active OPEN/LOCKED group session metadata (without raw token)."""
    now_utc = datetime.now(UTC)
    row = await session.scalar(
        select(GroupOrderSession)
        .where(
            and_(
                GroupOrderSession.host_user_id == host_user_id,
                GroupOrderSession.status.in_(("OPEN", "LOCKED")),
                GroupOrderSession.expires_at > now_utc,
            )
        )
        .order_by(GroupOrderSession.created_at.desc())
        .limit(1)
    )
    if row is None:
        return None
    return _to_host_view(row, share_token=None)


async def update_group_session_status(
    session: AsyncSession,
    *,
    host_user_id: uuid.UUID,
    session_id: str,
    status: GroupSessionStatus,
) -> GroupOrderHostView:
    """Allow only the host to lock, unlock, or close their group order link."""
    try:
        session_uuid = uuid.UUID(session_id)
    except ValueError as err:
        raise DomainError("NOT_FOUND", "Group order session not found", 404) from err

    row = await session.scalar(
        select(GroupOrderSession)
        .where(
            and_(
                GroupOrderSession.id == session_uuid,
                GroupOrderSession.host_user_id == host_user_id,
            )
        )
        .with_for_update()
    )
    if row is None:
        raise DomainError("NOT_FOUND", "Group order session not found", 404)

    now_utc = datetime.now(UTC)
    if row.expires_at <= now_utc:
        row.status = "CLOSED"
        row.updated_at = now_utc
        await session.commit()
        raise DomainError("CONFLICT", "Group order link has expired", 409)

    if row.status == "CLOSED" and status != "CLOSED":
        raise DomainError("CONFLICT", "Closed group order links cannot be reopened", 409)

    row.status = status
    row.updated_at = now_utc
    await session.commit()
    return _to_host_view(row, share_token=None)


async def _load_group_session_by_token(
    session: AsyncSession,
    *,
    share_token: str,
    require_open_edits: bool = False,
) -> tuple[GroupOrderSession, Profile]:
    token_clean = share_token.strip()
    if len(token_clean) < 16 or len(token_clean) > 128:
        raise DomainError("NOT_FOUND", "Group order link is invalid or expired", 404)

    token_hash = sha256_hex(token_clean)
    pair = (
        await session.execute(
            select(GroupOrderSession, Profile)
            .join(Profile, Profile.user_id == GroupOrderSession.host_user_id)
            .where(GroupOrderSession.share_token_hash == token_hash)
            .limit(1)
        )
    ).first()
    if pair is None:
        raise DomainError("NOT_FOUND", "Group order link is invalid or expired", 404)

    row, host_profile = pair
    now_utc = datetime.now(UTC)
    if row.expires_at <= now_utc or row.status == "CLOSED":
        raise DomainError("CONFLICT", "This group order link has closed or expired", 409)
    if require_open_edits and row.status == "LOCKED":
        raise DomainError("CONFLICT", "The host has locked this group basket for checkout", 409)
    return row, host_profile


async def get_group_session_view(
    session: AsyncSession,
    *,
    share_token: str,
    restaurant_id: str | None = None,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> GroupOrderShareView:
    """Return safe city catalog, filtered menu, and basket items for a shared group token."""
    row, host_profile = await _load_group_session_by_token(session, share_token=share_token)
    cart = await view_cart(session, user_id=row.host_user_id, config=config)

    menu: GetMenuResponse | None = None
    if cart.restaurantId is not None:
        menu = await get_menu(
            session,
            user_id=row.host_user_id,
            params=GetMenuInput(restaurantId=cart.restaurantId),
            config=config,
        )
        restaurants = [menu.restaurant]
    else:
        search_res = await search_restaurants(
            session,
            user_id=row.host_user_id,
            params=SearchRestaurantsInput(limit=24),
            config=config,
        )
        restaurants = search_res.restaurants
        if restaurant_id:
            candidate_menu = await get_menu(
                session,
                user_id=row.host_user_id,
                params=GetMenuInput(restaurantId=restaurant_id),
                config=config,
            )
            if candidate_menu.restaurant.city.lower() != host_profile.city.lower():
                raise DomainError(
                    "CONFLICT",
                    f"Restaurant is outside the host delivery city ({host_profile.city})",
                    409,
                )
            if not candidate_menu.restaurant.currentlyOpen:
                raise DomainError(
                    "RESTAURANT_CLOSED",
                    f"{candidate_menu.restaurant.name} is currently closed",
                    409,
                )
            menu = candidate_menu

    return GroupOrderShareView(
        sessionId=str(row.id),
        title=row.title,
        status=cast(GroupSessionStatus, row.status),
        expiresAt=row.expires_at.isoformat(),
        city=cast(CityName, host_profile.city),
        diet=cast(DietType, host_profile.diet),
        allergens=[cast(CanonicalAllergen, a) for a in host_profile.allergens],
        cart=cart,
        restaurants=restaurants,
        menu=menu,
    )


async def group_update_item(
    session: AsyncSession,
    *,
    share_token: str,
    participant_name: str,
    dish_id: str,
    quantity: int,
    config: DomainRuntimeConfig = DomainRuntimeConfig(),
) -> CartView:
    """Validate open group link and add/update dish through host domain cart guardrails."""
    clean_name = sanitize_catalog_text(participant_name, 40).strip()
    if not clean_name:
        raise DomainError("VALIDATION_ERROR", "Please enter your name before adding items", 400)

    row, _ = await _load_group_session_by_token(
        session, share_token=share_token, require_open_edits=True
    )
    cart = await session.scalar(select(Cart).where(Cart.user_id == row.host_user_id))
    if cart is not None:
        existing = await session.scalar(
            select(CartItem).where(and_(CartItem.cart_id == cart.id, CartItem.dish_id == dish_id))
        )
        if existing is not None and (existing.added_by_name or "").strip() != clean_name:
            raise DomainError(
                "FORBIDDEN",
                "You can only change or remove items you added",
                403,
            )
    return await add_to_cart(
        session,
        user_id=row.host_user_id,
        params=AddToCartInput(dishId=dish_id, quantity=quantity),
        config=config,
        added_by_name=clean_name,
        verify_group_session_id=row.id,
    )
