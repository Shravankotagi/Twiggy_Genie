import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema/index.js';

export * from './schema/index.js';

export type Database = NodePgDatabase<typeof schema>;

function shouldUseSsl(connectionString: string): boolean {
  return (
    connectionString.includes('supabase.co') ||
    connectionString.includes('supabase.com') ||
    connectionString.includes('sslmode=require')
  );
}

/** Create a Postgres connection pool configured for local Docker or Supabase Session Pooler. */
export function createDbPool(connectionString: string): Pool {
  const config: PoolConfig = {
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };

  if (shouldUseSsl(connectionString)) {
    config.ssl = { rejectUnauthorized: false };
  }

  return new Pool(config);
}

/** Create a Drizzle ORM database instance bound to the schema. */
export function createDb(pool: Pool): Database {
  return drizzle(pool, { schema });
}

/** Verify database connectivity with a lightweight SELECT 1 probe. */
export async function checkDbHealth(pool: Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

/** Gracefully close the database pool. */
export async function closeDbPool(pool: Pool): Promise<void> {
  await pool.end();
}
