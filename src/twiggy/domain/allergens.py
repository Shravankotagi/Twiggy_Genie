from __future__ import annotations

import re
from typing import Final, Literal

from twiggy.domain.errors import DomainError

CanonicalAllergen = Literal[
    "dairy",
    "gluten",
    "soy",
    "peanut",
    "tree_nut",
    "egg",
    "shellfish",
]

CANONICAL_ALLERGENS: Final[tuple[CanonicalAllergen, ...]] = (
    "dairy",
    "gluten",
    "soy",
    "peanut",
    "tree_nut",
    "egg",
    "shellfish",
)

_SYNONYM_MAP: Final[dict[str, tuple[CanonicalAllergen, ...]]] = {
    "dairy": ("dairy",),
    "dairy_products": ("dairy",),
    "milk": ("dairy",),
    "milk_products": ("dairy",),
    "lactose": ("dairy",),
    "cheese": ("dairy",),
    "paneer": ("dairy",),
    "ghee": ("dairy",),
    "butter": ("dairy",),
    "cream": ("dairy",),
    "curd": ("dairy",),
    "yogurt": ("dairy",),
    "gluten": ("gluten",),
    "wheat": ("gluten",),
    "maida": ("gluten",),
    "barley": ("gluten",),
    "rye": ("gluten",),
    "soy": ("soy",),
    "soya": ("soy",),
    "soy_sauce": ("soy",),
    "soya_sauce": ("soy",),
    "soybean": ("soy",),
    "soybeans": ("soy",),
    "soyabean": ("soy",),
    "soyabeans": ("soy",),
    "soymilk": ("soy",),
    "peanut": ("peanut",),
    "peanuts": ("peanut",),
    "peanut_allergy": ("peanut",),
    "peanut_butter": ("peanut",),
    "groundnut": ("peanut",),
    "groundnuts": ("peanut",),
    "tree_nut": ("tree_nut",),
    "tree_nuts": ("tree_nut",),
    "treenut": ("tree_nut",),
    "treenuts": ("tree_nut",),
    "kaju": ("tree_nut",),
    "cashew": ("tree_nut",),
    "cashews": ("tree_nut",),
    "almond": ("tree_nut",),
    "almonds": ("tree_nut",),
    "badam": ("tree_nut",),
    "walnut": ("tree_nut",),
    "walnuts": ("tree_nut",),
    "pistachio": ("tree_nut",),
    "pistachios": ("tree_nut",),
    "pista": ("tree_nut",),
    "hazelnut": ("tree_nut",),
    "hazelnuts": ("tree_nut",),
    "pecan": ("tree_nut",),
    "pecans": ("tree_nut",),
    "macadamia": ("tree_nut",),
    "dry_fruit": ("tree_nut",),
    "dry_fruits": ("tree_nut",),
    "dryfruit": ("tree_nut",),
    "dryfruits": ("tree_nut",),
    "nut": ("peanut", "tree_nut"),
    "nuts": ("peanut", "tree_nut"),
    "egg": ("egg",),
    "eggs": ("egg",),
    "mayo": ("egg",),
    "mayonnaise": ("egg",),
    "shellfish": ("shellfish",),
    "crustacean": ("shellfish",),
    "crustaceans": ("shellfish",),
    "prawn": ("shellfish",),
    "prawns": ("shellfish",),
    "prawn_curry": ("shellfish",),
    "shrimp": ("shellfish",),
    "crab": ("shellfish",),
    "lobster": ("shellfish",),
    "oyster": ("shellfish",),
    "mussel": ("shellfish",),
    "seafood": ("shellfish",),
}


def normalize_allergens(raw_items: list[str]) -> list[CanonicalAllergen]:
    """Expand allergen synonyms strictly; reject unknown allergens with VALIDATION_ERROR."""
    seen: list[CanonicalAllergen] = []
    for raw in raw_items:
        key = re.sub(r"_+", "_", raw.strip().lower().replace("-", "_").replace(" ", "_")).strip("_")
        mapped = _SYNONYM_MAP.get(key)
        if not mapped:
            raise DomainError(
                "VALIDATION_ERROR",
                f"Unsupported allergen: {raw!r}. Valid allergens: {', '.join(CANONICAL_ALLERGENS)}",
                400,
            )
        for item in mapped:
            if item not in seen:
                seen.append(item)
    return seen
