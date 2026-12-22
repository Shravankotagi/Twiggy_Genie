import type { FastifyInstance } from 'fastify';

/** Register Commerce API routes under /api (populated in Phases 2-3). */
export function registerApiRoutes(app: FastifyInstance): void {
  app.get('/api/ping', () => ({ ok: true, module: 'api' }));
}
