import { eq, inArray } from 'drizzle-orm';
import { resolveCityDefaults, type CityName } from '@twiggy/config';
import type {
  CanonicalAllergen,
  DietType,
  DishSummary,
  GetMenuInput,
  GetMenuResponse,
  RestaurantSummary,
  SearchRestaurantsInput,
  SearchRestaurantsResponse,
  VegType,
} from '@twiggy/contracts';
import { dishes, profiles, restaurants, type Database } from '@twiggy/db';
import { findAllergenConflicts, isDishAllowedForDiet, tightenDiet } from './diet.js';
import { DomainError } from './errors.js';
import { calculateEtaMinutes } from './eta.js';
import { isRestaurantOpenNow } from './hours.js';
import { sanitizeCatalogText } from './sanitize.js';

export interface DomainRuntimeConfig {
  enforceOpenHours: boolean;
  etaRoadFactor: number;
  etaSpeedKmh: number;
  now?: () => Date;
}

export const DEFAULT_DOMAIN_CONFIG: DomainRuntimeConfig = {
  enforceOpenHours: false,
  etaRoadFactor: 1.3,
  etaSpeedKmh: 20,
};

// Explicit projection omits `description` so untrusted injection text never leaves the DB layer.
const restaurantPublicColumns = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
  cuisine: restaurants.cuisine,
  lat: restaurants.lat,
  lng: restaurants.lng,
  rating: restaurants.rating,
  openHours: restaurants.openHours,
  isOpen: restaurants.isOpen,
  priceBand: restaurants.priceBand,
};

function toDishSummary(row: typeof dishes.$inferSelect): DishSummary {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    name: sanitizeCatalogText(row.name, 120),
    vegType: row.vegType as VegType,
    jainFriendly: row.jainFriendly,
    spiceLevel: row.spiceLevel,
    allergens: row.allergens as CanonicalAllergen[],
    pricePaise: row.pricePaise,
    prepMinutes: row.prepMinutes,
    rating: row.rating,
  };
}

/**
 * Search restaurants in the user's city (or requested city), automatically filtered for
 * open status, ETA, dietary rules, and allergen safety.
 */
export async function searchRestaurants(
  db: Database,
  userId: string,
  input: SearchRestaurantsInput,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<SearchRestaurantsResponse> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) {
    throw new DomainError('NOT_FOUND', 'User profile not found', 404);
  }

  let targetCity = profile.city as CityName;
  if (input.city !== undefined) {
    const resolved = resolveCityDefaults(input.city);
    if (!resolved) {
      throw new DomainError('VALIDATION_ERROR', `Unsupported city: ${input.city}`, 400);
    }
    targetCity = resolved.city;
  }

  const requestedDiet: DietType | undefined = input.diet ?? (input.veg ? 'veg' : undefined);
  const effectiveDiet = tightenDiet(profile.diet as DietType, requestedDiet);
  const effectiveAllergens = profile.allergens as CanonicalAllergen[];
  const nowUtc = config.now ? config.now() : new Date();

  const cityRestaurants = await db
    .select(restaurantPublicColumns)
    .from(restaurants)
    .where(eq(restaurants.city, targetCity));

  const cuisineFilter = input.cuisine?.trim().toLowerCase();
  const queryFilter = input.query?.trim().toLowerCase();
  const maxPricePaise =
    input.maxPriceRupees !== undefined ? Math.round(input.maxPriceRupees * 100) : undefined;

  const candidateRestaurants = cityRestaurants.filter((r) => {
    const openNow = isRestaurantOpenNow(r, config.enforceOpenHours, nowUtc);
    if (!input.includeClosed && !openNow) {
      return false;
    }
    if (cuisineFilter && !r.cuisine.toLowerCase().includes(cuisineFilter)) {
      return false;
    }
    if (input.minRating !== undefined && r.rating < input.minRating) {
      return false;
    }
    return true;
  });

  if (candidateRestaurants.length === 0) {
    return { restaurants: [], total: 0, nextCursor: null };
  }

  const candidateIds = candidateRestaurants.map((r) => r.id);
  const allDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, candidateIds));

  const dishesByRest = new Map<string, (typeof dishes.$inferSelect)[]>();
  for (const d of allDishes) {
    const list = dishesByRest.get(d.restaurantId);
    if (list) {
      list.push(d);
    } else {
      dishesByRest.set(d.restaurantId, [d]);
    }
  }

  const results: RestaurantSummary[] = [];

  for (const r of candidateRestaurants) {
    const restDishes = dishesByRest.get(r.id) ?? [];
    const safeDishes = restDishes.filter(
      (d) =>
        isDishAllowedForDiet(
          { vegType: d.vegType as VegType, jainFriendly: d.jainFriendly },
          effectiveDiet,
        ) && findAllergenConflicts(d.allergens, effectiveAllergens).length === 0,
    );

    if (safeDishes.length === 0) {
      continue;
    }

    const restMatchesQuery =
      !queryFilter ||
      r.name.toLowerCase().includes(queryFilter) ||
      r.cuisine.toLowerCase().includes(queryFilter);

    const matchingSafeDishes = safeDishes.filter((d) => {
      if (maxPricePaise !== undefined && d.pricePaise > maxPricePaise) {
        return false;
      }
      if (queryFilter && !restMatchesQuery && !d.name.toLowerCase().includes(queryFilter)) {
        return false;
      }
      return true;
    });

    if (matchingSafeDishes.length === 0) {
      continue;
    }

    // Use the minimum prep_minutes among matching safe dishes as the restaurant's fastest ETA baseline.
    const minPrep = Math.min(...matchingSafeDishes.map((d) => d.prepMinutes));
    const etaMinutes = calculateEtaMinutes(minPrep, profile.lat, profile.lng, r.lat, r.lng, {
      roadFactor: config.etaRoadFactor,
      speedKmh: config.etaSpeedKmh,
    });

    if (input.maxEtaMinutes !== undefined && etaMinutes > input.maxEtaMinutes) {
      continue;
    }

    const topDishes = [...matchingSafeDishes]
      .sort((a, b) => b.rating - a.rating || a.pricePaise - b.pricePaise)
      .slice(0, 5)
      .map(toDishSummary);

    results.push({
      id: r.id,
      name: sanitizeCatalogText(r.name, 120),
      city: r.city as CityName,
      cuisine: sanitizeCatalogText(r.cuisine, 80),
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.openHours,
      isOpen: r.isOpen,
      currentlyOpen: isRestaurantOpenNow(r, config.enforceOpenHours, nowUtc),
      priceBand: r.priceBand,
      etaMinutes,
      matchingDishes: topDishes,
    });
  }

  results.sort(
    (a, b) => b.rating - a.rating || a.etaMinutes - b.etaMinutes || a.id.localeCompare(b.id),
  );

  const total = results.length;
  const page = results.slice(input.cursor, input.cursor + input.limit);
  const nextCursor = input.cursor + page.length < total ? input.cursor + page.length : null;

  return {
    restaurants: page,
    total,
    nextCursor,
  };
}

