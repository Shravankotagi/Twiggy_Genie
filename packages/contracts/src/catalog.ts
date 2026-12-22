import { z } from 'zod';
import { citySchema } from '@twiggy/config';
import { canonicalAllergenSchema, dietSchema } from './auth.js';

export const vegTypeSchema = z.enum(['veg', 'egg', 'nonveg']);
export type VegType = z.infer<typeof vegTypeSchema>;

export const dishSummarySchema = z.object({
  id: z.string(),
  restaurantId: z.string(),
  name: z.string(),
  vegType: vegTypeSchema,
  jainFriendly: z.boolean(),
  spiceLevel: z.number().int().min(0).max(5),
  allergens: z.array(canonicalAllergenSchema),
  pricePaise: z.number().int().positive(),
  prepMinutes: z.number().int().positive(),
  rating: z.number(),
});

export type DishSummary = z.infer<typeof dishSummarySchema>;

// Intentionally omits `description` so untrusted text is never returned to tools, API, or prompts.
export const restaurantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  city: citySchema,
  cuisine: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  openHours: z.string(),
  isOpen: z.boolean(),
  currentlyOpen: z.boolean(),
  priceBand: z.number().int().min(1).max(4),
  etaMinutes: z.number().int().positive(),
  matchingDishes: z.array(dishSummarySchema).optional(),
});

export type RestaurantSummary = z.infer<typeof restaurantSummarySchema>;

export const searchRestaurantsInputSchema = z
  .object({
    query: z.string().max(120).optional(),
    cuisine: z.string().max(80).optional(),
    city: z.string().max(80).optional(),
    veg: z.boolean().optional(),
    diet: dietSchema.optional(),
    maxPriceRupees: z.number().positive().max(100_000).optional(),
    minRating: z.number().min(0).max(5).optional(),
    maxEtaMinutes: z.number().int().positive().max(240).optional(),
    includeClosed: z.boolean().default(false),
    cursor: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();

export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;

export const searchRestaurantsResponseSchema = z.object({
  restaurants: z.array(restaurantSummarySchema),
  total: z.number().int().nonnegative(),
  nextCursor: z.number().int().positive().nullable(),
});

export type SearchRestaurantsResponse = z.infer<typeof searchRestaurantsResponseSchema>;

export const getMenuInputSchema = z
  .object({
    restaurantId: z.string().min(1).max(20),
    query: z.string().max(120).optional(),
    maxPriceRupees: z.number().positive().max(100_000).optional(),
    maxSpiceLevel: z.number().int().min(0).max(5).optional(),
    minSpiceLevel: z.number().int().min(0).max(5).optional(),
  })
  .strict();

export type GetMenuInput = z.infer<typeof getMenuInputSchema>;

export const getMenuResponseSchema = z.object({
  restaurant: restaurantSummarySchema,
  dishes: z.array(dishSummarySchema),
  hiddenUnsafeCount: z.number().int().nonnegative(),
});

export type GetMenuResponse = z.infer<typeof getMenuResponseSchema>;
