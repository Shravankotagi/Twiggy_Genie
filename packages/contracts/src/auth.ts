import { z } from 'zod';
import { citySchema } from '@twiggy/config';

export const dietSchema = z.enum(['jain', 'veg', 'eggetarian', 'nonveg']);
export type DietType = z.infer<typeof dietSchema>;

export const canonicalAllergenSchema = z.enum([
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
]);
export type CanonicalAllergen = z.infer<typeof canonicalAllergenSchema>;

export const signupRequestSchema = z
  .object({
    email: z.email().max(255),
    password: z.string().min(8).max(128),
    city: citySchema.default('Bengaluru'),
    address: z.string().min(3).max(300).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet: dietSchema.default('veg'),
    allergens: z.array(z.string().min(1).max(40)).max(20).default([]),
    defaultBudgetRupees: z.number().int().positive().max(100_000).nullable().optional(),
  })
  .strict();

export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const loginRequestSchema = z
  .object({
    email: z.email().max(255),
    password: z.string().min(1).max(128),
  })
  .strict();

export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const authUserResponseSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  isTest: z.boolean(),
});

export type AuthUserResponse = z.infer<typeof authUserResponseSchema>;
