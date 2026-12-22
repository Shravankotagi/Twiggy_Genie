import type { FastifyInstance } from 'fastify';
import { registerMcpHttp, type RegisterMcpOptions } from './http.js';

export { buildTwiggyMcpServer, type BuildMcpServerOptions } from './server.js';
export { type RegisterMcpOptions } from './http.js';

/** Register remote Streamable HTTP MCP routes under /mcp. */
export function registerMcpRoutes(app: FastifyInstance, opts?: RegisterMcpOptions): void {
  if (!opts) {
    app.get('/mcp/health', () => ({ ok: true, module: 'mcp' }));
    return;
  }
  registerMcpHttp(app, opts);
}
