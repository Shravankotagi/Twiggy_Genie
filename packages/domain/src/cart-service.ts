import { and, asc, eq, sql } from 'drizzle-orm';
import type {
  AddToCartInput,
  CanonicalAllergen,
  CartItemView,
  CartView,
  DietType,
  VegType,
} from '@twiggy/contracts';
import { cartItems, carts, dishes, profiles, restaurants, type Database } from '@twiggy/db';
import { DEFAULT_DOMAIN_CONFIG, type DomainRuntimeConfig } from './catalog-service.js';
import {
  findAllergenConflicts,
  isDishAllowedForDiet,
  mergeAllergens,
  tightenDiet,
} from './diet.js';
import { DomainError } from './errors.js';
import { calculateEtaMinutes } from './eta.js';
import { isRestaurantOpenNow } from './hours.js';
import { sanitizeCatalogText } from './sanitize.js';

type DbExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;

export async function getOrCreateCartRow(
  db: DbExecutor,
  userId: string,
): Promise<typeof carts.$inferSelect> {
  await db
    .insert(carts)
    .values({ userId, version: 1, overrideAllergens: [] })
    .onConflictDoNothing({ target: carts.userId });

  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (!cart) {
    throw new Error('Failed to load or initialize user cart');
  }
  return cart;
}

export async function buildCartView(
  db: DbExecutor,
  userId: string,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<CartView> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) {
    throw new DomainError('NOT_FOUND', 'User profile not found', 404);
  }

  const cart = await getOrCreateCartRow(db, userId);

  const joinedItems = await db
    .select({
      dishId: dishes.id,
      name: dishes.name,
      quantity: cartItems.quantity,
      pricePaise: dishes.pricePaise,
      prepMinutes: dishes.prepMinutes,
      spiceLevel: dishes.spiceLevel,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(dishes.id));

  const effectiveDiet = tightenDiet(profile.diet as DietType, cart.overrideDiet as DietType | null);
  const effectiveAllergens = mergeAllergens(
    profile.allergens as CanonicalAllergen[],
    cart.overrideAllergens,
  );

  const warnings: string[] = [];
  let restaurantName: string | null = null;
  let etaMinutes: number | null = null;
  const nowUtc = config.now ? config.now() : new Date();

  if (cart.restaurantId && joinedItems.length > 0) {
    const [rest] = await db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        lat: restaurants.lat,
        lng: restaurants.lng,
        isOpen: restaurants.isOpen,
        openHours: restaurants.openHours,
      })
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .limit(1);

    if (rest) {
      restaurantName = sanitizeCatalogText(rest.name, 120);
      const maxPrep = Math.max(...joinedItems.map((i) => i.prepMinutes));
      etaMinutes = calculateEtaMinutes(maxPrep, profile.lat, profile.lng, rest.lat, rest.lng, {
        roadFactor: config.etaRoadFactor,
        speedKmh: config.etaSpeedKmh,
      });

      if (!isRestaurantOpenNow(rest, config.enforceOpenHours, nowUtc)) {
        warnings.push(`${restaurantName} is currently closed and cannot accept orders.`);
      }
    }
  }

  let totalPaise = 0;
  const itemViews: CartItemView[] = joinedItems.map((row) => {
    const lineTotalPaise = row.pricePaise * row.quantity;
    totalPaise += lineTotalPaise;
    const itemName = sanitizeCatalogText(row.name, 120);

    if (
      !isDishAllowedForDiet(
        { vegType: row.vegType as VegType, jainFriendly: row.jainFriendly },
        effectiveDiet,
      )
    ) {
      warnings.push(`${itemName} conflicts with your ${effectiveDiet} diet.`);
    }
    const conflicts = findAllergenConflicts(row.allergens, effectiveAllergens);
    if (conflicts.length > 0) {
      warnings.push(`${itemName} contains restricted allergen(s): ${conflicts.join(', ')}.`);
    }

    return {
      dishId: row.dishId,
      name: itemName,
      quantity: row.quantity,
      unitPricePaise: row.pricePaise,
      lineTotalPaise,
      prepMinutes: row.prepMinutes,
      spiceLevel: row.spiceLevel,
    };
  });

  if (profile.defaultBudgetPaise !== null && totalPaise > profile.defaultBudgetPaise) {
    warnings.push(
      `Cart total ₹${(totalPaise / 100).toFixed(0)} exceeds your default budget of ₹${(profile.defaultBudgetPaise / 100).toFixed(0)}.`,
    );
  }
  if (totalPaise > 200_000) {
    warnings.push('Cart total is above ₹2,000 and will require a second explicit confirmation.');
  }

  return {
    cartId: cart.id,
    restaurantId: joinedItems.length > 0 ? cart.restaurantId : null,
    restaurantName: joinedItems.length > 0 ? restaurantName : null,
    version: cart.version,
    items: itemViews,
    totalPaise,
    etaMinutes,
    effectiveDiet,
    effectiveAllergens,
    maxTotalPaise: cart.maxTotalPaise,
    warnings,
  };
}

