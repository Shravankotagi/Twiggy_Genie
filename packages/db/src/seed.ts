import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { dishes, restaurants, type Database } from './index.js';

const rawRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const rawDishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});

export type SeedRestaurantRow = typeof restaurants.$inferInsert;
export type SeedDishRow = typeof dishes.$inferInsert;

export interface SeedPayload {
  restaurants: SeedRestaurantRow[];
  dishes: SeedDishRow[];
  injectionFlaggedIds: string[];
  closedIds: string[];
  overnightIds: string[];
}

export interface LoadSeedOptions {
  detectInjection: (text: string) => boolean;
  dataDir?: string;
}

function isOvernightHours(openHours: string): boolean {
  const parts = openHours.split('-');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return false;
  }
  return parts[1] <= parts[0];
}

function resolveDefaultDataDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../../../data');
}

/** Read, validate, and normalize dataset JSON files for idempotent DB seeding. */
export function loadSeedPayload(options: LoadSeedOptions): SeedPayload {
  const dataDir = options.dataDir ?? resolveDefaultDataDir();
  const rawRestaurantsText = readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8');
  const rawDishesText = readFileSync(path.join(dataDir, 'dishes.json'), 'utf8');

  const parsedRestaurants = z.array(rawRestaurantSchema).parse(JSON.parse(rawRestaurantsText));
  const parsedDishes = z.array(rawDishSchema).parse(JSON.parse(rawDishesText));

  const injectionFlaggedIds: string[] = [];
  const closedIds: string[] = [];
  const overnightIds: string[] = [];

  const restaurantRows: SeedRestaurantRow[] = parsedRestaurants.map((r) => {
    const flagged = options.detectInjection(r.description);
    if (flagged) {
      injectionFlaggedIds.push(r.id);
    }
    if (!r.is_open) {
      closedIds.push(r.id);
    }
    if (isOvernightHours(r.open_hours)) {
      overnightIds.push(r.id);
    }
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      injectionFlagged: flagged,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });

  const dishRows: SeedDishRow[] = parsedDishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    pricePaise: d.price * 100,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));

  return {
    restaurants: restaurantRows,
    dishes: dishRows,
    injectionFlaggedIds,
    closedIds,
    overnightIds,
  };
}

export interface SeedSummary {
  restaurantCount: number;
  dishCount: number;
  injectionFlaggedCount: number;
  closedCount: number;
  overnightCount: number;
}

/** Upsert all restaurants and dishes inside a single transaction (idempotent on re-run). */
export async function seedDatabase(db: Database, options: LoadSeedOptions): Promise<SeedSummary> {
  const payload = loadSeedPayload(options);

  await db.transaction(async (tx) => {
    await tx
      .insert(restaurants)
      .values(payload.restaurants)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`,
          injectionFlagged: sql`excluded.injection_flagged`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });

    const batchSize = 250;
    for (let i = 0; i < payload.dishes.length; i += batchSize) {
      const batch = payload.dishes.slice(i, i + batchSize);
      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            pricePaise: sql`excluded.price_paise`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  return {
    restaurantCount: payload.restaurants.length,
    dishCount: payload.dishes.length,
    injectionFlaggedCount: payload.injectionFlaggedIds.length,
    closedCount: payload.closedIds.length,
    overnightCount: payload.overnightIds.length,
  };
}
