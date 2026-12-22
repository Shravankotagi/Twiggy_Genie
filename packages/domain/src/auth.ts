import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

/** Hash a plaintext password with Argon2id (default algorithm in @node-rs/argon2). */
export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, {
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
}

/** Verify a plaintext password against a stored Argon2id hash. */
export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await argon2Verify(storedHash, password);
  } catch {
    return false;
  }
}

/** Generate a cryptographically random opaque token with prefix (e.g. tg_ or tgs_). */
export function generateOpaqueToken(prefix = 'tg_'): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

/** Hash an opaque session or API token with SHA-256 for storage/lookup. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Generate a random CSRF token bound to a browser session. */
export function generateCsrfToken(): string {
  return randomBytes(24).toString('base64url');
}

/** Constant-time string comparison for CSRF secrets and signatures. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}
