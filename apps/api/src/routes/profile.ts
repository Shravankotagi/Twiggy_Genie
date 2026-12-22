import type { FastifyInstance } from 'fastify';
import { updateProfileSchema } from '@twiggy/contracts';
import { DomainError, getProfile, updateProfile } from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

export function registerProfileRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const authGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: true });

  app.get('/api/profile', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const profile = await getProfile(opts.db, req.authUser.userId);
    return reply.status(200).send(profile);
  });

  app.patch('/api/profile', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const body = updateProfileSchema.parse(req.body);
    const profile = await updateProfile(opts.db, req.authUser.userId, body);
    return reply.status(200).send(profile);
  });
}
