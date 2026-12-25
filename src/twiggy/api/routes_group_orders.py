from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import (
    AppRuntime,
    get_client_ip,
    get_db_session,
    get_runtime,
    require_auth,
)
from twiggy.contracts.commerce import CartView
from twiggy.contracts.group_orders import (
    CreateGroupOrderRequest,
    GroupActiveOrderResponse,
    GroupGuestUpdateItemRequest,
    GroupOrderHostView,
    GroupOrderShareView,
    UpdateGroupOrderStatusRequest,
)
from twiggy.domain.auth import AuthContext
from twiggy.domain.errors import DomainError
from twiggy.domain.group_order_service import (
    create_group_session,
    get_active_group_session,
    get_group_session_view,
    group_update_item,
    update_group_session_status,
)

router = APIRouter(prefix="/api/group-orders", tags=["group-orders"])


@router.get("/active", response_model=GroupActiveOrderResponse)
async def fetch_active_group_order(
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> GroupActiveOrderResponse:
    active = await get_active_group_session(session, host_user_id=auth.user_id)
    return GroupActiveOrderResponse(session=active)


@router.post("", response_model=GroupOrderHostView)
async def create_group_order_link(
    payload: CreateGroupOrderRequest,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> GroupOrderHostView:
    return await create_group_session(
        session,
        host_user_id=auth.user_id,
        title=payload.title,
    )


@router.patch("/{session_id}", response_model=GroupOrderHostView)
async def patch_group_order_status(
    session_id: str,
    payload: UpdateGroupOrderStatusRequest,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> GroupOrderHostView:
    return await update_group_session_status(
        session,
        host_user_id=auth.user_id,
        session_id=session_id,
        status=payload.status,
    )


@router.get("/share/{token}", response_model=GroupOrderShareView)
async def fetch_shared_group_order(
    token: str,
    request: Request,
    restaurantId: str | None = Query(default=None, max_length=20),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> GroupOrderShareView:
    client_ip = get_client_ip(request, trust_proxy=runtime.is_prod)
    if not runtime.group_rate_limiter.check(f"share:{client_ip}"):
        raise DomainError("RATE_LIMITED", "Too many group order requests", 429)
    return await get_group_session_view(
        session,
        share_token=token,
        restaurant_id=restaurantId,
        config=runtime.domain_config,
    )


@router.post("/share/{token}/items", response_model=CartView)
async def add_shared_group_item(
    token: str,
    payload: GroupGuestUpdateItemRequest,
    request: Request,
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> CartView:
    client_ip = get_client_ip(request, trust_proxy=runtime.is_prod)
    if not runtime.group_rate_limiter.check(f"share:{client_ip}"):
        raise DomainError("RATE_LIMITED", "Too many group order updates", 429)
    return await group_update_item(
        session,
        share_token=token,
        participant_name=payload.participantName,
        dish_id=payload.dishId,
        quantity=payload.quantity,
        config=runtime.domain_config,
    )
