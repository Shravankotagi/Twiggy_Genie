from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.contracts.commerce import (
    CancelOrderInput,
    OrderResponse,
    PlaceOrderInput,
    PreviewOrderResponse,
)
from twiggy.domain.auth import AuthContext
from twiggy.domain.order_service import (
    cancel_order,
    list_orders,
    place_order,
    preview_order,
    track_order,
)

router = APIRouter(prefix="/api/orders", tags=["orders"])


@router.get("")
async def get_orders(
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, object]:
    orders = await list_orders(session, user_id=auth.user_id)
    return {"orders": [o.model_dump() for o in orders]}


@router.post("/preview", response_model=PreviewOrderResponse)
async def post_preview_order(
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> PreviewOrderResponse:
    return await preview_order(session, user_id=auth.user_id, config=runtime.domain_config)


@router.post("", response_model=OrderResponse, status_code=201)
async def post_place_order(
    payload: PlaceOrderInput,
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> OrderResponse:
    return await place_order(
        session,
        user_id=auth.user_id,
        confirmation_id=payload.confirmationId,
        confirm_high_value=payload.confirmHighValue,
        config=runtime.domain_config,
    )


@router.get("/{order_id}", response_model=OrderResponse)
async def get_order(
    order_id: str,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> OrderResponse:
    return await track_order(session, user_id=auth.user_id, order_id=order_id)


@router.post("/{order_id}/cancel", response_model=OrderResponse)
async def post_cancel_order(
    order_id: str,
    payload: CancelOrderInput | None = None,
    auth: AuthContext = Depends(require_auth),
    session: AsyncSession = Depends(get_db_session),
) -> OrderResponse:
    return await cancel_order(
        session,
        user_id=auth.user_id,
        order_id=order_id,
        reason=payload.reason if payload is not None else None,
    )
