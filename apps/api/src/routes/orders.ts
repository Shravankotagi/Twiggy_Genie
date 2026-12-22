import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cancelOrderInputSchema, placeOrderInputSchema } from '@twiggy/contracts';
import {
  DEFAULT_DOMAIN_CONFIG,
  DomainError,
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

const orderIdParamSchema = z.object({
  id: z.uuid(),
});

export function registerOrderRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const authGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: true });
  const domainConfig = opts.domainConfig ?? DEFAULT_DOMAIN_CONFIG;

  app.post('/api/orders/preview', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const preview = await previewOrder(opts.db, req.authUser.userId, domainConfig);
    return reply.status(200).send(preview);
  });

  app.post('/api/orders', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const body = placeOrderInputSchema.parse(req.body);
    const order = await placeOrder(opts.db, req.authUser.userId, body, domainConfig);
    return reply.status(201).send(order);
  });

  app.get('/api/orders', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const orders = await listOrders(opts.db, req.authUser.userId);
    return reply.status(200).send({ orders });
  });

  app.get('/api/orders/:id', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { id } = orderIdParamSchema.parse(req.params);
    const order = await trackOrder(opts.db, req.authUser.userId, id);
    return reply.status(200).send(order);
  });

  app.post('/api/orders/:id/cancel', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { id } = orderIdParamSchema.parse(req.params);
    const body = req.body ? cancelOrderInputSchema.parse(req.body) : {};
    const cancelled = await cancelOrder(opts.db, req.authUser.userId, id, body.reason);
    return reply.status(200).send(cancelled);
  });
}
