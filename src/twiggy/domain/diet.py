from __future__ import annotations

from typing import Final

from twiggy.contracts.auth_profile import DietType
from twiggy.contracts.commerce import VegType
from twiggy.domain.allergens import CanonicalAllergen

_DIET_RANK: Final[dict[DietType, int]] = {
    "nonveg": 0,
    "eggetarian": 1,
    "veg": 2,
    "jain": 3,
}


def tighten_diet(base_diet: DietType, requested_diet: DietType | None) -> DietType:
    """Return the stricter of base_diet and requested_diet; never loosens profile restrictions."""
    if requested_diet is None:
        return base_diet
    return requested_diet if _DIET_RANK[requested_diet] >= _DIET_RANK[base_diet] else base_diet


def is_dish_allowed_for_diet(*, veg_type: VegType, jain_friendly: bool, diet: DietType) -> bool:
    """Verify whether a dish satisfies the user's effective dietary rule."""
    if diet == "jain":
        return veg_type == "veg" and jain_friendly
    if diet == "veg":
        return veg_type == "veg"
    if diet == "eggetarian":
        return veg_type in ("veg", "egg")
    return True


def find_allergen_conflicts(
    dish_allergens: list[str], user_allergens: list[CanonicalAllergen]
) -> list[CanonicalAllergen]:
    """Return overlapping canonical allergens between dish and user."""
    if not user_allergens or not dish_allergens:
        return []
    dish_set = set(dish_allergens)
    return [allergen for allergen in user_allergens if allergen in dish_set]
