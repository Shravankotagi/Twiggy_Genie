import { z } from 'zod';

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const readinessResponseSchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  db: z.enum(['up', 'down']),
  timestamp: z.string(),
});

export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;

export const domainErrorCodeSchema = z.enum([
  'ALLERGEN_CONFLICT',
  'DIET_CONFLICT',
  'RESTAURANT_CLOSED',
  'CONFIRMATION_INVALID',
  'HIGH_VALUE_UNCONFIRMED',
  'BUDGET_EXCEEDED',
  'MIXED_RESTAURANT_CART',
  'ORDER_CANNOT_CANCEL',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'RATE_LIMITED',
  'CONFLICT',
]);

export type DomainErrorCode = z.infer<typeof domainErrorCodeSchema>;

export * from './auth.js';
export * from './profile.js';
export * from './tokens.js';
export * from './catalog.js';
export * from './cart.js';
export * from './order.js';
export * from './chat.js';
