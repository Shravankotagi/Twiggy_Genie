from __future__ import annotations

from twiggy.agent.prompt import build_genie_system_prompt
from twiggy.contracts.auth_profile import ProfileResponse
from twiggy.contracts.commerce import CartItemView, CartView


def _profile() -> ProfileResponse:
    return ProfileResponse(
        userId="u-1",
        city="Bengaluru",
        address="Indiranagar, Bengaluru",
        lat=12.9716,
        lng=77.5946,
        diet="veg",
        allergens=["peanut"],
        defaultBudgetPaise=50000,
        updatedAt="2026-12-25T10:00:00+00:00",
    )


def test_prompt_never_offers_to_exceed_active_max_total_cap() -> None:
    prompt = build_genie_system_prompt(profile=_profile())
    assert "Never offer to exceed an active `maxTotalRupees` cap." in prompt


def test_prompt_injects_current_basket_with_active_cap() -> None:
    cart = CartView(
        cartId="cart-1",
        restaurantId="R001",
        restaurantName="Test Kitchen",
        version=2,
        items=[
            CartItemView(
                dishId="D0001",
                name="Masala Dosa",
                quantity=1,
                unitPricePaise=12000,
                lineTotalPaise=12000,
                prepMinutes=15,
                spiceLevel=3,
            )
        ],
        totalPaise=12000,
        etaMinutes=25,
        effectiveDiet="veg",
        effectiveAllergens=["peanut"],
        maxTotalPaise=30000,
        warnings=[],
    )
    prompt = build_genie_system_prompt(profile=_profile(), current_cart=cart)
    assert "CURRENT BASKET" in prompt
    assert "dishId=D0001" in prompt
    assert "active_cap=₹300" in prompt
