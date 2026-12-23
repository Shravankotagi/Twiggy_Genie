import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendChatTurnSchema, createChatThreadSchema } from '@twiggy/contracts';
import {
  DomainError,
  appendChatTurn,
  createChatThread,
  getChatThreadWithMessages,
  listChatThreads,
} from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

const threadIdParamSchema = z.object({
  id: z.uuid(),
});

export function registerChatThreadRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const authGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: true });

  app.get('/api/chat/threads', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const threads = await listChatThreads(opts.db, req.authUser.userId);
    return reply.status(200).send({ threads });
  });

  app.post('/api/chat/threads', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const body = req.body ? createChatThreadSchema.parse(req.body) : {};
    const thread = await createChatThread(opts.db, req.authUser.userId, body.title);
    return reply.status(201).send({ thread });
  });

  app.get('/api/chat/threads/:id', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { id } = threadIdParamSchema.parse(req.params);
    const result = await getChatThreadWithMessages(opts.db, req.authUser.userId, id);
    return reply.status(200).send(result);
  });

  app.post('/api/chat/threads/:id/messages', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { id } = threadIdParamSchema.parse(req.params);
    const body = appendChatTurnSchema.parse(req.body);
    const thread = await appendChatTurn(opts.db, req.authUser.userId, id, body);
    return reply.status(200).send({ thread });
  });
}
