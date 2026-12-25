import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { fetchBackend } from '@/lib/backend';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

function badTokenResponse() {
  return NextResponse.json(
    { error: { code: 'NOT_FOUND', message: 'Invalid group order link' } },
    { status: 404 },
  );
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await context.params;
  if (!TOKEN_PATTERN.test(token)) {
    return badTokenResponse();
  }
  const restaurantId = req.nextUrl.searchParams.get('restaurantId');
  const query = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : '';
  const upstream = await fetchBackend(`/api/group-orders/share/${encodeURIComponent(token)}${query}`, {
    method: 'GET',
    requestId: req.headers.get('x-request-id') ?? randomUUID(),
    signal: req.signal,
  });
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    },
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await context.params;
  if (!TOKEN_PATTERN.test(token)) {
    return badTokenResponse();
  }
  const body = await req.text();
  const upstream = await fetchBackend(`/api/group-orders/share/${encodeURIComponent(token)}/items`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    requestId: req.headers.get('x-request-id') ?? randomUUID(),
    signal: req.signal,
  });
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    },
  });
}
