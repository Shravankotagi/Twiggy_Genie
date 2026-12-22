import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '@twiggy/db';
import { authenticateBearerToken, type AuthenticatedBearer } from '@twiggy/domain';

function extractHostname(originOrUrl: string): string | null {
  try {
    return new URL(originOrUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Build the set of allowed Origin hostnames for browser-originated /mcp requests. */
export function buildAllowedOriginHostnames(webOrigin: string): Set<string> {
  const allowed = new Set<string>(['localhost', '127.0.0.1', '[::1]']);
  const webHost = extractHostname(webOrigin);
  if (webHost) {
    allowed.add(webHost);
  }
  return allowed;
}

/** Verify Origin header when present (non-browser MCP clients omit Origin). */
export function isOriginAllowed(
  originHeader: string | undefined,
  allowedHostnames: ReadonlySet<string>,
): boolean {
  if (!originHeader) {
    return true;
  }
  const hostname = extractHostname(originHeader);
  if (!hostname) {
    return false;
  }
  return allowedHostnames.has(hostname);
}

/** Authenticate an incoming /mcp HTTP request using Origin check + Bearer token. */
export async function authenticateMcpRequest(
  req: FastifyRequest,
  reply: FastifyReply,
  options: {
    db: Database;
    internalMcpSecret: string;
    allowedOriginHostnames: ReadonlySet<string>;
  },
): Promise<{ auth: AuthenticatedBearer; token: string } | null> {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

  if (!isOriginAllowed(originHeader, options.allowedOriginHostnames)) {
    await reply.status(403).send({
      jsonrpc: '2.0',
      error: { code: -32003, message: 'Forbidden origin for /mcp endpoint' },
      id: null,
    });
    return null;
  }

  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();

  if (!token) {
    await reply
      .status(401)
      .header('WWW-Authenticate', 'Bearer realm="twiggy-mcp"')
      .send({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Missing Bearer token' },
        id: null,
      });
    return null;
  }

  const verified = await authenticateBearerToken(options.db, token, options.internalMcpSecret);
  if (!verified) {
    await reply
      .status(401)
      .header('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_token"')
      .send({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Invalid, expired, or revoked Bearer token' },
        id: null,
      });
    return null;
  }

  return { auth: verified, token };
}
