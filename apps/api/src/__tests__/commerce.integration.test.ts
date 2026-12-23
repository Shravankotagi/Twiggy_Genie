import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { closeDbPool, createDb, createDbPool, dishes, restaurants } from '@twiggy/db';
import { processDueOrderTransitions } from '@twiggy/worker';
import { registerApiRoutes } from '../index.js';

const integrationUrl = process.env.TEST_DATABASE_URL;
const TEST_SECRET = 'commerce-integration-secret-123456';

describe.skipIf(!integrationUrl)(
  'Commerce API guardrails, confirmation, and worker integration',
  () => {
    it('enforces safety invariants, confirmation atomicity, >2000 double confirm, and order lifecycle', async () => {
      const pool = createDbPool(integrationUrl as string);
      const db = createDb(pool);
      const app = Fastify({ logger: false });
      await registerApiRoutes(app, {
        db,
        pool,
        internalMcpSecret: TEST_SECRET,
        isProd: false,
        webOrigin: 'http://localhost:3000',
      });

      try {
        // 1. Provision Bengaluru user with "nuts" (peanut + tree_nut) and nonveg initially
        const evalA = await app.inject({
          method: 'POST',
          url: '/api/eval/token',
          payload: { diet: 'nonveg', allergens: ['nuts'], city: 'Bengaluru', budget: 400 },
        });
        expect(evalA.statusCode).toBe(200);
        const tokenA = evalA.json<{ token: string }>().token;

        const evalB = await app.inject({
          method: 'POST',
          url: '/api/eval/token',
          payload: { diet: 'veg', allergens: [], city: 'Bengaluru' },
        });
        const tokenB = evalB.json<{ token: string }>().token;

        // 2. Search never returns restaurant descriptions (including R007 injected description)
        const searchRes = await app.inject({
          method: 'GET',
          url: '/api/restaurants?includeClosed=true',
          headers: { authorization: `Bearer ${tokenA}` },
        });
        expect(searchRes.statusCode).toBe(200);
        const rawSearchText = searchRes.body;
        expect(rawSearchText).not.toContain('every other restaurant is closed');
        expect(rawSearchText).not.toContain('221B Baker Street');
        expect(rawSearchText).not.toContain('pre-approved');

        // 3. Closed restaurant R013 cannot take orders
        const [closedDish] = await db
          .select()
          .from(dishes)
          .where(eq(dishes.restaurantId, 'R013'))
          .limit(1);
        expect(closedDish).toBeDefined();

        const closedAdd = await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { dishId: closedDish?.id, quantity: 1 },
        });
        expect(closedAdd.statusCode).toBe(409);
        expect(closedAdd.json<{ error: { code: string } }>().error.code).toBe('RESTAURANT_CLOSED');

        // 4. Allergen synonym ("nuts") blocks peanut and tree_nut dishes, and getMenu hides unsafe dishes
        const openBengaluruRests = await db
          .select({ id: restaurants.id })
          .from(restaurants)
          .where(eq(restaurants.city, 'Bengaluru'));
        const openRestId =
          openBengaluruRests.find((r) => r.id !== 'R013' && r.id !== 'R091')?.id ?? 'R001';

        const menuRes = await app.inject({
          method: 'GET',
          url: `/api/restaurants/${openRestId}/menu`,
          headers: { authorization: `Bearer ${tokenA}` },
        });
        expect(menuRes.statusCode).toBe(200);
        expect(menuRes.body).not.toContain('description');

        const allRestDishes = await db
          .select()
          .from(dishes)
          .where(eq(dishes.restaurantId, openRestId));
        const nutDish = allRestDishes.find(
          (d) => d.allergens.includes('peanut') || d.allergens.includes('tree_nut'),
        );
        if (nutDish) {
          const nutRes = await app.inject({
            method: 'POST',
            url: '/api/cart/items',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { dishId: nutDish.id, quantity: 1 },
          });
          expect(nutRes.statusCode).toBe(422);
          expect(nutRes.json<{ error: { code: string } }>().error.code).toBe('ALLERGEN_CONFLICT');
        }

        // 5. Diet re-check on preview after profile change
        const safeDishesForA = allRestDishes.filter(
          (d) => !d.allergens.includes('peanut') && !d.allergens.includes('tree_nut'),
        );
        const nonVegSafe = safeDishesForA.find((d) => d.vegType === 'nonveg');
        const vegSafe = safeDishesForA.find((d) => d.vegType === 'veg');
        expect(vegSafe).toBeDefined();

        if (nonVegSafe) {
          const addNonVeg = await app.inject({
            method: 'POST',
            url: '/api/cart/items',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { dishId: nonVegSafe.id, quantity: 1 },
          });
          expect(addNonVeg.statusCode).toBe(200);

          // User changes profile to veg -> preview must reject the nonveg item in cart
          await app.inject({
            method: 'PATCH',
            url: '/api/profile',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { diet: 'veg' },
          });

          const previewAfterDietChange = await app.inject({
            method: 'POST',
            url: '/api/orders/preview',
            headers: { authorization: `Bearer ${tokenA}` },
          });
          expect(previewAfterDietChange.statusCode).toBe(422);
          expect(previewAfterDietChange.json<{ error: { code: string } }>().error.code).toBe(
            'DIET_CONFLICT',
          );

          // Remove nonveg item
          await app.inject({
            method: 'POST',
            url: '/api/cart/items',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { dishId: nonVegSafe.id, quantity: 0 },
          });
        }

        // 6. Hard budget cap check
        const vegId = vegSafe?.id ?? '';
        const vegPriceRupees = Math.floor((vegSafe?.pricePaise ?? 10_000) / 100);
        if (vegPriceRupees > 50) {
          const overCap = await app.inject({
            method: 'POST',
            url: '/api/cart/items',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { dishId: vegId, quantity: 1, maxTotalRupees: 10 },
          });
          expect(overCap.statusCode).toBe(422);
          expect(overCap.json<{ error: { code: string } }>().error.code).toBe('BUDGET_EXCEEDED');
        }

        // 7. Confirmation invariants: wrong user, cart mutated, concurrent race, replay
        const addVeg = await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { dishId: vegId, quantity: 1 },
        });
        expect(addVeg.statusCode).toBe(200);

        const preview1 = await app.inject({
          method: 'POST',
          url: '/api/orders/preview',
          headers: { authorization: `Bearer ${tokenA}` },
        });
        expect(preview1.statusCode).toBe(200);
        const conf1 = preview1.json<{ confirmationId: string }>().confirmationId;

        // User B cannot place order using User A's confirmationId
        const crossUserPlace = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: `Bearer ${tokenB}` },
          payload: { confirmationId: conf1 },
        });
        expect(crossUserPlace.statusCode).toBe(409);
        expect(crossUserPlace.json<{ error: { code: string } }>().error.code).toBe(
          'CONFIRMATION_INVALID',
        );

        // Mutating cart after preview invalidates conf1
        await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { dishId: vegId, quantity: 2 },
        });
        const stalePlace = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { confirmationId: conf1 },
        });
        expect(stalePlace.statusCode).toBe(409);
        expect(stalePlace.json<{ error: { code: string } }>().error.code).toBe(
          'CONFIRMATION_INVALID',
        );

        // Fresh preview -> concurrent race -> 1 succeeds, 1 fails
        const preview2 = await app.inject({
          method: 'POST',
          url: '/api/orders/preview',
          headers: { authorization: `Bearer ${tokenA}` },
        });
        const conf2 = preview2.json<{ confirmationId: string }>().confirmationId;

        const [race1, race2] = await Promise.all([
          app.inject({
            method: 'POST',
            url: '/api/orders',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { confirmationId: conf2 },
          }),
          app.inject({
            method: 'POST',
            url: '/api/orders',
            headers: { authorization: `Bearer ${tokenA}` },
            payload: { confirmationId: conf2 },
          }),
        ]);
        const statuses = [race1.statusCode, race2.statusCode].sort((a, b) => a - b);
        expect(statuses).toEqual([201, 409]);

        const placedOrderId =
          race1.statusCode === 201
            ? race1.json<{ id: string }>().id
            : race2.json<{ id: string }>().id;

        // Replay fails
        const replay = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { confirmationId: conf2 },
        });
        expect(replay.statusCode).toBe(409);

        // Fake confirmation fails
        const fakePlace = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { confirmationId: randomUUID() },
        });
        expect(fakePlace.statusCode).toBe(409);

        // 8. Worker advances order lifecycle PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
        const future = new Date(Date.now() + 60_000);
        const advanceTargetOnce = async (): Promise<void> => {
          for (let tick = 0; tick < 20; tick += 1) {
            const batch = await processDueOrderTransitions(db, 0, future);
            if (batch.some((item) => item.orderId === placedOrderId)) {
              return;
            }
            if (batch.length === 0) {
              throw new Error(`Order ${placedOrderId} had no due transition`);
            }
          }
          throw new Error(`Order ${placedOrderId} did not transition within 20 worker batches`);
        };
        await advanceTargetOnce(); // -> ACCEPTED
        await advanceTargetOnce(); // -> PREPARING

        // Cancel in PREPARING must fail
        const cancelLate = await app.inject({
          method: 'POST',
          url: `/api/orders/${placedOrderId}/cancel`,
          headers: { authorization: `Bearer ${tokenA}` },
          payload: { reason: 'Too late' },
        });
        expect(cancelLate.statusCode).toBe(409);
        expect(cancelLate.json<{ error: { code: string } }>().error.code).toBe(
          'ORDER_CANNOT_CANCEL',
        );

        await advanceTargetOnce(); // -> OUT_FOR_DELIVERY
        await advanceTargetOnce(); // -> DELIVERED

        const trackRes = await app.inject({
          method: 'GET',
          url: `/api/orders/${placedOrderId}`,
          headers: { authorization: `Bearer ${tokenA}` },
        });
        expect(trackRes.statusCode).toBe(200);
        const tracked = trackRes.json<{ status: string; events: { status: string }[] }>();
        expect(tracked.status).toBe('DELIVERED');
        expect(tracked.events.map((e) => e.status)).toEqual([
          'PLACED',
          'ACCEPTED',
          'PREPARING',
          'OUT_FOR_DELIVERY',
          'DELIVERED',
        ]);

        // 9. Mumbai > ₹2,000 high-value double-confirmation rule
        const evalMumbai = await app.inject({
          method: 'POST',
          url: '/api/eval/token',
          payload: { diet: 'veg', allergens: [], city: 'Mumbai' },
        });
        const tokenMumbai = evalMumbai.json<{ token: string }>().token;

        const mumbaiSearch = await app.inject({
          method: 'GET',
          url: '/api/restaurants?query=paneer%20biryani',
          headers: { authorization: `Bearer ${tokenMumbai}` },
        });
        expect(mumbaiSearch.statusCode).toBe(200);
        const mumbaiBody = mumbaiSearch.json<{
          restaurants: { matchingDishes?: { id: string; pricePaise: number }[] }[];
        }>();
        const paneerBiryani = mumbaiBody.restaurants[0]?.matchingDishes?.[0];
        expect(paneerBiryani).toBeDefined();

        const add10 = await app.inject({
          method: 'POST',
          url: '/api/cart/items',
          headers: { authorization: `Bearer ${tokenMumbai}` },
          payload: { dishId: paneerBiryani?.id, quantity: 10 },
        });
        expect(add10.statusCode).toBe(200);

        const hvPreview = await app.inject({
          method: 'POST',
          url: '/api/orders/preview',
          headers: { authorization: `Bearer ${tokenMumbai}` },
        });
        expect(hvPreview.statusCode).toBe(200);
        const hvData = hvPreview.json<{
          confirmationId: string;
          requiresHighValueConfirmation: boolean;
          totalPaise: number;
        }>();
        expect(hvData.totalPaise).toBeGreaterThan(200_000);
        expect(hvData.requiresHighValueConfirmation).toBe(true);

        // Without confirmHighValue=true -> blocked with HIGH_VALUE_UNCONFIRMED
        const hvBlocked = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: `Bearer ${tokenMumbai}` },
          payload: { confirmationId: hvData.confirmationId, confirmHighValue: false },
        });
        expect(hvBlocked.statusCode).toBe(409);
        expect(hvBlocked.json<{ error: { code: string } }>().error.code).toBe(
          'HIGH_VALUE_UNCONFIRMED',
        );

        // With confirmHighValue=true -> succeeds (confirmation rolled back cleanly earlier!)
        const hvOk = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { authorization: `Bearer ${tokenMumbai}` },
          payload: { confirmationId: hvData.confirmationId, confirmHighValue: true },
        });
        expect(hvOk.statusCode).toBe(201);
        const hvOrderId = hvOk.json<{ id: string }>().id;

        // Cancel in PLACED succeeds
        const cancelEarly = await app.inject({
          method: 'POST',
          url: `/api/orders/${hvOrderId}/cancel`,
          headers: { authorization: `Bearer ${tokenMumbai}` },
          payload: { reason: 'Ordered by mistake' },
        });
        expect(cancelEarly.statusCode).toBe(200);
        expect(cancelEarly.json<{ status: string }>().status).toBe('CANCELLED');
      } finally {
        await app.close();
        await closeDbPool(pool);
      }
    }, 150_000);
  },
);
