import Fastify, { type FastifyInstance } from 'fastify';
import { registerApiRoutes } from '@twiggy/api';
import { registerMcpRoutes } from '@twiggy/mcp';
import { healthResponseSchema, readinessResponseSchema } from '@twiggy/contracts';

export interface ServerDeps {
  checkDbReady: () => Promise<boolean>;
  logLevel?: string;
}

/** Build the unified Fastify server mounting health checks, /api, and /mcp. */
export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({
    logger: {
      level: deps.logLevel ?? 'info',
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', '*.token', '*.password'],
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

  registerApiRoutes(app);
  registerMcpRoutes(app);

  return app;
}
