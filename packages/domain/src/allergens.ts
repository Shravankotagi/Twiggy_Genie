import type { CanonicalAllergen } from '@twiggy/contracts';
import { DomainError } from './errors.js';

const ALLERGEN_SYNONYMS: Record<string, readonly CanonicalAllergen[]> = {
  dairy: ['dairy'],
  milk: ['dairy'],
  lactose: ['dairy'],
  cheese: ['dairy'],
  butter: ['dairy'],
  ghee: ['dairy'],
  paneer: ['dairy'],
  cream: ['dairy'],
  gluten: ['gluten'],
  wheat: ['gluten'],
  soy: ['soy'],
  soya: ['soy'],
  peanut: ['peanut'],
  peanuts: ['peanut'],
  groundnut: ['peanut'],
  groundnuts: ['peanut'],
  tree_nut: ['tree_nut'],
  tree_nuts: ['tree_nut'],
  'tree nut': ['tree_nut'],
  'tree nuts': ['tree_nut'],
  almond: ['tree_nut'],
  almonds: ['tree_nut'],
  cashew: ['tree_nut'],
  cashews: ['tree_nut'],
  walnut: ['tree_nut'],
  walnuts: ['tree_nut'],
  pistachio: ['tree_nut'],
  pistachios: ['tree_nut'],
  nuts: ['peanut', 'tree_nut'],
  nut: ['peanut', 'tree_nut'],
  egg: ['egg'],
  eggs: ['egg'],
  shellfish: ['shellfish'],
  prawn: ['shellfish'],
  prawns: ['shellfish'],
  shrimp: ['shellfish'],
  crab: ['shellfish'],
  lobster: ['shellfish'],
  seafood: ['shellfish'],
};

/**
 * Expands user-supplied allergen labels/synonyms (e.g. "nuts" -> ["peanut", "tree_nut"])
 * into deduplicated canonical allergens. Rejects unknown labels instead of silently ignoring them.
 */
export function normalizeAllergens(rawAllergens: readonly string[]): CanonicalAllergen[] {
  const result = new Set<CanonicalAllergen>();
  for (const raw of rawAllergens) {
    const key = raw.trim().toLowerCase().replace(/-/g, '_');
    if (!key) {
      continue;
    }
    const mapped = ALLERGEN_SYNONYMS[key];
    if (!mapped) {
      throw new DomainError('VALIDATION_ERROR', `Unsupported allergen: ${raw}`, 400, {
        allergen: raw,
      });
    }
    for (const canonical of mapped) {
      result.add(canonical);
    }
  }
  return [...result].sort();
}
