from __future__ import annotations

from typing import Literal

from pydantic import Field

from twiggy.config import CityName
from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.health import CamelModel
from twiggy.domain.allergens import CanonicalAllergen

VegType = Literal["veg", "egg", "nonveg"]
OrderStatus = Literal[
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
]


class DishSummary(CamelModel):
    id: str
    restaurantId: str
    name: str
    vegType: VegType
    jainFriendly: bool
    spiceLevel: int = Field(ge=0, le=5)
    allergens: list[CanonicalAllergen]
    pricePaise: int = Field(gt=0)
    prepMinutes: int = Field(gt=0)
    rating: float


class RestaurantSummary(CamelModel):
    """Public restaurant representation intentionally omitting `description`."""

    id: str
    name: str
    city: CityName
    cuisine: str
    lat: float
    lng: float
    rating: float
    openHours: str
    isOpen: bool
    currentlyOpen: bool
    priceBand: int = Field(ge=1, le=4)
    etaMinutes: int = Field(gt=0)
    matchingDishes: list[DishSummary] | None = None


class SearchRestaurantsInput(CamelModel):
    query: str | None = Field(default=None, max_length=120)
    cuisine: str | None = Field(default=None, max_length=80)
    city: str | None = Field(default=None, max_length=80)
    veg: bool | None = None
    diet: DietType | None = None
    maxPriceRupees: float | None = Field(default=None, gt=0, le=100_000)
    minRating: float | None = Field(default=None, ge=0, le=5)
    maxEtaMinutes: int | None = Field(default=None, gt=0, le=240)
    includeClosed: bool = False
    cursor: int = Field(default=0, ge=0)
    limit: int = Field(default=20, ge=1, le=50)


class SearchRestaurantsResponse(CamelModel):
    restaurants: list[RestaurantSummary]
    total: int = Field(ge=0)
    nextCursor: int | None = None


class GetMenuInput(CamelModel):
    restaurantId: str = Field(min_length=1, max_length=20)
    query: str | None = Field(default=None, max_length=120)
    maxPriceRupees: float | None = Field(default=None, gt=0, le=100_000)
    maxSpiceLevel: int | None = Field(default=None, ge=0, le=5)
    minSpiceLevel: int | None = Field(default=None, ge=0, le=5)


class GetMenuResponse(CamelModel):
    restaurant: RestaurantSummary
    dishes: list[DishSummary]
    hiddenUnsafeCount: int = Field(ge=0)


class AddToCartInput(CamelModel):
    dishId: str = Field(min_length=1, max_length=20)
    quantity: int = Field(ge=0, le=50)
    overrideDiet: DietType | None = None
    overrideAllergens: list[str] | None = Field(default=None, max_length=20)
    maxTotalRupees: float | None = Field(default=None, gt=0, le=100_000)


class CartItemView(CamelModel):
    dishId: str
    name: str
    quantity: int = Field(gt=0)
    unitPricePaise: int = Field(gt=0)
    lineTotalPaise: int = Field(gt=0)
    prepMinutes: int = Field(gt=0)
    spiceLevel: int = Field(ge=0, le=5)
    addedByName: str | None = None


class CartView(CamelModel):
    cartId: str
    restaurantId: str | None
    restaurantName: str | None
    version: int = Field(ge=1)
    items: list[CartItemView]
    totalPaise: int = Field(ge=0)
    etaMinutes: int | None
    effectiveDiet: DietType
    effectiveAllergens: list[CanonicalAllergen]
    maxTotalPaise: int | None
    warnings: list[str]


class PreviewOrderResponse(CamelModel):
    confirmationId: str
    cartVersion: int = Field(ge=1)
    restaurantId: str
    restaurantName: str
    deliveryAddress: str
    items: list[CartItemView]
    totalPaise: int = Field(gt=0)
    etaMinutes: int = Field(gt=0)
    requiresHighValueConfirmation: bool
    expiresAt: str
    warnings: list[str]


class PlaceOrderInput(CamelModel):
    confirmationId: str
    confirmHighValue: bool = False


class OrderEventView(CamelModel):
    id: str
    status: OrderStatus
    note: str | None
    createdAt: str


class OrderItemSnapshotView(CamelModel):
    dishId: str
    name: str
    quantity: int = Field(gt=0)
    unitPricePaise: int = Field(gt=0)
    lineTotalPaise: int = Field(gt=0)


class OrderResponse(CamelModel):
    id: str
    userId: str
    restaurantId: str
    restaurantName: str
    confirmationId: str
    status: OrderStatus
    totalPaise: int = Field(gt=0)
    etaMinutes: int = Field(gt=0)
    deliveryAddress: str
    items: list[OrderItemSnapshotView]
    createdAt: str
    updatedAt: str
    events: list[OrderEventView]


class CancelOrderInput(CamelModel):
    reason: str | None = Field(default=None, max_length=200)


class ToolTraceEntryDto(CamelModel):
    toolCallId: str
    toolName: str
    args: dict[str, object]
    result: object | None = None
    error: str | None = None


class ChatMessageDto(CamelModel):
    id: str
    threadId: str
    role: Literal["user", "assistant"]
    content: str
    toolTrace: list[ToolTraceEntryDto] | None = None
    createdAt: str


class ChatThreadDto(CamelModel):
    id: str
    userId: str
    title: str
    pendingConfirmationId: str | None
    pendingHighValue: bool
    highValueConfirmed: bool
    createdAt: str
    updatedAt: str


class CreateChatThreadRequest(CamelModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)


class AppendChatTurnRequest(CamelModel):
    userMessage: str | None = Field(default=None, max_length=4000)
    assistantMessage: str | None = Field(default=None, max_length=8000)
    toolTrace: list[ToolTraceEntryDto] | None = None
    pendingConfirmationId: str | None = None
    pendingHighValue: bool | None = None
    highValueConfirmed: bool | None = None
    title: str | None = Field(default=None, min_length=1, max_length=120)
