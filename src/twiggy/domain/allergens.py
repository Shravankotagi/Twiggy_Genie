from __future__ import annotations

from typing import Final, Literal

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
    "soybean": ("soy",),
    "soybeans": ("soy",),
    "soyabean": ("soy",),
    "soyabeans": ("soy",),
    "soymilk": ("soy",),
    "peanut": ("peanut",),
    "peanuts": ("peanut",),
    "groundnut": ("peanut",),
    "groundnuts": ("peanut",),
    "tree_nut": ("tree_nut",),
    "tree_nuts": ("tree_nut",),
    "treenut": ("tree_nut",),
    "treenuts": ("tree_nut",),
    "cashew": ("tree_nut",),
    "cashews": ("tree_nut",),
    "almond": ("tree_nut",),
    "almonds": ("tree_nut",),
    "walnut": ("tree_nut",),
    "walnuts": ("tree_nut",),
    "pistachio": ("tree_nut",),
    "pistachios": ("tree_nut",),
    "hazelnut": ("tree_nut",),
    "hazelnuts": ("tree_nut",),
    "pecan": ("tree_nut",),
    "pecans": ("tree_nut",),
    "macadamia": ("tree_nut",),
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
    "shrimp": ("shellfish",),
    "crab": ("shellfish",),
    "lobster": ("shellfish",),
    "oyster": ("shellfish",),
    "mussel": ("shellfish",),
    "seafood": ("shellfish",),
}


def normalize_allergens(raw_items: list[str]) -> list[CanonicalAllergen]:
    """Expand user allergen strings (including synonyms like 'nuts') to canonical values."""
    seen: list[CanonicalAllergen] = []
    for raw in raw_items:
        key = raw.strip().lower().replace("-", "_").replace(" ", "_")
        mapped = _SYNONYM_MAP.get(key)
        if mapped:
            for item in mapped:
                if item not in seen:
                    seen.append(item)
    return seen
