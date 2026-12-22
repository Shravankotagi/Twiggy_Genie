import type { FastifyInstance } from 'fastify';

/** Register remote Streamable HTTP MCP routes under /mcp (populated in Phase 4). */
export function registerMcpRoutes(app: FastifyInstance): void {
  app.get('/mcp/health', () => ({ ok: true, module: 'mcp' }));
}
