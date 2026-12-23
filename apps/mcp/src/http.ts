import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyInstance } from 'fastify';
import type { Database } from '@twiggy/db';
import type { DomainRuntimeConfig } from '@twiggy/domain';
import { authenticateMcpRequest, buildAllowedOriginHostnames } from './auth.js';
import { buildTwiggyMcpServer } from './server.js';

export interface RegisterMcpOptions {
  db: Database;
  internalMcpSecret: string;
  webOrigin: string;
  domainConfig?: DomainRuntimeConfig;
}

/**
 * Mount the stateless Streamable HTTP MCP server on /mcp inside Fastify.
 * Serves both 2026-07-28 protocol clients and 2025-era stateless clients via createMcpHandler.
 */
export function registerMcpHttp(app: FastifyInstance, opts: RegisterMcpOptions): void {
  const allowedOriginHostnames = buildAllowedOriginHostnames(opts.webOrigin);

  const handler = createMcpHandler(
    (ctx) => {
      const userId =
        typeof ctx.authInfo?.extra?.userId === 'string'
          ? ctx.authInfo.extra.userId
          : ctx.authInfo?.clientId;

      if (!userId) {
        throw new Error('Authenticated MCP request missing bound userId');
      }

      return buildTwiggyMcpServer({
        db: opts.db,
        userId,
        domainConfig: opts.domainConfig,
      });
    },
    {
      legacy: 'stateless',
      onerror: (err) => {
        app.log.error({ err }, 'MCP handler error');
      },
    },
  );

  const nodeHandler = toNodeHandler(handler, {
    onerror: (err) => {
      app.log.error({ err }, 'MCP Node adapter error');
    },
  });

  app.addHook('onClose', async () => {
    await handler.close();
  });

  app.get('/mcp/health', () => ({ ok: true, module: 'mcp' }));

  app.all('/mcp', async (req, reply) => {
    const verified = await authenticateMcpRequest(req, reply, {
      db: opts.db,
      internalMcpSecret: opts.internalMcpSecret,
      allowedOriginHostnames,
    });
    if (!verified) {
      return;
    }

    const nodeReq: NodeIncomingMessageLike = {
      method: req.raw.method,
      url: req.raw.url,
      headers: req.raw.headers,
      auth: {
        token: verified.token,
        clientId: verified.auth.userId,
        scopes: ['mcp'],
        extra: {
          userId: verified.auth.userId,
          authType: verified.auth.authType,
        },
      },
      [Symbol.asyncIterator]: () => req.raw[Symbol.asyncIterator](),
    };

    const parsedBody = req.method === 'POST' ? req.body : undefined;
    req.log.info(
      {
        requestId: req.id,
        userId: verified.auth.userId,
        authType: verified.auth.authType,
        method: req.method,
      },
      'Handling authenticated MCP request',
    );
    reply.raw.setHeader('x-request-id', req.id);
    reply.hijack();
    await nodeHandler(nodeReq, reply.raw, parsedBody);
  });
}
