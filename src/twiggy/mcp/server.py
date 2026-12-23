from __future__ import annotations

import json
from typing import Annotated

from mcp.server.mcpserver import MCPServer
from mcp.types import CallToolResult, TextContent
from pydantic import Field

from twiggy.api.deps import AppRuntime
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import AddToCartInput, GetMenuInput, SearchRestaurantsInput
from twiggy.domain.cart_service import add_to_cart, view_cart
from twiggy.domain.catalog_service import get_menu, search_restaurants
from twiggy.domain.errors import DomainError
from twiggy.domain.order_service import cancel_order, place_order, preview_order, track_order
from twiggy.mcp.auth import get_current_mcp_user_id


def _tool_success(payload: dict[str, object]) -> CallToolResult:
    return CallToolResult(
        isError=False,
        content=[TextContent(type="text", text=json.dumps(payload))],
        structuredContent=payload,
    )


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
        content=[TextContent(type="text", text=json.dumps(payload))],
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

    @mcp.tool(name="search_restaurants")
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
    ) -> CallToolResult:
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
                res = await search_restaurants(
                    session, user_id=user_id, params=params, config=runtime.domain_config
                )
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="get_menu")
    async def tool_get_menu(
        restaurantId: Annotated[str, Field(min_length=1, max_length=20)],
        query: Annotated[str | None, Field(max_length=120)] = None,
        maxPriceRupees: Annotated[float | None, Field(gt=0, le=100_000)] = None,
        maxSpiceLevel: Annotated[int | None, Field(ge=0, le=5)] = None,
        minSpiceLevel: Annotated[int | None, Field(ge=0, le=5)] = None,
    ) -> CallToolResult:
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
                res = await get_menu(
                    session, user_id=user_id, params=params, config=runtime.domain_config
                )
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="add_to_cart")
    async def tool_add_to_cart(
        dishId: Annotated[str, Field(min_length=1, max_length=20)],
        quantity: Annotated[int, Field(ge=0, le=50)],
        overrideDiet: DietType | None = None,
        overrideAllergens: Annotated[list[str] | None, Field(max_length=20)] = None,
        maxTotalRupees: Annotated[float | None, Field(gt=0, le=100_000)] = None,
    ) -> CallToolResult:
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
                res = await add_to_cart(
                    session, user_id=user_id, params=params, config=runtime.domain_config
                )
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="view_cart")
    async def tool_view_cart() -> CallToolResult:
        """View current cart items, total in paise, ETA, and active budget warnings."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                res = await view_cart(session, user_id=user_id, config=runtime.domain_config)
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="preview_order")
    async def tool_preview_order() -> CallToolResult:
        """Validate cart & return a single-use confirmationId. Wait for human yes first."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                res = await preview_order(session, user_id=user_id, config=runtime.domain_config)
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="place_order")
    async def tool_place_order(
        confirmationId: str,
        confirmHighValue: bool = False,
    ) -> CallToolResult:
        """Place the order after explicit human yes (and second yes if > ₹2,000)."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                res = await place_order(
                    session,
                    user_id=user_id,
                    confirmation_id=confirmationId,
                    confirm_high_value=confirmHighValue,
                    config=runtime.domain_config,
                )
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="track_order")
    async def tool_track_order(orderId: str) -> CallToolResult:
        """Track status and event timeline for an order belonging to the user."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                res = await track_order(session, user_id=user_id, order_id=orderId)
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    @mcp.tool(name="cancel_order")
    async def tool_cancel_order(
        orderId: str,
        reason: Annotated[str | None, Field(max_length=200)] = None,
    ) -> CallToolResult:
        """Cancel an order belonging to the user if still in PLACED or ACCEPTED status."""
        user_id = get_current_mcp_user_id()
        try:
            async with runtime.session_factory() as session:
                res = await cancel_order(session, user_id=user_id, order_id=orderId, reason=reason)
            return _tool_success(res.model_dump())
        except DomainError as err:
            return _tool_error(err)

    return mcp
