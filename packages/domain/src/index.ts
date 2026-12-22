export type { DomainErrorCode } from '@twiggy/contracts';
export { normalizeAllergens } from './allergens.js';
export {
  generateCsrfToken,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  timingSafeEqualStrings,
  verifyPassword,
} from './auth.js';
export {
  authenticateBearerToken,
  authenticateSession,
  createApiToken,
  getProfile,
  issueEvalToken,
  listApiTokens,
  loginUser,
  logoutSession,
  revokeApiToken,
  signupUser,
  updateProfile,
  type AuthenticatedBearer,
  type AuthenticatedSession,
  type SessionCreatedResult,
} from './auth-service.js';
export { DomainError } from './errors.js';
export {
  mintInternalMcpToken,
  verifyInternalMcpToken,
  type MintMcpTokenParams,
  type VerifiedMcpToken,
} from './mcp-token.js';
export { SlidingWindowRateLimiter } from './rate-limit.js';
export { detectPromptInjection, sanitizeCatalogText } from './sanitize.js';

/** Domain package entrypoint; business rules populated across Phases 1-3. */
export const DOMAIN_VERSION = '0.2.0';
