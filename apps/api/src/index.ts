import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { DomainError } from '@twiggy/domain';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCartRoutes } from './routes/cart.js';
import { registerChatThreadRoutes } from './routes/chat-threads.js';
import { registerEvalRoutes } from './routes/eval.js';
import { registerOrderEventRoutes } from './routes/order-events.js';
import { registerOrderRoutes } from './routes/orders.js';
import { registerProfileRoutes } from './routes/profile.js';
import { registerRestaurantRoutes } from './routes/restaurants.js';
import { registerTokenRoutes } from './routes/tokens.js';
import type { ApiPluginOptions } from './types.js';

export type { ApiPluginOptions, AuthContext } from './types.js';

export interface ServerApiSetupOptions extends ApiPluginOptions {
  webOrigin: string;
}

/** Register cookies, CORS, error formatting, and all Commerce API routes on a Fastify server. */
export async function registerApiRoutes(
  app: FastifyInstance,
  opts: ServerApiSetupOptions,
): Promise<void> {
  await app.register(cookie);
  await app.register(cors, {
    origin: [opts.webOrigin],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-csrf-token', 'x-request-id'],
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DomainError) {
      req.log.warn(
        { requestId: req.id, code: err.code, httpStatus: err.httpStatus },
        'Domain guardrail rejection',
      );
      return reply.status(err.httpStatus).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request payload',
          issues: err.issues,
        },
      });
    }
    req.log.error({ err, requestId: req.id }, 'Unhandled API error');
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
  });

  app.get('/api/ping', () => ({ ok: true, module: 'api' }));

  registerAuthRoutes(app, opts);
  registerProfileRoutes(app, opts);
  registerTokenRoutes(app, opts);
  registerEvalRoutes(app, opts);
  registerRestaurantRoutes(app, opts);
  registerCartRoutes(app, opts);
  registerOrderRoutes(app, opts);
  registerOrderEventRoutes(app, opts);
  registerChatThreadRoutes(app, opts);
}