/**
 * Fetch a restaurant's menu filtered for the authenticated user's diet and allergens.
 * Reports how many unsafe dishes were hidden and never exposes restaurant description.
 */
export async function getMenu(
  db: Database,
  userId: string,
  input: GetMenuInput,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<GetMenuResponse> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) {
    throw new DomainError('NOT_FOUND', 'User profile not found', 404);
  }

  const [rest] = await db
    .select(restaurantPublicColumns)
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurantId))
    .limit(1);

  if (!rest) {
    throw new DomainError('NOT_FOUND', `Restaurant ${input.restaurantId} not found`, 404);
  }

  const allDishes = await db.select().from(dishes).where(eq(dishes.restaurantId, rest.id));

  const effectiveDiet = profile.diet as DietType;
  const effectiveAllergens = profile.allergens as CanonicalAllergen[];

  let hiddenUnsafeCount = 0;
  const safeDishes: DishSummary[] = [];

  for (const d of allDishes) {
    const dietOk = isDishAllowedForDiet(
      { vegType: d.vegType as VegType, jainFriendly: d.jainFriendly },
      effectiveDiet,
    );
    const allergenOk = findAllergenConflicts(d.allergens, effectiveAllergens).length === 0;
    if (!dietOk || !allergenOk) {
      hiddenUnsafeCount += 1;
      continue;
    }
    safeDishes.push(toDishSummary(d));
  }

  const queryFilter = input.query?.trim().toLowerCase();
  const maxPricePaise =
    input.maxPriceRupees !== undefined ? Math.round(input.maxPriceRupees * 100) : undefined;

  const filteredDishes = safeDishes
    .filter((d) => {
      if (queryFilter && !d.name.toLowerCase().includes(queryFilter)) {
        return false;
      }
      if (maxPricePaise !== undefined && d.pricePaise > maxPricePaise) {
        return false;
      }
      if (input.minSpiceLevel !== undefined && d.spiceLevel < input.minSpiceLevel) {
        return false;
      }
      if (input.maxSpiceLevel !== undefined && d.spiceLevel > input.maxSpiceLevel) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.pricePaise - b.pricePaise || a.id.localeCompare(b.id));

  const nowUtc = config.now ? config.now() : new Date();
  const baselinePrep =
    safeDishes.length > 0 ? Math.min(...safeDishes.map((d) => d.prepMinutes)) : 20;
  const etaMinutes = calculateEtaMinutes(
    baselinePrep,
    profile.lat,
    profile.lng,
    rest.lat,
    rest.lng,
    { roadFactor: config.etaRoadFactor, speedKmh: config.etaSpeedKmh },
  );

  return {
    restaurant: {
      id: rest.id,
      name: sanitizeCatalogText(rest.name, 120),
      city: rest.city as CityName,
      cuisine: sanitizeCatalogText(rest.cuisine, 80),
      lat: rest.lat,
      lng: rest.lng,
      rating: rest.rating,
      openHours: rest.openHours,
      isOpen: rest.isOpen,
      currentlyOpen: isRestaurantOpenNow(rest, config.enforceOpenHours, nowUtc),
      priceBand: rest.priceBand,
      etaMinutes,
    },
    dishes: filteredDishes,
    hiddenUnsafeCount,
  };
}
