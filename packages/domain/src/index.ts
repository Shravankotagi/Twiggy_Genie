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
export { addToCart, clearCart, viewCart } from './cart-service.js';
export {
  DEFAULT_DOMAIN_CONFIG,
  getMenu,
  searchRestaurants,
  type DomainRuntimeConfig,
} from './catalog-service.js';
export {
  appendChatTurn,
  createChatThread,
  getChatThreadWithMessages,
  listChatThreads,
} from './chat-service.js';
export {
  findAllergenConflicts,
  isDishAllowedForDiet,
  mergeAllergens,
  tightenDiet,
  type DishDietShape,
} from './diet.js';
export { DomainError } from './errors.js';
export {
  calculateEtaMinutes,
  calculateTravelMinutes,
  haversineKm,
  type EtaOptions,
} from './eta.js';
export { getIstMinutesOfDay, isRestaurantOpenNow, isWithinOpenHours } from './hours.js';
export {
  mintInternalMcpToken,
  verifyInternalMcpToken,
  type MintMcpTokenParams,
  type VerifiedMcpToken,
} from './mcp-token.js';
export {
  CONFIRMATION_TTL_MS,
  DEFAULT_ORDER_TRANSITION_DELAY_MS,
  HIGH_VALUE_THRESHOLD_PAISE,
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from './order-service.js';
export { SlidingWindowRateLimiter } from './rate-limit.js';
export { detectPromptInjection, sanitizeCatalogText } from './sanitize.js';

/** Domain package entrypoint; all commerce & safety rules live here. */
export const DOMAIN_VERSION = '0.3.0';
