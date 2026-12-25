import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME, fetchBackend, getSessionCookie } from '@/lib/backend';

const ALLOWED_PREFIXES = new Set([
  'auth',
  'profile',
  'tokens',
  'restaurants',
  'cart',
  'orders',
  'chat',
  'group-orders',
  'weather',
]);

function extractSessionFromSetCookie(setCookie: string | null): string | null {
  if (!setCookie) {
    return null;
  }
  const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
  return match?.[1] ?? null;
}

async function handleProxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const firstSegment = path[0];
  const hasUnsafeSegment = path.some(
    (seg) =>
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('\\') ||
      seg.includes('%') ||
      seg.includes('?') ||
      seg.includes('#'),
  );
  if (!firstSegment || !ALLOWED_PREFIXES.has(firstSegment) || hasUnsafeSegment) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'Unknown API path' } },
      { status: 404 },
    );
  }

  const normalizedPathname = new URL(`/api/${path.join('/')}`, 'http://localhost').pathname;
  if (
    normalizedPathname !== `/api/${firstSegment}` &&
    !normalizedPathname.startsWith(`/api/${firstSegment}/`)
  ) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'Unknown API path' } },
      { status: 404 },
    );
  }

  const targetPath = `${normalizedPathname}${req.nextUrl.search}`;
  const requestId = req.headers.get('x-request-id') ?? randomUUID();
  const sessionToken = await getSessionCookie();
  const csrfToken = req.headers.get('x-csrf-token');
  const method = req.method.toUpperCase();

  let bodyText: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    bodyText = await req.text();
  }

  const forwardHeaders = new Headers();
  const contentType = req.headers.get('content-type');
  if (contentType) {
    forwardHeaders.set('content-type', contentType);
  }
  const accept = req.headers.get('accept');
  if (accept) {
    forwardHeaders.set('accept', accept);
  }

  const upstream = await fetchBackend(targetPath, {
    method,
    headers: forwardHeaders,
    body: bodyText && bodyText.length > 0 ? bodyText : undefined,
    sessionToken,
    csrfToken,
    requestId,
    signal: req.signal,
  });

  const upstreamContentType = upstream.headers.get('content-type') ?? '';
  if (upstreamContentType.includes('text/event-stream')) {
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'x-request-id': upstream.headers.get('x-request-id') ?? requestId,
      },
    });
  }

  const responseText = await upstream.text();
  const response = new NextResponse(responseText, {
    status: upstream.status,
    headers: {
      'Content-Type': upstreamContentType || 'application/json',
      'x-request-id': upstream.headers.get('x-request-id') ?? requestId,
    },
  });

  const setCookieHeader = upstream.headers.get('set-cookie');
  const newSessionToken = extractSessionFromSetCookie(setCookieHeader);
  if (newSessionToken) {
    response.cookies.set(SESSION_COOKIE_NAME, newSessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });
  } else if (path.join('/') === 'auth/logout' && upstream.ok) {
    response.cookies.delete(SESSION_COOKIE_NAME);
  }

  return response;
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PATCH = handleProxy;
export const PUT = handleProxy;
export const DELETE = handleProxy;
