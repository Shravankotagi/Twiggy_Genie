import type { FastifyInstance } from 'fastify';
import { addToCartInputSchema } from '@twiggy/contracts';
import { DEFAULT_DOMAIN_CONFIG, DomainError, addToCart, clearCart, viewCart } from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

export function registerCartRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const authGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: true });
  const domainConfig = opts.domainConfig ?? DEFAULT_DOMAIN_CONFIG;

  app.get('/api/cart', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const cart = await viewCart(opts.db, req.authUser.userId, domainConfig);
    return reply.status(200).send(cart);
  });

  app.post('/api/cart/items', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const body = addToCartInputSchema.parse(req.body);
    const cart = await addToCart(opts.db, req.authUser.userId, body, domainConfig);
    return reply.status(200).send(cart);
  });

  app.delete('/api/cart', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const cart = await clearCart(opts.db, req.authUser.userId, domainConfig);
    return reply.status(200).send(cart);
  });
}
