import { closeDbPool, createDb, createDbPool } from '@twiggy/db';
import { seedDatabase } from '@twiggy/db/seed';
import { detectPromptInjection } from './sanitize.js';

async function runCli(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required to run seed');
  }
  const pool = createDbPool(databaseUrl);
  try {
    const db = createDb(pool);
    const summary = await seedDatabase(db, { detectInjection: detectPromptInjection });
    console.log('Seed completed:', JSON.stringify(summary));
  } finally {
    await closeDbPool(pool);
  }
}

runCli().catch((err: unknown) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
