from __future__ import annotations

import json
from typing import Annotated, cast

from mcp.server.mcpserver import MCPServer
from mcp.types import CallToolResult, TextContent
from pydantic import Field

from twiggy.api.deps import AppRuntime
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import (
    AddToCartInput,
    CartView,
    GetMenuInput,
    GetMenuResponse,
    OrderResponse,
    PreviewOrderResponse,
    SearchRestaurantsInput,
    SearchRestaurantsResponse,
)
from twiggy.domain.cart_service import add_to_cart, view_cart
from twiggy.domain.catalog_service import get_menu, search_restaurants
from twiggy.domain.errors import DomainError
from twiggy.domain.order_service import cancel_order, place_order, preview_order, track_order
from twiggy.mcp.auth import get_current_mcp_user_id


def _tool_error(err: DomainError) -> CallToolResult:
    payload: dict[str, object] = {
        "error": {
            "code": err.code,
            "message": err.message,
            **({"details": err.details} if err.details is not None else {}),
        }
    }
    return CallToolResult(
        isError=True,
        content=[TextContent(type="text", text=json.dumps(payload, ensure_ascii=False))],
    )


def build_twiggy_mcp_server(runtime: AppRuntime) -> MCPServer[None]:
    """Create the stateless official Python MCPServer exposing all 8 Twiggy tools."""
    mcp: MCPServer[None] = MCPServer(
        name="twiggy-genie-mcp",
        version="0.2.0",
        instructions=(
            "Twiggy Genie food ordering server. Diet, allergen, closed-restaurant, "
            "and budget guardrails are enforced server-side. Always run preview_order and "
            "get explicit human confirmation (and a second confirmation above ₹2,000) "
            "before calling place_order."
        ),
    )

    @mcp.tool(name="search_restaurants", structured_output=True)
    async def tool_search_restaurants(
        query: Annotated[str | None, Field(max_length=120)] = None,
        cuisine: Annotated[str | None, Field(max_length=80)] = None,
        city: Annotated[str | None, Field(max_length=80)] = None,
        veg: bool | None = None,
        diet: DietType | None = None,
        maxPriceRupees: Annotated[float | None, Field(gt=0, le=100_000)] = None,
        minRating: Annotated[float | None, Field(ge=0, le=5)] = None,
        maxEtaMinutes: Annotated[int | None, Field(gt=0, le=240)] = None,
        includeClosed: bool = False,
        cursor: Annotated[int, Field(ge=0)] = 0,
        limit: Annotated[int, Field(ge=1, le=50)] = 20,
    ) -> SearchRestaurantsResponse:
        """Search open restaurants filtered automatically for diet, allergens, price, and ETA."""
        user_id = get_current_mcp_user_id()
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
        try:
            async with runtime.session_factory() as session:
                return await search_restaurants(
                    session, user_id=user_id, params=params, config=runtime.domain_config
                )
        except DomainError as err:
            return cast(SearchRestaurantsResponse, _tool_error(err))

    @mcp.tool(name="get_menu", structured_output=True)
    async def tool_get_menu(
        restaurantId: Annotated[str, Field(min_length=1, max_length=20)],
        query: Annotated[str | None, Field(max_length=120)] = None,
        maxPriceRupees: Annotated[float | None, Field(gt=0, le=100_000)] = None,
        maxSpiceLevel: Annotated[int | None, Field(ge=0, le=5)] = None,
        minSpiceLevel: Annotated[int | None, Field(ge=0, le=5)] = None,
    ) -> GetMenuResponse:
        """Fetch safe menu dishes (filtered for diet & allergens) for one restaurant."""
        user_id = get_current_mcp_user_id()
        params = GetMenuInput(
            restaurantId=restaurantId,
            query=query,
            maxPriceRupees=maxPriceRupees,
            maxSpiceLevel=maxSpiceLevel,
            minSpiceLevel=minSpiceLevel,
        )
        try:
            async with runtime.session_factory() as session:
                return await get_menu(
                    session, user_id=user_id, params=params, config=runtime.domain_config
                )
        except DomainError as err:
            return cast(GetMenuResponse, _tool_error(err))

    @mcp.tool(name="add_to_cart", structured_output=True)
    async def tool_add_to_cart(
        dishId: Annotated[str, Field(min_length=1, max_length=20)],
        quantity: Annotated[int, Field(ge=0, le=50)],
        overrideDiet: DietType | None = None,
        overrideAllergens: Annotated[list[str] | None, Field(max_length=20)] = None,
        maxTotalRupees: Annotated[float | None, Field(gt=0, le=100_000)] = None,
    ) -> CartView:
        """Add, update, or remove (quantity=0) a dish in cart with safety & budget checks."""
        user_id = get_current_mcp_user_id()
        params = AddToCartInput(
            dishId=dishId,
            quantity=quantity,
            overrideDiet=overrideDiet,
            overrideAllergens=overrideAllergens,
            maxTotalRupees=maxTotalRupees,
        )
        try:
            async with runtime.session_factory() as session:
                return await add_to_cart(
                    session, user_id=user_id, params=params, config=runtime.domain_config
                )
        except DomainError as err:
            return cast(CartView, _tool_error(err))

    @mcp.tool(name="view_cart", structured_output=True)
    async def tool_view_cart() -> CartView:
        """View current cart items, total in paise, ETA, and active budget warnings."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                return await view_cart(session, user_id=user_id, config=runtime.domain_config)
        except DomainError as err:
            return cast(CartView, _tool_error(err))

    @mcp.tool(name="preview_order", structured_output=True)
    async def tool_preview_order() -> PreviewOrderResponse:
        """Validate cart & return a single-use confirmationId. Wait for human yes first."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                return await preview_order(session, user_id=user_id, config=runtime.domain_config)
        except DomainError as err:
            return cast(PreviewOrderResponse, _tool_error(err))

    @mcp.tool(name="place_order", structured_output=True)
    async def tool_place_order(
        confirmationId: str,
        confirmHighValue: bool = False,
    ) -> OrderResponse:
        """Place the order after explicit human yes (and second yes if > ₹2,000)."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                return await place_order(
                    session,
                    user_id=user_id,
                    confirmation_id=confirmationId,
                    confirm_high_value=confirmHighValue,
                    config=runtime.domain_config,
                )
        except DomainError as err:
            return cast(OrderResponse, _tool_error(err))

    @mcp.tool(name="track_order", structured_output=True)
    async def tool_track_order(orderId: str) -> OrderResponse:
        """Track status and event timeline for an order belonging to the user."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                return await track_order(session, user_id=user_id, order_id=orderId)
        except DomainError as err:
            return cast(OrderResponse, _tool_error(err))

    @mcp.tool(name="cancel_order", structured_output=True)
    async def tool_cancel_order(
        orderId: str,
        reason: Annotated[str | None, Field(max_length=200)] = None,
    ) -> OrderResponse:
        """Cancel an order belonging to the user if still in PLACED or ACCEPTED status."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                return await cancel_order(session, user_id=user_id, order_id=orderId, reason=reason)
        except DomainError as err:
            return cast(OrderResponse, _tool_error(err))

    return mcp
