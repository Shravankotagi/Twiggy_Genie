import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { resolveCityDefaults } from '@twiggy/config';
import type {
  AuthUserResponse,
  CanonicalAllergen,
  CreateTokenRequest,
  CreateTokenResponse,
  DietType,
  EvalTokenRequest,
  EvalTokenResponse,
  LoginRequest,
  ProfileResponse,
  SignupRequest,
  TokenMetadata,
  UpdateProfileRequest,
} from '@twiggy/contracts';
import { apiTokens, auditLog, profiles, sessions, users, type Database } from '@twiggy/db';
import { normalizeAllergens } from './allergens.js';
import {
  generateCsrfToken,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from './auth.js';
import { DomainError } from './errors.js';
import { verifyInternalMcpToken } from './mcp-token.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EVAL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export interface AuthenticatedSession {
  sessionId: string;
  userId: string;
  email: string;
  csrfSecret: string;
  isTest: boolean;
}

export interface SessionCreatedResult {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
  user: AuthUserResponse;
}

export interface AuthenticatedBearer {
  userId: string;
  authType: 'internal_mcp' | 'api_token';
}

function toProfileResponse(row: typeof profiles.$inferSelect): ProfileResponse {
  return {
    userId: row.userId,
    city: row.city as ProfileResponse['city'],
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as DietType,
    allergens: row.allergens as CanonicalAllergen[],
    defaultBudgetPaise: row.defaultBudgetPaise,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toTokenMetadata(row: typeof apiTokens.$inferSelect): TokenMetadata {
  return {
    id: row.id,
    name: row.name,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Register a new user + profile + initial session inside one transaction. */
export async function signupUser(
  db: Database,
  input: SignupRequest,
): Promise<SessionCreatedResult> {
  const email = input.email.trim().toLowerCase();
  const cityDefaults = resolveCityDefaults(input.city);
  if (!cityDefaults) {
    throw new DomainError('VALIDATION_ERROR', `Unsupported city: ${input.city}`, 400);
  }
  const normalizedAllergens = normalizeAllergens(input.allergens);
  const passwordHash = await hashPassword(input.password);
  const sessionToken = generateOpaqueToken('tgs_');
  const csrfToken = generateCsrfToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing.length > 0) {
    throw new DomainError('CONFLICT', 'An account with this email already exists', 409);
  }

  const created = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email, passwordHash, isTest: false })
      .returning();
    if (!user) {
      throw new Error('Failed to create user');
    }

    await tx.insert(profiles).values({
      userId: user.id,
      city: cityDefaults.city,
      address: input.address ?? cityDefaults.address,
      lat: input.lat ?? cityDefaults.lat,
      lng: input.lng ?? cityDefaults.lng,
      diet: input.diet,
      allergens: normalizedAllergens,
      defaultBudgetPaise:
        input.defaultBudgetRupees !== undefined && input.defaultBudgetRupees !== null
          ? Math.round(input.defaultBudgetRupees * 100)
          : null,
    });

    await tx.insert(sessions).values({
      userId: user.id,
      tokenHash: hashToken(sessionToken),
      csrfSecret: csrfToken,
      expiresAt,
    });

    await tx.insert(auditLog).values({
      userId: user.id,
      action: 'USER_SIGNUP',
      entityType: 'user',
      entityId: user.id,
      metadata: { city: cityDefaults.city },
    });

    return user;
  });

  return {
    sessionToken,
    csrfToken,
    expiresAt,
    user: { id: created.id, email: created.email, isTest: created.isTest },
  };
}

/** Authenticate email/password and create a new session. */
export async function loginUser(db: Database, input: LoginRequest): Promise<SessionCreatedResult> {
  const email = input.email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user) {
    throw new DomainError('UNAUTHORIZED', 'Invalid email or password', 401);
  }

  const passwordOk = await verifyPassword(user.passwordHash, input.password);
  if (!passwordOk) {
    throw new DomainError('UNAUTHORIZED', 'Invalid email or password', 401);
  }

  const sessionToken = generateOpaqueToken('tgs_');
  const csrfToken = generateCsrfToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    userId: user.id,
    tokenHash: hashToken(sessionToken),
    csrfSecret: csrfToken,
    expiresAt,
  });

  return {
    sessionToken,
    csrfToken,
    expiresAt,
    user: { id: user.id, email: user.email, isTest: user.isTest },
  };
}

