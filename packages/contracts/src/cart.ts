import { z } from 'zod';
import { canonicalAllergenSchema, dietSchema } from './auth.js';

export const addToCartInputSchema = z
  .object({
    dishId: z.string().min(1).max(20),
    quantity: z.number().int().min(0).max(50),
    overrideDiet: dietSchema.optional(),
    overrideAllergens: z.array(z.string().min(1).max(40)).max(20).optional(),
    maxTotalRupees: z.number().positive().max(100_000).optional(),
  })
  .strict();

export type AddToCartInput = z.infer<typeof addToCartInputSchema>;

export const cartItemViewSchema = z.object({
  dishId: z.string(),
  name: z.string(),
  quantity: z.number().int().positive(),
  unitPricePaise: z.number().int().positive(),
  lineTotalPaise: z.number().int().positive(),
  prepMinutes: z.number().int().positive(),
  spiceLevel: z.number().int().min(0).max(5),
});

export type CartItemView = z.infer<typeof cartItemViewSchema>;

export const cartViewSchema = z.object({
  cartId: z.uuid(),
  restaurantId: z.string().nullable(),
  restaurantName: z.string().nullable(),
  version: z.number().int().positive(),
  items: z.array(cartItemViewSchema),
  totalPaise: z.number().int().nonnegative(),
  etaMinutes: z.number().int().positive().nullable(),
  effectiveDiet: dietSchema,
  effectiveAllergens: z.array(canonicalAllergenSchema),
  maxTotalPaise: z.number().int().positive().nullable(),
  warnings: z.array(z.string()),
});

export type CartView = z.infer<typeof cartViewSchema>;
