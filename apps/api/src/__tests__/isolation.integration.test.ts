import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { closeDbPool, createDb, createDbPool } from '@twiggy/db';
import { registerApiRoutes } from '../index.js';

const integrationUrl = process.env.TEST_DATABASE_URL;
const TEST_SECRET = 'integration-test-mcp-secret-123456';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!first) {
    return '';
  }
  return first.split(';')[0] ?? '';
}

describe.skipIf(!integrationUrl)('Postgres auth, token, and user isolation integration', () => {
  it('enforces CSRF, bearer token lifecycle, eval token creation, and cross-user isolation', async () => {
    const pool = createDbPool(integrationUrl as string);
    const db = createDb(pool);
    const app = Fastify({ logger: false });
    await registerApiRoutes(app, {
      db,
      internalMcpSecret: TEST_SECRET,
      isProd: false,
      webOrigin: 'http://localhost:3000',
    });

    try {
      const emailA = `usera-${randomUUID()}@example.com`;
      const emailB = `userb-${randomUUID()}@example.com`;

      const signupA = await app.inject({
        method: 'POST',
        url: '/api/auth/signup',
        payload: {
          email: emailA,
          password: 'Password123!',
          city: 'Bengaluru',
          diet: 'veg',
          allergens: ['nuts'],
          defaultBudgetRupees: 400,
        },
      });
      expect(signupA.statusCode).toBe(201);
      const cookieA = extractCookieHeader(signupA.headers['set-cookie']);
      const bodyA = signupA.json<{ user: { id: string }; csrfToken: string }>();

      const signupB = await app.inject({
        method: 'POST',
        url: '/api/auth/signup',
        payload: {
          email: emailB,
          password: 'Password123!',
          city: 'Mumbai',
          diet: 'jain',
          allergens: [],
        },
      });
      expect(signupB.statusCode).toBe(201);
      const cookieB = extractCookieHeader(signupB.headers['set-cookie']);
      const bodyB = signupB.json<{ user: { id: string }; csrfToken: string }>();

      // Mutating request without CSRF fails with 403
      const noCsrf = await app.inject({
        method: 'PATCH',
        url: '/api/profile',
        headers: { cookie: cookieA },
        payload: { diet: 'jain' },
      });
      expect(noCsrf.statusCode).toBe(403);

      // User A creates an API token
      const tokenResA = await app.inject({
        method: 'POST',
        url: '/api/tokens',
        headers: { cookie: cookieA, 'x-csrf-token': bodyA.csrfToken },
        payload: { name: 'cursor-local', expiresInDays: 7 },
      });
      expect(tokenResA.statusCode).toBe(201);
      const createdToken = tokenResA.json<{ token: string; metadata: { id: string } }>();

      // User B cannot list or revoke User A's token
      const listB = await app.inject({
        method: 'GET',
        url: '/api/tokens',
        headers: { cookie: cookieB },
      });
      expect(listB.json<{ tokens: unknown[] }>().tokens).toHaveLength(0);

      const revokeAbyB = await app.inject({
        method: 'DELETE',
        url: `/api/tokens/${createdToken.metadata.id}`,
        headers: { cookie: cookieB, 'x-csrf-token': bodyB.csrfToken },
      });
      expect(revokeAbyB.statusCode).toBe(404);

      // Bearer token works for User A and returns only User A's profile (expanded nuts -> peanut, tree_nut)
      const profA = await app.inject({
        method: 'GET',
        url: '/api/profile',
        headers: { authorization: `Bearer ${createdToken.token}` },
      });
      expect(profA.statusCode).toBe(200);
      expect(profA.json<{ userId: string; allergens: string[] }>()).toMatchObject({
        userId: bodyA.user.id,
        allergens: ['peanut', 'tree_nut'],
      });

      // Revoking token immediately invalidates Bearer auth
      const revokeA = await app.inject({
        method: 'DELETE',
        url: `/api/tokens/${createdToken.metadata.id}`,
        headers: { cookie: cookieA, 'x-csrf-token': bodyA.csrfToken },
      });
      expect(revokeA.statusCode).toBe(200);

      const profAfterRevoke = await app.inject({
        method: 'GET',
        url: '/api/profile',
        headers: { authorization: `Bearer ${createdToken.token}` },
      });
      expect(profAfterRevoke.statusCode).toBe(401);

      // POST /api/eval/token provisions isolated test user
      const evalRes = await app.inject({
        method: 'POST',
        url: '/api/eval/token',
        payload: {
          diet: 'eggetarian',
          allergens: ['peanut'],
          city: 'Delhi',
          budget: 500,
        },
      });
      expect(evalRes.statusCode).toBe(200);
      const evalToken = evalRes.json<{ token: string }>().token;

      const evalProfile = await app.inject({
        method: 'GET',
        url: '/api/profile',
        headers: { authorization: `Bearer ${evalToken}` },
      });
      expect(evalProfile.statusCode).toBe(200);
      expect(
        evalProfile.json<{ city: string; diet: string; defaultBudgetPaise: number }>(),
      ).toMatchObject({
        city: 'Delhi',
        diet: 'eggetarian',
        defaultBudgetPaise: 50_000,
      });
    } finally {
      await app.close();
      await closeDbPool(pool);
    }
  }, 30_000);
});
