import { cookies } from 'next/headers';
import { mintInternalMcpToken, parseWebEnv } from '@twiggy/config';

export const SESSION_COOKIE_NAME = 'tg_session';

/** Read web server configuration from environment variables. */
export function getWebConfig() {
  return parseWebEnv();
}

/** Read the authenticated user's session cookie on the Next.js server. */
export async function getSessionCookie(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE_NAME)?.value ?? null;
}

/** Forward a server-side request to the Commerce backend carrying session, CSRF, and requestId. */
export async function fetchBackend(
  path: string,
  options: RequestInit & {
    sessionToken?: string | null;
    csrfToken?: string | null;
    requestId?: string;
  } = {},
): Promise<Response> {
  const env = getWebConfig();
  const headers = new Headers(options.headers);
  if (options.sessionToken) {
    headers.set('cookie', `${SESSION_COOKIE_NAME}=${options.sessionToken}`);
  }
  if (options.csrfToken) {
    headers.set('x-csrf-token', options.csrfToken);
  }
  if (options.requestId) {
    headers.set('x-request-id', options.requestId);
  }
  return fetch(`${env.BACKEND_ORIGIN}${path}`, {
    ...options,
    headers,
    cache: 'no-store',
  });
}

/** Mint a short-lived server-only MCP bearer token bound to the authenticated userId. */
export function mintServerMcpToken(userId: string): string {
  const env = getWebConfig();
  return mintInternalMcpToken({
    userId,
    secret: env.MCP_INTERNAL_TOKEN_SECRET,
    ttlSeconds: 300,
  });
}
