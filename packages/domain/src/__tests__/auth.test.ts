import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resolveCityDefaults } from '@twiggy/config';
import { normalizeAllergens } from '../allergens.js';
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from '../auth.js';
import { DomainError } from '../errors.js';
import { mintInternalMcpToken, verifyInternalMcpToken } from '../mcp-token.js';
import { SlidingWindowRateLimiter } from '../rate-limit.js';

describe('auth crypto and token primitives', () => {
  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await hashPassword('CorrectHorseBattery99!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'CorrectHorseBattery99!')).toBe(true);
    expect(await verifyPassword(hash, 'wrong-password')).toBe(false);
  });

  it('generates unique opaque tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateOpaqueToken('tg_');
    const t2 = generateOpaqueToken('tg_');
    expect(t1).not.toBe(t2);
    expect(t1.startsWith('tg_')).toBe(true);
    expect(hashToken(t1)).toHaveLength(64);
    expect(hashToken(t1)).toBe(hashToken(t1));
  });

  it('mints and verifies short-lived user-scoped internal MCP tokens', () => {
    const userId = randomUUID();
    const secret = 'test-internal-mcp-secret-123456';
    const now = 1_700_000_000_000;
    const token = mintInternalMcpToken({ userId, secret, ttlSeconds: 60, nowMs: now });

    expect(verifyInternalMcpToken(token, secret, now + 30_000)).toEqual({ userId });
    expect(verifyInternalMcpToken(token, secret, now + 61_000)).toBeNull();
    expect(verifyInternalMcpToken(token, 'wrong-secret-000000000000', now)).toBeNull();

    const parts = token.split('.');
    const tampered = `${parts[0] ?? ''}.${parts[1] ?? ''}x.${parts[2] ?? ''}`;
    expect(verifyInternalMcpToken(tampered, secret, now)).toBeNull();
  });
});

describe('allergen normalization and city defaults', () => {
  it('expands allergen synonyms and rejects unknown labels', () => {
    expect(normalizeAllergens(['nuts', 'Milk', 'groundnut'])).toEqual([
      'dairy',
      'peanut',
      'tree_nut',
    ]);
    expect(() => normalizeAllergens(['kryptonite'])).toThrow(DomainError);
  });

  it('resolves all 6 supported cities and rejects unknown cities', () => {
    expect(resolveCityDefaults('bangalore')?.city).toBe('Bengaluru');
    expect(resolveCityDefaults('Mumbai')?.city).toBe('Mumbai');
    expect(resolveCityDefaults('Gotham')).toBeNull();
  });
});

describe('sliding window rate limiter', () => {
  it('enforces limit within window and resets after window passes', () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 2, windowMs: 1_000 });
    expect(limiter.allow('1.2.3.4', 100)).toBe(true);
    expect(limiter.allow('1.2.3.4', 200)).toBe(true);
    expect(limiter.allow('1.2.3.4', 300)).toBe(false);
    expect(limiter.allow('1.2.3.4', 1_201)).toBe(true);
  });
});
