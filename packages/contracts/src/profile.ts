import { z } from 'zod';
import { citySchema } from '@twiggy/config';
import { canonicalAllergenSchema, dietSchema } from './auth.js';

export const profileResponseSchema = z.object({
  userId: z.uuid(),
  city: citySchema,
  address: z.string(),
  lat: z.number(),
  lng: z.number(),
  diet: dietSchema,
  allergens: z.array(canonicalAllergenSchema),
  defaultBudgetPaise: z.number().int().positive().nullable(),
  updatedAt: z.string(),
});

export type ProfileResponse = z.infer<typeof profileResponseSchema>;

export const updateProfileSchema = z
  .object({
    city: citySchema.optional(),
    address: z.string().min(3).max(300).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: dietSchema.optional(),
    allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
    defaultBudgetRupees: z.number().int().positive().max(100_000).nullable().optional(),
  })
  .strict();

export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;
