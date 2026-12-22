import type { CanonicalAllergen, DietType, VegType } from '@twiggy/contracts';
import { normalizeAllergens } from './allergens.js';

const DIET_RANK: Record<DietType, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Tightens a dietary constraint: a chat/request restriction can only make
 * the user's profile diet stricter, never looser.
 */
export function tightenDiet(baseDiet: DietType, requestedDiet?: DietType | null): DietType {
  if (!requestedDiet) {
    return baseDiet;
  }
  return DIET_RANK[requestedDiet] >= DIET_RANK[baseDiet] ? requestedDiet : baseDiet;
}

/** Merge canonical profile allergens with additional user/chat allergen labels (strict union). */
export function mergeAllergens(
  baseAllergens: readonly CanonicalAllergen[],
  extraAllergens: readonly string[] = [],
): CanonicalAllergen[] {
  const normalizedExtra = extraAllergens.length > 0 ? normalizeAllergens(extraAllergens) : [];
  return [...new Set([...baseAllergens, ...normalizedExtra])].sort();
}

export interface DishDietShape {
  vegType: VegType;
  jainFriendly: boolean;
}

/** Enforce dietary compatibility in domain code. */
export function isDishAllowedForDiet(dish: DishDietShape, effectiveDiet: DietType): boolean {
  switch (effectiveDiet) {
    case 'jain':
      return dish.jainFriendly && dish.vegType === 'veg';
    case 'veg':
      return dish.vegType === 'veg';
    case 'eggetarian':
      return dish.vegType === 'veg' || dish.vegType === 'egg';
    case 'nonveg':
      return true;
  }
}

/** Return sorted list of conflicting allergens between a dish and user's restrictions. */
export function findAllergenConflicts(
  dishAllergens: readonly string[],
  effectiveAllergens: readonly CanonicalAllergen[],
): CanonicalAllergen[] {
  if (effectiveAllergens.length === 0 || dishAllergens.length === 0) {
    return [];
  }
  const restricted = new Set<string>(effectiveAllergens);
  const conflicts = new Set<CanonicalAllergen>();
  for (const allergen of dishAllergens) {
    if (restricted.has(allergen)) {
      conflicts.add(allergen as CanonicalAllergen);
    }
  }
  return [...conflicts].sort();
}
