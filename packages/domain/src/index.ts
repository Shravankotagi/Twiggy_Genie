export type { DomainErrorCode } from '@twiggy/contracts';
export { detectPromptInjection, sanitizeCatalogText } from './sanitize.js';

/** Domain package entrypoint; business rules populated across Phases 1-3. */
export const DOMAIN_VERSION = '0.1.0';
