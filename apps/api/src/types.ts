import type { FastifyRequest } from 'fastify';
import type { Database } from '@twiggy/db';
import type { SlidingWindowRateLimiter } from '@twiggy/domain';

export interface AuthContext {
  userId: string;
  authType: 'session' | 'api_token' | 'internal_mcp';
  csrfSecret?: string;
}

export interface ApiPluginOptions {
  db: Database;
  internalMcpSecret: string;
  isProd: boolean;
  evalRateLimiter?: SlidingWindowRateLimiter;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthContext;
  }
}

export type AuthenticatedRequest = FastifyRequest & { authUser: AuthContext };
