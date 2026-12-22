import { z } from 'zod';
import { cartItemViewSchema } from './cart.js';

export const orderStatusSchema = z.enum([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);

export type OrderStatus = z.infer<typeof orderStatusSchema>;

export const previewOrderResponseSchema = z.object({
  confirmationId: z.uuid(),
  cartVersion: z.number().int().positive(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  deliveryAddress: z.string(),
  items: z.array(cartItemViewSchema),
  totalPaise: z.number().int().positive(),
  etaMinutes: z.number().int().positive(),
  requiresHighValueConfirmation: z.boolean(),
  expiresAt: z.string(),
  warnings: z.array(z.string()),
});

export type PreviewOrderResponse = z.infer<typeof previewOrderResponseSchema>;

export const placeOrderInputSchema = z
  .object({
    confirmationId: z.uuid(),
    confirmHighValue: z.boolean().default(false),
  })
  .strict();

export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

export const orderEventViewSchema = z.object({
  id: z.uuid(),
  status: orderStatusSchema,
  note: z.string().nullable(),
  createdAt: z.string(),
});

export type OrderEventView = z.infer<typeof orderEventViewSchema>;

export const orderItemSnapshotViewSchema = z.object({
  dishId: z.string(),
  name: z.string(),
  quantity: z.number().int().positive(),
  unitPricePaise: z.number().int().positive(),
  lineTotalPaise: z.number().int().positive(),
});

export const orderResponseSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  confirmationId: z.uuid(),
  status: orderStatusSchema,
  totalPaise: z.number().int().positive(),
  etaMinutes: z.number().int().positive(),
  deliveryAddress: z.string(),
  items: z.array(orderItemSnapshotViewSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  events: z.array(orderEventViewSchema),
});

export type OrderResponse = z.infer<typeof orderResponseSchema>;

export const cancelOrderInputSchema = z
  .object({
    reason: z.string().max(200).optional(),
  })
  .strict();

export type CancelOrderInput = z.infer<typeof cancelOrderInputSchema>;
