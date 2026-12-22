import { parseServerEnv } from '@twiggy/config';
import { checkDbHealth, closeDbPool, createDb, createDbPool } from '@twiggy/db';
import { startOrderWorker } from '@twiggy/worker';
import { buildServer } from './app.js';

async function main(): Promise<void> {
  const env = parseServerEnv();
  const pool = createDbPool(env.DATABASE_URL);
  const db = createDb(pool);
  const worker = startOrderWorker();

  const app = await buildServer({
    checkDbReady: () => checkDbHealth(pool),
    db,
    internalMcpSecret: env.MCP_INTERNAL_TOKEN_SECRET,
    isProd: env.NODE_ENV === 'production',
    webOrigin: env.WEB_ORIGIN,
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
