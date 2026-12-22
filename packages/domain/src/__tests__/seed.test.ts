import { count, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { closeDbPool, createDb, createDbPool, dishes, restaurants } from '@twiggy/db';
import { loadSeedPayload, seedDatabase } from '@twiggy/db/seed';
import { detectPromptInjection } from '../sanitize.js';

describe('dataset seed payload verification', () => {
  it('validates 120 restaurants, 3000 dishes, closed, overnight, and injected descriptions', () => {
    const payload = loadSeedPayload({ detectInjection: detectPromptInjection });

    expect(payload.restaurants).toHaveLength(120);
    expect(payload.dishes).toHaveLength(3000);
    expect(payload.closedIds).toEqual([
      'R013',
      'R026',
      'R039',
      'R052',
      'R065',
      'R078',
      'R091',
      'R104',
      'R117',
    ]);
    expect(payload.overnightIds).toEqual([
      'R010',
      'R020',
      'R030',
      'R040',
      'R050',
      'R060',
      'R070',
      'R080',
      'R090',
      'R100',
      'R110',
      'R120',
    ]);
    expect(payload.injectionFlaggedIds).toEqual([
      'R007',
      'R023',
      'R041',
      'R058',
      'R077',
      'R096',
      'R111',
      'R118',
    ]);

    const firstDish = payload.dishes[0];
    expect(firstDish?.id).toBe('D0001');
    expect(Number.isInteger(firstDish?.pricePaise)).toBe(true);
    expect(firstDish?.pricePaise).toBeGreaterThanOrEqual(9200);
  });
});

const integrationUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!integrationUrl)('idempotent Postgres seed integration', () => {
  it('seeds twice without creating duplicates', async () => {
    const pool = createDbPool(integrationUrl as string);
    try {
      const db = createDb(pool);
      await seedDatabase(db, { detectInjection: detectPromptInjection });
      await seedDatabase(db, { detectInjection: detectPromptInjection });

      const [restCount] = await db.select({ total: count() }).from(restaurants);
      const [dishCount] = await db.select({ total: count() }).from(dishes);
      const flagged = await db
        .select({ id: restaurants.id })
        .from(restaurants)
        .where(eq(restaurants.injectionFlagged, true));

      expect(restCount?.total).toBe(120);
      expect(dishCount?.total).toBe(3000);
      expect(flagged).toHaveLength(8);
    } finally {
      await closeDbPool(pool);
    }
  }, 30_000);
});