/** View the authenticated user's active cart with live warnings and totals. */
export async function viewCart(
  db: Database,
  userId: string,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<CartView> {
  return buildCartView(db, userId, config);
}

/**
 * Add, update, or remove (quantity=0) a dish in the authenticated user's cart.
 * Enforces closed restaurant, diet, allergen, single-restaurant, and hard budget caps in domain code.
 */
export async function addToCart(
  db: Database,
  userId: string,
  input: AddToCartInput,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<CartView> {
  await db.transaction(async (tx) => {
    const [profile] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
    if (!profile) {
      throw new DomainError('NOT_FOUND', 'User profile not found', 404);
    }

    const cart = await getOrCreateCartRow(tx, userId);

    const effectiveDiet = tightenDiet(
      tightenDiet(profile.diet as DietType, cart.overrideDiet as DietType | null),
      input.overrideDiet,
    );
    const effectiveAllergens = mergeAllergens(
      mergeAllergens(profile.allergens as CanonicalAllergen[], cart.overrideAllergens),
      input.overrideAllergens ?? [],
    );
    const requestedCapPaise =
      input.maxTotalRupees !== undefined ? Math.round(input.maxTotalRupees * 100) : null;
    const effectiveMaxTotalPaise =
      requestedCapPaise !== null && cart.maxTotalPaise !== null
        ? Math.min(requestedCapPaise, cart.maxTotalPaise)
        : (requestedCapPaise ?? cart.maxTotalPaise);

    if (input.quantity === 0) {
      await tx
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dishId)));

      const remaining = await tx
        .select({ id: cartItems.id })
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id));

      await tx
        .update(carts)
        .set({
          restaurantId: remaining.length > 0 ? cart.restaurantId : null,
          overrideDiet: remaining.length > 0 ? effectiveDiet : null,
          overrideAllergens: remaining.length > 0 ? effectiveAllergens : [],
          maxTotalPaise: remaining.length > 0 ? effectiveMaxTotalPaise : null,
          version: sql`${carts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(carts.id, cart.id));
      return;
    }

    const [dish] = await tx.select().from(dishes).where(eq(dishes.id, input.dishId)).limit(1);
    if (!dish) {
      throw new DomainError('NOT_FOUND', `Dish ${input.dishId} not found`, 404);
    }

    const [rest] = await tx
      .select({
        id: restaurants.id,
        name: restaurants.name,
        isOpen: restaurants.isOpen,
        openHours: restaurants.openHours,
      })
      .from(restaurants)
      .where(eq(restaurants.id, dish.restaurantId))
      .limit(1);

    if (!rest) {
      throw new DomainError('NOT_FOUND', `Restaurant ${dish.restaurantId} not found`, 404);
    }

    const nowUtc = config.now ? config.now() : new Date();
    if (!isRestaurantOpenNow(rest, config.enforceOpenHours, nowUtc)) {
      throw new DomainError(
        'RESTAURANT_CLOSED',
        `${sanitizeCatalogText(rest.name, 120)} is currently closed and cannot take orders`,
        409,
        { restaurantId: rest.id },
      );
    }

    if (
      !isDishAllowedForDiet(
        { vegType: dish.vegType as VegType, jainFriendly: dish.jainFriendly },
        effectiveDiet,
      )
    ) {
      throw new DomainError(
        'DIET_CONFLICT',
        `${sanitizeCatalogText(dish.name, 120)} is not compatible with your ${effectiveDiet} diet`,
        422,
        {
          dishId: dish.id,
          diet: effectiveDiet,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
        },
      );
    }

    const allergenConflicts = findAllergenConflicts(dish.allergens, effectiveAllergens);
    if (allergenConflicts.length > 0) {
      throw new DomainError(
        'ALLERGEN_CONFLICT',
        `${sanitizeCatalogText(dish.name, 120)} contains restricted allergen(s): ${allergenConflicts.join(', ')}`,
        422,
        { dishId: dish.id, conflicts: allergenConflicts },
      );
    }

    const existingItems = await tx
      .select({
        dishId: cartItems.dishId,
        quantity: cartItems.quantity,
        pricePaise: dishes.pricePaise,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        allergens: dishes.allergens,
        name: dishes.name,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cart.id));

    if (
      cart.restaurantId !== null &&
      cart.restaurantId !== dish.restaurantId &&
      existingItems.length > 0
    ) {
      throw new DomainError(
        'MIXED_RESTAURANT_CART',
        'Your cart already contains items from another restaurant. Clear or remove them first.',
        409,
        { currentRestaurantId: cart.restaurantId, requestedRestaurantId: dish.restaurantId },
      );
    }

    for (const item of existingItems) {
      if (item.dishId === dish.id) {
        continue;
      }
      if (
        !isDishAllowedForDiet(
          { vegType: item.vegType as VegType, jainFriendly: item.jainFriendly },
          effectiveDiet,
        )
      ) {
        throw new DomainError(
          'DIET_CONFLICT',
          `Existing cart item ${sanitizeCatalogText(item.name, 120)} violates tightened ${effectiveDiet} diet`,
          422,
        );
      }
      const itemConflicts = findAllergenConflicts(item.allergens, effectiveAllergens);
      if (itemConflicts.length > 0) {
        throw new DomainError(
          'ALLERGEN_CONFLICT',
          `Existing cart item ${sanitizeCatalogText(item.name, 120)} contains ${itemConflicts.join(', ')}`,
          422,
        );
      }
    }

    await tx
      .insert(cartItems)
      .values({
        cartId: cart.id,
        dishId: dish.id,
        quantity: input.quantity,
      })
      .onConflictDoUpdate({
        target: [cartItems.cartId, cartItems.dishId],
        set: { quantity: input.quantity },
      });

    const updatedTotals = await tx
      .select({
        quantity: cartItems.quantity,
        pricePaise: dishes.pricePaise,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cart.id));

    const newTotalPaise = updatedTotals.reduce(
      (sum, row) => sum + row.pricePaise * row.quantity,
      0,
    );

    if (effectiveMaxTotalPaise !== null && newTotalPaise > effectiveMaxTotalPaise) {
      throw new DomainError(
        'BUDGET_EXCEEDED',
        `Cart total ₹${(newTotalPaise / 100).toFixed(0)} exceeds the ₹${(effectiveMaxTotalPaise / 100).toFixed(0)} limit`,
        422,
        { totalPaise: newTotalPaise, maxTotalPaise: effectiveMaxTotalPaise },
      );
    }

    await tx
      .update(carts)
      .set({
        restaurantId: rest.id,
        overrideDiet: effectiveDiet,
        overrideAllergens: effectiveAllergens,
        maxTotalPaise: effectiveMaxTotalPaise,
        version: sql`${carts.version} + 1`,
        updatedAt: nowUtc,
      })
      .where(eq(carts.id, cart.id));
  });

  return buildCartView(db, userId, config);
}

/** Remove all items from the user's cart and increment version. */
export async function clearCart(
  db: Database,
  userId: string,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<CartView> {
  await db.transaction(async (tx) => {
    const cart = await getOrCreateCartRow(tx, userId);
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({
        restaurantId: null,
        overrideDiet: null,
        overrideAllergens: [],
        maxTotalPaise: null,
        version: sql`${carts.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(carts.id, cart.id));
  });

  return buildCartView(db, userId, config);
}
