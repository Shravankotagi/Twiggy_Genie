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
    "milk": ("dairy",),
    "lactose": ("dairy",),
    "cheese": ("dairy",),
    "paneer": ("dairy",),
    "ghee": ("dairy",),
    "butter": ("dairy",),
    "gluten": ("gluten",),
    "wheat": ("gluten",),
    "maida": ("gluten",),
    "soy": ("soy",),
    "soya": ("soy",),
    "soybean": ("soy",),
    "peanut": ("peanut",),
    "peanuts": ("peanut",),
    "groundnut": ("peanut",),
    "groundnuts": ("peanut",),
    "tree_nut": ("tree_nut",),
    "tree_nuts": ("tree_nut",),
    "treenut": ("tree_nut",),
    "treenuts": ("tree_nut",),
    "cashew": ("tree_nut",),
    "almond": ("tree_nut",),
    "walnut": ("tree_nut",),
    "pistachio": ("tree_nut",),
    "nut": ("peanut", "tree_nut"),
    "nuts": ("peanut", "tree_nut"),
    "egg": ("egg",),
    "eggs": ("egg",),
    "shellfish": ("shellfish",),
    "prawn": ("shellfish",),
    "prawns": ("shellfish",),
    "shrimp": ("shellfish",),
    "crab": ("shellfish",),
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
