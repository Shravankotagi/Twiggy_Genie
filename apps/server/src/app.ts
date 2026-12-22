import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { registerApiRoutes } from '@twiggy/api';
import { healthResponseSchema, readinessResponseSchema } from '@twiggy/contracts';
import type { Database } from '@twiggy/db';
import type { DomainRuntimeConfig, SlidingWindowRateLimiter } from '@twiggy/domain';
import { registerMcpRoutes } from '@twiggy/mcp';

export interface ServerDeps {
  checkDbReady: () => Promise<boolean>;
  db?: Database;
  pool?: Pool;
  internalMcpSecret?: string;
  isProd?: boolean;
  webOrigin?: string;
  domainConfig?: DomainRuntimeConfig;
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
    const internalMcpSecret = deps.internalMcpSecret ?? 'test-secret-do-not-use-in-prod-0000';
    const webOrigin = deps.webOrigin ?? 'http://localhost:3000';

    await registerApiRoutes(app, {
      db: deps.db,
      pool: deps.pool,
      internalMcpSecret,
      isProd: deps.isProd ?? false,
      webOrigin,
      domainConfig: deps.domainConfig,
      evalRateLimiter: deps.evalRateLimiter,
    });

    registerMcpRoutes(app, {
      db: deps.db,
      internalMcpSecret,
      webOrigin,
      domainConfig: deps.domainConfig,
    });
  } else {
    registerMcpRoutes(app);
  }

  return app;
}