/** Delete an active session by its cookie token. */
export async function logoutSession(db: Database, sessionToken: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(sessionToken)));
}

/** Validate a session cookie token and return the authenticated user context, or null. */
export async function authenticateSession(
  db: Database,
  sessionToken: string,
): Promise<AuthenticatedSession | null> {
  const tokenHashValue = hashToken(sessionToken);
  const now = new Date();
  const rows = await db
    .select({
      sessionId: sessions.id,
      userId: users.id,
      email: users.email,
      csrfSecret: sessions.csrfSecret,
      isTest: users.isTest,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHashValue), gt(sessions.expiresAt, now)))
    .limit(1);

  return rows[0] ?? null;
}

/**
 * Authenticate an /mcp or API bearer token.
 * Accepts either Genie's short-lived HMAC token or a hashed opaque token in api_tokens.
 */
export async function authenticateBearerToken(
  db: Database,
  bearerToken: string,
  internalMcpSecret: string,
): Promise<AuthenticatedBearer | null> {
  const internalVerified = verifyInternalMcpToken(bearerToken, internalMcpSecret);
  if (internalVerified) {
    return { userId: internalVerified.userId, authType: 'internal_mcp' };
  }

  const tokenHashValue = hashToken(bearerToken);
  const now = new Date();
  const rows = await db
    .select({ userId: apiTokens.userId })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.tokenHash, tokenHashValue),
        isNull(apiTokens.revokedAt),
        gt(apiTokens.expiresAt, now),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }
  return { userId: row.userId, authType: 'api_token' };
}

/** Fetch the authenticated user's profile. */
export async function getProfile(db: Database, userId: string): Promise<ProfileResponse> {
  const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', 'Profile not found', 404);
  }
  return toProfileResponse(row);
}

/** Update the authenticated user's profile. */
export async function updateProfile(
  db: Database,
  userId: string,
  input: UpdateProfileRequest,
): Promise<ProfileResponse> {
  const existing = await getProfile(db, userId);

  let nextCity = existing.city;
  let nextAddress = existing.address;
  let nextLat = existing.lat;
  let nextLng = existing.lng;

  if (input.city !== undefined && input.city !== existing.city) {
    const defaults = resolveCityDefaults(input.city);
    if (!defaults) {
      throw new DomainError('VALIDATION_ERROR', `Unsupported city: ${input.city}`, 400);
    }
    nextCity = defaults.city;
    if (input.address === undefined) {
      nextAddress = defaults.address;
    }
    if (input.lat === undefined) {
      nextLat = defaults.lat;
    }
    if (input.lng === undefined) {
      nextLng = defaults.lng;
    }
  }

  if (input.address !== undefined) {
    nextAddress = input.address;
  }
  if (input.lat !== undefined) {
    nextLat = input.lat;
  }
  if (input.lng !== undefined) {
    nextLng = input.lng;
  }

  const nextDiet = input.diet ?? existing.diet;
  const nextAllergens =
    input.allergens !== undefined ? normalizeAllergens(input.allergens) : existing.allergens;
  const nextBudgetPaise =
    input.defaultBudgetRupees !== undefined
      ? input.defaultBudgetRupees === null
        ? null
        : Math.round(input.defaultBudgetRupees * 100)
      : existing.defaultBudgetPaise;

  const [updated] = await db
    .update(profiles)
    .set({
      city: nextCity,
      address: nextAddress,
      lat: nextLat,
      lng: nextLng,
      diet: nextDiet,
      allergens: nextAllergens,
      defaultBudgetPaise: nextBudgetPaise,
      updatedAt: new Date(),
    })
    .where(eq(profiles.userId, userId))
    .returning();

  if (!updated) {
    throw new DomainError('NOT_FOUND', 'Profile not found', 404);
  }
  return toProfileResponse(updated);
}

