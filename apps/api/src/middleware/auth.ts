import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  DomainError,
  authenticateBearerToken,
  authenticateSession,
  timingSafeEqualStrings,
} from '@twiggy/domain';
import type { ApiPluginOptions } from '../types.js';

export const SESSION_COOKIE_NAME = 'tg_session';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match?.[1]?.trim() || null;
}

export interface AuthGuardOptions {
  allowBearer?: boolean;
  requireCsrf?: boolean;
}

/**
 * Authenticates requests via Bearer token (if allowed) or httpOnly session cookie + CSRF check.
 * userId always comes from the verified credential, never from request body/params.
 */
export function createAuthGuard(opts: ApiPluginOptions, guardOpts: AuthGuardOptions = {}) {
  const allowBearer = guardOpts.allowBearer ?? false;
  const requireCsrf = guardOpts.requireCsrf ?? true;

  return async function authGuard(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer) {
      if (!allowBearer) {
        throw new DomainError('UNAUTHORIZED', 'Session authentication required', 401);
      }
      const verified = await authenticateBearerToken(opts.db, bearer, opts.internalMcpSecret);
      if (!verified) {
        throw new DomainError('UNAUTHORIZED', 'Invalid or expired bearer token', 401);
      }
      req.authUser = { userId: verified.userId, authType: verified.authType };
      return;
    }

    const sessionCookie = req.cookies[SESSION_COOKIE_NAME];
    if (!sessionCookie) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }

    const session = await authenticateSession(opts.db, sessionCookie);
    if (!session) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired session', 401);
    }

    if (requireCsrf && MUTATING_METHODS.has(req.method.toUpperCase())) {
      const headerCsrf = req.headers['x-csrf-token'];
      const csrfValue = typeof headerCsrf === 'string' ? headerCsrf : '';
      if (!csrfValue || !timingSafeEqualStrings(csrfValue, session.csrfSecret)) {
        throw new DomainError('FORBIDDEN', 'Invalid or missing CSRF token', 403);
      }
    }

    req.authUser = {
      userId: session.userId,
      authType: 'session',
      csrfSecret: session.csrfSecret,
    };
  };
}
