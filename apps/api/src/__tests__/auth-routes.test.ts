import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { Database } from '@twiggy/db';
import { SlidingWindowRateLimiter, mintInternalMcpToken } from '@twiggy/domain';
import { registerApiRoutes } from '../index.js';

const TEST_SECRET = 'test-internal-mcp-secret-12345678';

function createStubDb(): Database {
  // Stub DB that returns empty rows for auth/profile queries when testing middleware/validation gates
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => Promise.resolve([]),
    limit: () => Promise.resolve([]),
  };
  return {
    select: () => chain,
  } as unknown as Database;
}

describe('API auth guards, strict schemas, and rate limits', () => {
  it('rejects unauthenticated access to protected endpoints', async () => {
    const app = Fastify({ logger: false });
    await registerApiRoutes(app, {
      db: createStubDb(),
      internalMcpSecret: TEST_SECRET,
      isProd: false,
      webOrigin: 'http://localhost:3000',
    });

    for (const req of [
      { method: 'GET' as const, url: '/api/auth/me' },
      { method: 'GET' as const, url: '/api/profile' },
      { method: 'PATCH' as const, url: '/api/profile', payload: { diet: 'veg' } },
      { method: 'GET' as const, url: '/api/tokens' },
      { method: 'POST' as const, url: '/api/tokens', payload: { name: 'cursor' } },
    ]) {
      const res = await app.inject(req);
      expect(res.statusCode).toBe(401);
    }

    await app.close();
  });

  it('rejects user_id injection in strict request schemas', async () => {
    const app = Fastify({ logger: false });
    await registerApiRoutes(app, {
      db: createStubDb(),
      internalMcpSecret: TEST_SECRET,
      isProd: false,
      webOrigin: 'http://localhost:3000',
    });

    const signupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'alice@example.com',
        password: 'strongpassword123',
        user_id: randomUUID(),
      },
    });
    expect(signupRes.statusCode).toBe(400);
    expect(signupRes.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_ERROR');

    const evalRes = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: {
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500,
        user_id: randomUUID(),
      },
    });
    expect(evalRes.statusCode).toBe(400);

    await app.close();
  });

  it('accepts valid internal MCP bearer token on /api/auth/me and blocks bearer on /api/tokens', async () => {
    const app = Fastify({ logger: false });
    await registerApiRoutes(app, {
      db: createStubDb(),
      internalMcpSecret: TEST_SECRET,
      isProd: false,
      webOrigin: 'http://localhost:3000',
    });

    const userId = randomUUID();
    const token = mintInternalMcpToken({ userId, secret: TEST_SECRET });

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json<{ userId: string; authType: string }>()).toEqual({
      userId,
      authType: 'internal_mcp',
      csrfToken: null,
    });

    // Session-only routes reject bearer tokens
    const tokensRes = await app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(tokensRes.statusCode).toBe(401);

    await app.close();
  });

  it('rate-limits /api/eval/token cleanly', async () => {
    const app = Fastify({ logger: false });
    await registerApiRoutes(app, {
      db: createStubDb(),
      internalMcpSecret: TEST_SECRET,
      isProd: false,
      webOrigin: 'http://localhost:3000',
      evalRateLimiter: new SlidingWindowRateLimiter({ limit: 1, windowMs: 60_000 }),
    });

    const first = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'veg', allergens: [], city: 'UnknownCity' },
    });
    expect(first.statusCode).toBe(400);

    const second = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 },
    });
    expect(second.statusCode).toBe(429);
    expect(second.json<{ error: { code: string } }>().error.code).toBe('RATE_LIMITED');

    await app.close();
  });
});
