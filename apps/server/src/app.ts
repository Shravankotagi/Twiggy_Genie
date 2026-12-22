import Fastify, { type FastifyInstance } from 'fastify';
import { registerApiRoutes } from '@twiggy/api';
import { healthResponseSchema, readinessResponseSchema } from '@twiggy/contracts';
import type { Database } from '@twiggy/db';
import type { SlidingWindowRateLimiter } from '@twiggy/domain';
import { registerMcpRoutes } from '@twiggy/mcp';

export interface ServerDeps {
  checkDbReady: () => Promise<boolean>;
  db?: Database;
  internalMcpSecret?: string;
  isProd?: boolean;
  webOrigin?: string;
  evalRateLimiter?: SlidingWindowRateLimiter;
  logLevel?: string;
}

/** Build the unified Fastify server mounting health checks, /api, and /mcp. */
export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.logLevel ?? 'info',
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          '*.token',
          '*.password',
          '*.passwordHash',
        ],
        censor: '[REDACTED]',
      },
    },
    requestIdHeader: 'x-request-id',
  });

  app.get('/health', () => {
    return healthResponseSchema.parse({
      status: 'ok',
      service: 'twiggy-server',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/ready', async (_req, reply) => {
    const dbUp = await deps.checkDbReady();
    const payload = readinessResponseSchema.parse({
      status: dbUp ? 'ready' : 'not_ready',
      db: dbUp ? 'up' : 'down',
      timestamp: new Date().toISOString(),
    });
    return reply.status(dbUp ? 200 : 503).send(payload);
  });

  if (deps.db) {
    await registerApiRoutes(app, {
      db: deps.db,
      internalMcpSecret: deps.internalMcpSecret ?? 'test-secret-do-not-use-in-prod-0000',
      isProd: deps.isProd ?? false,
      webOrigin: deps.webOrigin ?? 'http://localhost:3000',
      evalRateLimiter: deps.evalRateLimiter,
    });
  }

  registerMcpRoutes(app);

  return app;
}
