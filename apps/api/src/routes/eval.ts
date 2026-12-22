import type { FastifyInstance } from 'fastify';
import { evalTokenRequestSchema } from '@twiggy/contracts';
import { DomainError, SlidingWindowRateLimiter, issueEvalToken } from '@twiggy/domain';
import type { ApiPluginOptions } from '../types.js';

export function registerEvalRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const limiter =
    opts.evalRateLimiter ??
    new SlidingWindowRateLimiter({
      limit: 120,
      windowMs: 60_000,
    });

  app.post('/api/eval/token', async (req, reply) => {
    const clientKey = req.ip || 'unknown';
    if (!limiter.allow(clientKey)) {
      throw new DomainError('RATE_LIMITED', 'Too many eval token requests, please slow down', 429);
    }
    const body = evalTokenRequestSchema.parse(req.body);
    const result = await issueEvalToken(opts.db, body);
    return reply.status(200).send(result);
  });
}
