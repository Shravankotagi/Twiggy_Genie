import { randomUUID, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { fetchBackend, getSessionCookie } from '@/lib/backend';

export const maxDuration = 60;

function safeTokenMatch(a: string | null, b: string | null): boolean {
  if (!a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** Thin Next.js streaming proxy forwarding chat turns to the Python LangGraph Genie agent. */
export async function POST(req: NextRequest): Promise<Response> {
  const requestId = req.headers.get('x-request-id') ?? randomUUID();
  const sessionToken = await getSessionCookie();
  if (!sessionToken) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Please log in to chat with Genie.' } },
      { status: 401, headers: { 'x-request-id': requestId } },
    );
  }

  const meRes = await fetchBackend('/api/auth/me', { method: 'GET', sessionToken, requestId });
  if (!meRes.ok) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Session expired. Please log in again.' } },
      { status: 401, headers: { 'x-request-id': requestId } },
    );
  }
  const me = (await meRes.json()) as { userId: string; csrfToken: string | null };
  const clientCsrf = req.headers.get('x-csrf-token');
  if (!safeTokenMatch(clientCsrf, me.csrfToken)) {
    return NextResponse.json(
      { error: { code: 'FORBIDDEN', message: 'Invalid or missing CSRF token' } },
      { status: 403, headers: { 'x-request-id': requestId } },
    );
  }

  const bodyText = await req.text();
  const upstream = await fetchBackend('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': req.headers.get('content-type') ?? 'application/json' },
    body: bodyText,
    sessionToken,
    csrfToken: me.csrfToken,
    requestId,
    signal: req.signal,
  });

  const headers = new Headers();
  const contentType = upstream.headers.get('content-type');
  if (contentType) {
    headers.set('Content-Type', contentType);
  }
  const threadId = upstream.headers.get('x-thread-id');
  if (threadId) {
    headers.set('x-thread-id', threadId);
  }
  const uiStreamHeader = upstream.headers.get('x-vercel-ai-ui-message-stream');
  if (uiStreamHeader) {
    headers.set('x-vercel-ai-ui-message-stream', uiStreamHeader);
  }
  headers.set('Cache-Control', 'no-cache, no-transform');
  headers.set('x-request-id', upstream.headers.get('x-request-id') ?? requestId);

  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}
