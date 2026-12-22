import { parseServerEnv } from '@twiggy/config';
import { checkDbHealth, closeDbPool, createDbPool } from '@twiggy/db';
import { startOrderWorker } from '@twiggy/worker';
import { buildServer } from './app.js';

async function main(): Promise<void> {
  const env = parseServerEnv();
  const pool = createDbPool(env.DATABASE_URL);
  const worker = startOrderWorker();

  const app = buildServer({
    checkDbReady: () => checkDbHealth(pool),
    logLevel: env.LOG_LEVEL,
  });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down server');
    worker.stop();
    await app.close();
    await closeDbPool(pool);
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
