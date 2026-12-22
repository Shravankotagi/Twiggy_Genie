import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dietSchema, getMenuInputSchema, searchRestaurantsInputSchema } from '@twiggy/contracts';
import { DEFAULT_DOMAIN_CONFIG, DomainError, getMenu, searchRestaurants } from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

const searchQuerySchema = z
  .object({
    query: z.string().max(120).optional(),
    cuisine: z.string().max(80).optional(),
    city: z.string().max(80).optional(),
    veg: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    diet: dietSchema.optional(),
    maxPriceRupees: z.coerce.number().positive().max(100_000).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    maxEtaMinutes: z.coerce.number().int().positive().max(240).optional(),
    includeClosed: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    cursor: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();

const menuQuerySchema = z
  .object({
    query: z.string().max(120).optional(),
    maxPriceRupees: z.coerce.number().positive().max(100_000).optional(),
    maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  })
  .strict();

const restaurantIdParamSchema = z.object({
  id: z.string().min(1).max(20),
});

export function registerRestaurantRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const authGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: false });
  const domainConfig = opts.domainConfig ?? DEFAULT_DOMAIN_CONFIG;

  app.get('/api/restaurants', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const q = searchQuerySchema.parse(req.query);
    const input = searchRestaurantsInputSchema.parse(q);
    const result = await searchRestaurants(opts.db, req.authUser.userId, input, domainConfig);
    return reply.status(200).send(result);
  });

  app.get('/api/restaurants/:id/menu', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { id } = restaurantIdParamSchema.parse(req.params);
    const q = menuQuerySchema.parse(req.query);
    const input = getMenuInputSchema.parse({ restaurantId: id, ...q });
    const result = await getMenu(opts.db, req.authUser.userId, input, domainConfig);
    return reply.status(200).send(result);
  });
}