/** Create a revocable, expiring opaque API token for external MCP clients; plaintext returned once. */
export async function createApiToken(
  db: Database,
  userId: string,
  input: CreateTokenRequest,
): Promise<CreateTokenResponse> {
  const plaintextToken = generateOpaqueToken('tg_');
  const tokenHashValue = hashToken(plaintextToken);
  const expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);

  const [row] = await db
    .insert(apiTokens)
    .values({
      userId,
      name: input.name.trim(),
      tokenHash: tokenHashValue,
      expiresAt,
    })
    .returning();

  if (!row) {
    throw new Error('Failed to create API token');
  }

  await db.insert(auditLog).values({
    userId,
    action: 'API_TOKEN_CREATED',
    entityType: 'api_token',
    entityId: row.id,
    metadata: { name: row.name, expiresAt: expiresAt.toISOString() },
  });

  return {
    token: plaintextToken,
    metadata: toTokenMetadata(row),
  };
}

/** List metadata for all API tokens belonging strictly to the authenticated user. */
export async function listApiTokens(db: Database, userId: string): Promise<TokenMetadata[]> {
  const rows = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt));

  return rows.map(toTokenMetadata);
}

/** Revoke an API token only if it belongs to the authenticated user. */
export async function revokeApiToken(
  db: Database,
  userId: string,
  tokenId: string,
): Promise<TokenMetadata> {
  const [updated] = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)),
    )
    .returning();

  if (!updated) {
    throw new DomainError('NOT_FOUND', 'API token not found or already revoked', 404);
  }

  await db.insert(auditLog).values({
    userId,
    action: 'API_TOKEN_REVOKED',
    entityType: 'api_token',
    entityId: updated.id,
    metadata: null,
  });

  return toTokenMetadata(updated);
}

/**
 * Provision an isolated test user + profile + MCP bearer token for automated evals/tests
 * per the POST /api/eval/token contract in docs/BRIEF.md.
 */
export async function issueEvalToken(
  db: Database,
  input: EvalTokenRequest,
): Promise<EvalTokenResponse> {
  const cityDefaults = resolveCityDefaults(input.city);
  if (!cityDefaults) {
    throw new DomainError('VALIDATION_ERROR', `Unsupported city: ${input.city}`, 400);
  }
  const normalizedAllergens = normalizeAllergens(input.allergens);
  const plaintextToken = generateOpaqueToken('tge_');
  const tokenHashValue = hashToken(plaintextToken);
  const expiresAt = new Date(Date.now() + EVAL_TOKEN_TTL_MS);
  const defaultBudgetPaise =
    input.budget !== undefined && input.budget !== null ? Math.round(input.budget * 100) : null;
  const randomPasswordHash = hashToken(randomUUID());
  const email = `eval-${randomUUID()}@eval.twiggy.local`;

  await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        email,
        passwordHash: randomPasswordHash,
        isTest: true,
      })
      .returning();

    if (!user) {
      throw new Error('Failed to create eval user');
    }

    await tx.insert(profiles).values({
      userId: user.id,
      city: cityDefaults.city,
      address: cityDefaults.address,
      lat: cityDefaults.lat,
      lng: cityDefaults.lng,
      diet: input.diet,
      allergens: normalizedAllergens,
      defaultBudgetPaise,
    });

    await tx.insert(apiTokens).values({
      userId: user.id,
      name: 'eval-token',
      tokenHash: tokenHashValue,
      expiresAt,
    });

    await tx.insert(auditLog).values({
      userId: user.id,
      action: 'EVAL_TOKEN_ISSUED',
      entityType: 'user',
      entityId: user.id,
      metadata: { city: cityDefaults.city, diet: input.diet },
    });
  });

  return { token: plaintextToken };
}
