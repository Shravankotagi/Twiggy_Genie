import { cookies } from 'next/headers';

export const SESSION_COOKIE_NAME = 'tg_session';

export function getBackendOrigin(): string {
  return (process.env.BACKEND_ORIGIN || 'http://localhost:10000').replace(/\/+$/, '');
}

export async function getSessionCookie(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE_NAME)?.value ?? null;
}

export async function fetchBackend(
  path: string,
  options: RequestInit & {
    sessionToken?: string | null;
    csrfToken?: string | null;
    requestId?: string;
  } = {},
): Promise<Response> {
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
  return fetch(`${getBackendOrigin()}${path}`, {
    ...options,
    headers,
    cache: 'no-store',
  });
}
