import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const mcpTokenPayloadSchema = z.object({
  sub: z.uuid(),
  aud: z.literal('mcp'),
  iat: z.number().int(),
  exp: z.number().int(),
  jti: z.uuid(),
});

export interface MintMcpTokenParams {
  userId: string;
  secret: string;
  ttlSeconds?: number;
  nowMs?: number;
}

export interface VerifiedMcpToken {
  userId: string;
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Mint a short-lived, user-scoped HMAC-SHA256 token for Genie's server-to-server /mcp calls.
 * Never exposed to the browser; replaces recovering hashed api_tokens.
 */
export function mintInternalMcpToken(params: MintMcpTokenParams): string {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = params.ttlSeconds ?? 300;
  const payload = {
    sub: params.userId,
    aud: 'mcp' as const,
    iat: nowSec,
    exp: nowSec + ttl,
    jti: randomUUID(),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', params.secret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');
  return `v1.${encodedPayload}.${signature}`;
}

/** Verify a short-lived internal Genie MCP token and return its bound userId, or null if invalid/expired. */
export function verifyInternalMcpToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): VerifiedMcpToken | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
    return null;
  }
  const encodedPayload = parts[1];
  const providedSig = parts[2];
  const expectedSig = createHmac('sha256', secret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  if (!timingSafeEqualUtf8(providedSig, expectedSig)) {
    return null;
  }

  try {
    const rawJson = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    const parsed = mcpTokenPayloadSchema.safeParse(JSON.parse(rawJson));
    if (!parsed.success) {
      return null;
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (parsed.data.exp <= nowSec) {
      return null;
    }
    return { userId: parsed.data.sub };
  } catch {
    return null;
  }
}
