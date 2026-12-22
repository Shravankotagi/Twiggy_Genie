import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { Database } from '@twiggy/db';
import type { DomainRuntimeConfig, SlidingWindowRateLimiter } from '@twiggy/domain';

export interface AuthContext {
  userId: string;
  authType: 'session' | 'api_token' | 'internal_mcp';
  csrfSecret?: string;
}

export interface ApiPluginOptions {
  db: Database;
  pool?: Pool;
  internalMcpSecret: string;
  isProd: boolean;
  domainConfig?: DomainRuntimeConfig;
  evalRateLimiter?: SlidingWindowRateLimiter;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthContext;
  }
}

export type AuthenticatedRequest = FastifyRequest & { authUser: AuthContext };
