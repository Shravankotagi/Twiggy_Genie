import { parseServerEnv } from '@twiggy/config';
import { checkDbHealth, closeDbPool, createDb, createDbPool } from '@twiggy/db';
import { startOrderWorker } from '@twiggy/worker';
import { buildServer } from './app.js';

async function main(): Promise<void> {
  const env = parseServerEnv();
  const pool = createDbPool(env.DATABASE_URL);
  const db = createDb(pool);

  const app = await buildServer({
    checkDbReady: () => checkDbHealth(pool),
    db,
    pool,
    internalMcpSecret: env.MCP_INTERNAL_TOKEN_SECRET,
    isProd: env.NODE_ENV === 'production',
    webOrigin: env.WEB_ORIGIN,
    domainConfig: {
      enforceOpenHours: env.ENFORCE_OPEN_HOURS,
      etaRoadFactor: env.ETA_ROAD_FACTOR,
      etaSpeedKmh: env.ETA_SPEED_KMH,
    },
    logLevel: env.LOG_LEVEL,
  });

  const worker = startOrderWorker({
    db,
    onError: (err) => {
      app.log.error({ err }, 'Order worker tick failed');
    },
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down server gracefully');
    const forceTimer = setTimeout(() => {
      app.log.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    worker.stop();
    await app.close();
    await closeDbPool(pool);
    clearTimeout(forceTimer);
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
}

main().catch((err: unknown) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
