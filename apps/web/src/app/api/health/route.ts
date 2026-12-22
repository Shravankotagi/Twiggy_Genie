import { NextResponse } from 'next/server';
import { healthResponseSchema } from '@twiggy/contracts';

export function GET() {
  const payload = healthResponseSchema.parse({
    status: 'ok',
    service: 'twiggy-web',
    timestamp: new Date().toISOString(),
  });
  return NextResponse.json(payload, { status: 200 });
}
