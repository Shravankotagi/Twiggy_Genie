from __future__ import annotations

from typing import Literal

from pydantic import Field

from twiggy.config import CityName
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import CartView, GetMenuResponse, RestaurantSummary
from twiggy.contracts.health import CamelModel
from twiggy.domain.allergens import CanonicalAllergen

GroupSessionStatus = Literal["OPEN", "LOCKED", "CLOSED"]


class CreateGroupOrderRequest(CamelModel):
    title: str | None = Field(default=None, max_length=80)


class UpdateGroupOrderStatusRequest(CamelModel):
    status: GroupSessionStatus


class GroupOrderHostView(CamelModel):
    sessionId: str
    cartId: str
    title: str
    status: GroupSessionStatus
    expiresAt: str
    createdAt: str
    shareToken: str | None = None


class GroupActiveOrderResponse(CamelModel):
    session: GroupOrderHostView | None = None


class GroupGuestUpdateItemRequest(CamelModel):
    participantName: str = Field(min_length=1, max_length=40)
    dishId: str = Field(min_length=1, max_length=20)
    quantity: int = Field(ge=0, le=50)


class GroupOrderShareView(CamelModel):
    sessionId: str
    title: str
    status: GroupSessionStatus
    expiresAt: str
    city: CityName
    diet: DietType
    allergens: list[CanonicalAllergen]
    cart: CartView
    restaurants: list[RestaurantSummary]
    menu: GetMenuResponse | None = None
