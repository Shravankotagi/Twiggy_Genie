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
  const startedAt = Date.now();
  const counters = {
    requests: 0,
    status5xx: 0,
  };

  const app = Fastify({
    logger: {
      level: deps.logLevel ?? 'info',
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-csrf-token"]',
          '*.token',
          '*.tokenHash',
          '*.csrfSecret',
          '*.secret',
          '*.password',
          '*.passwordHash',
        ],
        censor: '[REDACTED]',
      },
    },
    requestIdHeader: 'x-request-id',
  });

  app.addHook('onRequest', (_req, _reply, done) => {
    counters.requests += 1;
    done();
  });

  app.addHook('onSend', (req, reply, payload, done) => {
    reply.header('x-request-id', req.id);
    if (reply.statusCode >= 500) {
      counters.status5xx += 1;
    }
    done(null, payload);
  });

  app.get('/health', () => {
    return healthResponseSchema.parse({
      status: 'ok',
      service: 'twiggy-server',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/metrics', () => ({
    service: 'twiggy-server',
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    requests: counters.requests,
    status5xx: counters.status5xx,
    timestamp: new Date().toISOString(),
  }));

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
