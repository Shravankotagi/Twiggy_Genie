import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, gt, sql } from 'drizzle-orm';
import type {
  CanonicalAllergen,
  CartItemView,
  DietType,
  OrderEventView,
  OrderResponse,
  OrderStatus,
  PlaceOrderInput,
  PreviewOrderResponse,
  VegType,
} from '@twiggy/contracts';
import {
  auditLog,
  cartItems,
  carts,
  confirmations,
  dishes,
  orderEvents,
  orders,
  profiles,
  restaurants,
  type Database,
  type OrderItemSnapshot,
} from '@twiggy/db';
import { getOrCreateCartRow } from './cart-service.js';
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

export const HIGH_VALUE_THRESHOLD_PAISE = 200_000;
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_ORDER_TRANSITION_DELAY_MS = 5_000;

interface ValidatedCartForOrder {
  profile: typeof profiles.$inferSelect;
  cart: typeof carts.$inferSelect;
  restaurant: {
    id: string;
    name: string;
    lat: number;
    lng: number;
    isOpen: boolean;
    openHours: string;
  };
  items: CartItemView[];
  snapshotItems: OrderItemSnapshot[];
  totalPaise: number;
  etaMinutes: number;
  snapshotHash: string;
  warnings: string[];
}

function computeSnapshotHash(params: {
  restaurantId: string;
  deliveryAddress: string;
  totalPaise: number;
  items: OrderItemSnapshot[];
}): string {
  const canonical = {
    restaurantId: params.restaurantId,
    deliveryAddress: params.deliveryAddress,
    totalPaise: params.totalPaise,
    items: [...params.items].sort((a, b) => a.dishId.localeCompare(b.dishId)),
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

async function validateCartForOrder(
  tx: Pick<Database, 'select' | 'insert' | 'update' | 'delete'>,
  userId: string,
  config: DomainRuntimeConfig,
): Promise<ValidatedCartForOrder> {
  const [profile] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) {
    throw new DomainError('NOT_FOUND', 'User profile not found', 404);
  }

  const cart = await getOrCreateCartRow(tx, userId);

  const joined = await tx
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

  if (!cart.restaurantId || joined.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'Your cart is empty', 400);
  }

  const [rest] = await tx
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

  if (!rest) {
    throw new DomainError('NOT_FOUND', 'Restaurant not found', 404);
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

  const effectiveDiet = tightenDiet(profile.diet as DietType, cart.overrideDiet as DietType | null);
  const effectiveAllergens = mergeAllergens(
    profile.allergens as CanonicalAllergen[],
    cart.overrideAllergens,
  );

  let totalPaise = 0;
  const items: CartItemView[] = [];
  const snapshotItems: OrderItemSnapshot[] = [];

  for (const row of joined) {
    const cleanName = sanitizeCatalogText(row.name, 120);
    if (
      !isDishAllowedForDiet(
        { vegType: row.vegType as VegType, jainFriendly: row.jainFriendly },
        effectiveDiet,
      )
    ) {
      throw new DomainError(
        'DIET_CONFLICT',
        `${cleanName} is no longer compatible with your ${effectiveDiet} diet`,
        422,
        { dishId: row.dishId, diet: effectiveDiet },
      );
    }
    const conflicts = findAllergenConflicts(row.allergens, effectiveAllergens);
    if (conflicts.length > 0) {
      throw new DomainError(
        'ALLERGEN_CONFLICT',
        `${cleanName} contains restricted allergen(s): ${conflicts.join(', ')}`,
        422,
        { dishId: row.dishId, conflicts },
      );
    }

    const lineTotalPaise = row.pricePaise * row.quantity;
    totalPaise += lineTotalPaise;
    items.push({
      dishId: row.dishId,
      name: cleanName,
      quantity: row.quantity,
      unitPricePaise: row.pricePaise,
      lineTotalPaise,
      prepMinutes: row.prepMinutes,
      spiceLevel: row.spiceLevel,
    });
    snapshotItems.push({
      dishId: row.dishId,
      name: cleanName,
      quantity: row.quantity,
      unitPricePaise: row.pricePaise,
      lineTotalPaise,
    });
  }

  if (cart.maxTotalPaise !== null && totalPaise > cart.maxTotalPaise) {
    throw new DomainError(
      'BUDGET_EXCEEDED',
      `Cart total ₹${(totalPaise / 100).toFixed(0)} exceeds your ₹${(cart.maxTotalPaise / 100).toFixed(0)} cap`,
      422,
      { totalPaise, maxTotalPaise: cart.maxTotalPaise },
    );
  }

  const maxPrep = Math.max(...joined.map((i) => i.prepMinutes));
  const etaMinutes = calculateEtaMinutes(maxPrep, profile.lat, profile.lng, rest.lat, rest.lng, {
    roadFactor: config.etaRoadFactor,
    speedKmh: config.etaSpeedKmh,
  });

  const snapshotHash = computeSnapshotHash({
    restaurantId: rest.id,
    deliveryAddress: profile.address,
    totalPaise,
    items: snapshotItems,
  });

  const warnings: string[] = [];
  if (profile.defaultBudgetPaise !== null && totalPaise > profile.defaultBudgetPaise) {
    warnings.push(
      `Total ₹${(totalPaise / 100).toFixed(0)} exceeds your default budget of ₹${(profile.defaultBudgetPaise / 100).toFixed(0)}.`,
    );
  }
  if (totalPaise > HIGH_VALUE_THRESHOLD_PAISE) {
    warnings.push('Order total exceeds ₹2,000; explicit high-value confirmation is required.');
  }

  return {
    profile,
    cart,
    restaurant: rest,
    items,
    snapshotItems,
    totalPaise,
    etaMinutes,
    snapshotHash,
    warnings,
  };
}

/**
 * Validate cart safety invariants and mint a 5-minute single-use confirmation token
 * bound to the current cart version and snapshot hash.
 */
export async function previewOrder(
  db: Database,
  userId: string,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
): Promise<PreviewOrderResponse> {
  return db.transaction(async (tx) => {
    const validated = await validateCartForOrder(tx, userId, config);
    const nowUtc = config.now ? config.now() : new Date();
    const expiresAt = new Date(nowUtc.getTime() + CONFIRMATION_TTL_MS);
    const requiresHighValueConfirmation = validated.totalPaise > HIGH_VALUE_THRESHOLD_PAISE;

    const [confirmation] = await tx
      .insert(confirmations)
      .values({
        userId,
        cartId: validated.cart.id,
        cartVersion: validated.cart.version,
        snapshotHash: validated.snapshotHash,
        totalPaise: validated.totalPaise,
        etaMinutes: validated.etaMinutes,
        requiresHighValue: requiresHighValueConfirmation,
        expiresAt,
      })
      .returning();

    if (!confirmation) {
      throw new Error('Failed to create order confirmation');
    }

    return {
      confirmationId: confirmation.id,
      cartVersion: validated.cart.version,
      restaurantId: validated.restaurant.id,
      restaurantName: sanitizeCatalogText(validated.restaurant.name, 120),
      deliveryAddress: validated.profile.address,
      items: validated.items,
      totalPaise: validated.totalPaise,
      etaMinutes: validated.etaMinutes,
      requiresHighValueConfirmation,
      expiresAt: expiresAt.toISOString(),
      warnings: validated.warnings,
    };
  });
}

function toOrderResponse(
  orderRow: typeof orders.$inferSelect,
  restaurantName: string,
  eventRows: (typeof orderEvents.$inferSelect)[],
): OrderResponse {
  return {
    id: orderRow.id,
    userId: orderRow.userId,
    restaurantId: orderRow.restaurantId,
    restaurantName: sanitizeCatalogText(restaurantName, 120),
    confirmationId: orderRow.confirmationId,
    status: orderRow.status as OrderStatus,
    totalPaise: orderRow.totalPaise,
    etaMinutes: orderRow.etaMinutes,
    deliveryAddress: orderRow.deliveryAddress,
    items: orderRow.itemsSnapshot,
    createdAt: orderRow.createdAt.toISOString(),
    updatedAt: orderRow.updatedAt.toISOString(),
    events: eventRows.map((ev): OrderEventView => ({
      id: ev.id,
      status: ev.status as OrderStatus,
      note: ev.note,
      createdAt: ev.createdAt.toISOString(),
    })),
  };
}

/**
 * Atomically consume a valid, unexpired, unused confirmation belonging to this user
 * and matching the current cart snapshot, re-verify all safety invariants, and create the order.
 */
export async function placeOrder(
  db: Database,
  userId: string,
  input: PlaceOrderInput,
  config: DomainRuntimeConfig = DEFAULT_DOMAIN_CONFIG,
  transitionDelayMs = DEFAULT_ORDER_TRANSITION_DELAY_MS,
): Promise<OrderResponse> {
  return db.transaction(async (tx) => {
    const nowUtc = config.now ? config.now() : new Date();

    const [claimedConfirmation] = await tx
      .update(confirmations)
      .set({ usedAt: nowUtc })
      .where(
        and(
          eq(confirmations.id, input.confirmationId),
          eq(confirmations.userId, userId),
          isNull(confirmations.usedAt),
          gt(confirmations.expiresAt, nowUtc),
        ),
      )
      .returning();

    if (!claimedConfirmation) {
      throw new DomainError(
        'CONFIRMATION_INVALID',
        'Confirmation ID is invalid, expired, already used, or belongs to another user',
        409,
      );
    }

    const validated = await validateCartForOrder(tx, userId, config);

    if (
      validated.cart.id !== claimedConfirmation.cartId ||
      validated.cart.version !== claimedConfirmation.cartVersion ||
      validated.snapshotHash !== claimedConfirmation.snapshotHash
    ) {
      throw new DomainError(
        'CONFIRMATION_INVALID',
        'Cart changed after preview; please preview the order again',
        409,
      );
    }

    if (claimedConfirmation.requiresHighValue && !input.confirmHighValue) {
      throw new DomainError(
        'HIGH_VALUE_UNCONFIRMED',
        'Orders above ₹2,000 require confirm_high_value=true after a second explicit confirmation',
        409,
        { totalPaise: validated.totalPaise },
      );
    }

    const nextTransitionAt = new Date(nowUtc.getTime() + transitionDelayMs);

    const [createdOrder] = await tx
      .insert(orders)
      .values({
        userId,
        restaurantId: validated.restaurant.id,
        confirmationId: claimedConfirmation.id,
        status: 'PLACED',
        totalPaise: validated.totalPaise,
        etaMinutes: validated.etaMinutes,
        deliveryAddress: validated.profile.address,
        itemsSnapshot: validated.snapshotItems,
        nextTransitionAt,
        createdAt: nowUtc,
        updatedAt: nowUtc,
      })
      .returning();

    if (!createdOrder) {
      throw new Error('Failed to insert order');
    }

    const [placedEvent] = await tx
      .insert(orderEvents)
      .values({
        orderId: createdOrder.id,
        status: 'PLACED',
        note: 'Order placed and awaiting restaurant acceptance',
        createdAt: nowUtc,
      })
      .returning();

    if (!placedEvent) {
      throw new Error('Failed to insert initial order event');
    }

    await tx.delete(cartItems).where(eq(cartItems.cartId, validated.cart.id));
    await tx
      .update(carts)
      .set({
        restaurantId: null,
        overrideDiet: null,
        overrideAllergens: [],
        maxTotalPaise: null,
        version: sql`${carts.version} + 1`,
        updatedAt: nowUtc,
      })
      .where(eq(carts.id, validated.cart.id));

    await tx.insert(auditLog).values({
      userId,
      action: 'ORDER_PLACED',
      entityType: 'order',
      entityId: createdOrder.id,
      metadata: {
        restaurantId: validated.restaurant.id,
        totalPaise: validated.totalPaise,
        requiresHighValue: claimedConfirmation.requiresHighValue,
      },
    });

    return toOrderResponse(createdOrder, validated.restaurant.name, [placedEvent]);
  });
}

/** Track a single order owned by the authenticated user. */
export async function trackOrder(
  db: Database,
  userId: string,
  orderId: string,
): Promise<OrderResponse> {
  const rows = await db
    .select({
      order: orders,
      restaurantName: restaurants.name,
    })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);

  const match = rows[0];
  if (!match) {
    throw new DomainError('NOT_FOUND', 'Order not found', 404);
  }

  const events = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, match.order.id))
    .orderBy(asc(orderEvents.createdAt));

  return toOrderResponse(match.order, match.restaurantName, events);
}

