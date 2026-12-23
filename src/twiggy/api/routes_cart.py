from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from twiggy.api.deps import AppRuntime, get_db_session, get_runtime, require_auth
from twiggy.contracts.commerce import AddToCartInput, CartView
from twiggy.domain.auth import AuthContext
from twiggy.domain.cart_service import add_to_cart, clear_cart, view_cart

router = APIRouter(prefix="/api/cart", tags=["cart"])


@router.get("", response_model=CartView)
async def get_cart(
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> CartView:
    return await view_cart(session, user_id=auth.user_id, config=runtime.domain_config)


@router.post("/items", response_model=CartView)
async def upsert_cart_item(
    payload: AddToCartInput,
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> CartView:
    return await add_to_cart(
        session, user_id=auth.user_id, params=payload, config=runtime.domain_config
    )


@router.delete("", response_model=CartView)
async def delete_cart(
    auth: AuthContext = Depends(require_auth),
    runtime: AppRuntime = Depends(get_runtime),
    session: AsyncSession = Depends(get_db_session),
) -> CartView:
    return await clear_cart(session, user_id=auth.user_id, config=runtime.domain_config)
