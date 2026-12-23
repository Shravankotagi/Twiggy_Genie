import { describe, expect, it } from 'vitest';
import { buildServer } from '../app.js';

describe('server health and readiness', () => {
  it('GET /health returns 200 ok', async () => {
    const app = await buildServer({
      checkDbReady: () => Promise.resolve(true),
      logLevel: 'silent',
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ status: string; service: string }>();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('twiggy-server');
    await app.close();
  });

  it('GET /ready returns 200 when DB is up and 503 when DB is down', async () => {
    const readyApp = await buildServer({
      checkDbReady: () => Promise.resolve(true),
      logLevel: 'silent',
    });
    const okRes = await readyApp.inject({
      method: 'GET',
      url: '/ready',
      headers: { 'x-request-id': 'req-trace-123' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['x-request-id']).toBe('req-trace-123');
    expect(okRes.json<{ status: string; db: string }>()).toMatchObject({
      status: 'ready',
      db: 'up',
    });

    const metricsRes = await readyApp.inject({ method: 'GET', url: '/metrics' });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json<{ requests: number; status5xx: number }>().requests).toBeGreaterThan(0);
    await readyApp.close();

    const downApp = await buildServer({
      checkDbReady: () => Promise.resolve(false),
      logLevel: 'silent',
    });
    const failRes = await downApp.inject({ method: 'GET', url: '/ready' });
    expect(failRes.statusCode).toBe(503);
    expect(failRes.json<{ status: string; db: string }>()).toMatchObject({
      status: 'not_ready',
      db: 'down',
    });
    await downApp.close();
  });
});