/** List all orders belonging to the authenticated user, newest first. */
export async function listOrders(db: Database, userId: string): Promise<OrderResponse[]> {
  const orderRows = await db
    .select({
      order: orders,
      restaurantName: restaurants.name,
    })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt));

  if (orderRows.length === 0) {
    return [];
  }

  const orderIds = orderRows.map((r) => r.order.id);
  const allEvents = await db
    .select()
    .from(orderEvents)
    .where(inArray(orderEvents.orderId, orderIds))
    .orderBy(asc(orderEvents.createdAt));

  const eventsByOrder = new Map<string, (typeof orderEvents.$inferSelect)[]>();
  for (const ev of allEvents) {
    const list = eventsByOrder.get(ev.orderId);
    if (list) {
      list.push(ev);
    } else {
      eventsByOrder.set(ev.orderId, [ev]);
    }
  }

  return orderRows.map((row) =>
    toOrderResponse(row.order, row.restaurantName, eventsByOrder.get(row.order.id) ?? []),
  );
}

/** Cancel an order owned by the user; permitted only while status is PLACED or ACCEPTED. */
export async function cancelOrder(
  db: Database,
  userId: string,
  orderId: string,
  reason?: string,
): Promise<OrderResponse> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: orders.id,
        status: orders.status,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .limit(1);

    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Order not found', 404);
    }

    const nowUtc = new Date();
    const [updated] = await tx
      .update(orders)
      .set({
        status: 'CANCELLED',
        nextTransitionAt: null,
        updatedAt: nowUtc,
      })
      .where(
        and(
          eq(orders.id, orderId),
          eq(orders.userId, userId),
          inArray(orders.status, ['PLACED', 'ACCEPTED']),
        ),
      )
      .returning();

    if (!updated) {
      throw new DomainError(
        'ORDER_CANNOT_CANCEL',
        `Order in status ${existing.status} can no longer be cancelled`,
        409,
        { status: existing.status },
      );
    }

    await tx.insert(orderEvents).values({
      orderId: updated.id,
      status: 'CANCELLED',
      note: reason ? sanitizeCatalogText(reason, 200) : 'Cancelled by customer',
      createdAt: nowUtc,
    });

    await tx.insert(auditLog).values({
      userId,
      action: 'ORDER_CANCELLED',
      entityType: 'order',
      entityId: updated.id,
      metadata: { previousStatus: existing.status },
    });

    const [rest] = await tx
      .select({ name: restaurants.name })
      .from(restaurants)
      .where(eq(restaurants.id, updated.restaurantId))
      .limit(1);

    const events = await tx
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, updated.id))
      .orderBy(asc(orderEvents.createdAt));

    return toOrderResponse(updated, rest?.name ?? updated.restaurantId, events);
  });
}
