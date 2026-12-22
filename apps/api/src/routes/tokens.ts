import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createTokenRequestSchema } from '@twiggy/contracts';
import { DomainError, createApiToken, listApiTokens, revokeApiToken } from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

const tokenIdParamSchema = z.object({
  id: z.uuid(),
});

export function registerTokenRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const sessionOnlyGuard = createAuthGuard(opts, { allowBearer: false, requireCsrf: true });

  app.get('/api/tokens', { preHandler: sessionOnlyGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const tokens = await listApiTokens(opts.db, req.authUser.userId);
    return reply.status(200).send({ tokens });
  });

  app.post('/api/tokens', { preHandler: sessionOnlyGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const body = createTokenRequestSchema.parse(req.body);
    const created = await createApiToken(opts.db, req.authUser.userId, body);
    return reply.status(201).send(created);
  });

  app.delete('/api/tokens/:id', { preHandler: sessionOnlyGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { id } = tokenIdParamSchema.parse(req.params);
    const revoked = await revokeApiToken(opts.db, req.authUser.userId, id);
    return reply.status(200).send({ token: revoked });
  });
}
