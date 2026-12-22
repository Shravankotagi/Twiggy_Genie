import { z } from 'zod';
import { dietSchema } from './auth.js';

export const createTokenRequestSchema = z
  .object({
    name: z.string().min(1).max(80),
    expiresInDays: z.number().int().min(1).max(90).default(30),
  })
  .strict();

export type CreateTokenRequest = z.infer<typeof createTokenRequestSchema>;

export const tokenMetadataSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type TokenMetadata = z.infer<typeof tokenMetadataSchema>;

export const createTokenResponseSchema = z.object({
  token: z.string(),
  metadata: tokenMetadataSchema,
});

export type CreateTokenResponse = z.infer<typeof createTokenResponseSchema>;

export const evalTokenRequestSchema = z
  .object({
    diet: dietSchema,
    allergens: z.array(z.string().min(1).max(40)).max(20).default([]),
    city: z.string().min(1).max(80),
    budget: z.number().positive().max(100_000).nullable().optional(),
  })
  .strict();

export type EvalTokenRequest = z.infer<typeof evalTokenRequestSchema>;

export const evalTokenResponseSchema = z.object({
  token: z.string(),
});

export type EvalTokenResponse = z.infer<typeof evalTokenResponseSchema>;
