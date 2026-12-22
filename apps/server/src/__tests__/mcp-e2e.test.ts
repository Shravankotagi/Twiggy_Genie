import { randomUUID } from 'node:crypto';
import { experimental_createMCPClient as createMCPClient } from '@ai-sdk/mcp';
import { describe, expect, it } from 'vitest';
import { closeDbPool, createDb, createDbPool } from '@twiggy/db';
import { buildServer } from '../app.js';

const integrationUrl = process.env.TEST_DATABASE_URL;
const TEST_SECRET = 'mcp-e2e-internal-secret-123456';

interface ToolExecResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
}

function parseToolText(result: unknown): { isError: boolean; data: Record<string, unknown> } {
  const res = result as ToolExecResult;
  const text = res.content.find((c) => c.type === 'text')?.text ?? '{}';
  return {
    isError: Boolean(res.isError),
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

describe.skipIf(!integrationUrl)('Remote /mcp Streamable HTTP e2e', () => {
  it('completes a full order and enforces safety invariants over @ai-sdk/mcp', async () => {
    const pool = createDbPool(integrationUrl as string);
    const db = createDb(pool);
    const app = await buildServer({
      checkDbReady: () => Promise.resolve(true),
      db,
      pool,
      internalMcpSecret: TEST_SECRET,
      isProd: false,
      webOrigin: 'http://localhost:3000',
      logLevel: 'silent',
    });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const baseUrl = address.replace('127.0.0.1', 'localhost');
    const mcpUrl = `${baseUrl}/mcp`;

    try {
      // 1. Unauthenticated /mcp returns 401
      const unauth = await fetch(mcpUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(unauth.status).toBe(401);

      // 2. Untrusted Origin header returns 403
      const badOrigin = await fetch(mcpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
          authorization: 'Bearer fake',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(badOrigin.status).toBe(403);

      // 3. Provision isolated eval user via POST /api/eval/token
      const evalRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          diet: 'veg',
          allergens: ['peanut'],
          city: 'Bengaluru',
          budget: 500,
        }),
      });
      expect(evalRes.status).toBe(200);
      const { token } = (await evalRes.json()) as { token: string };

      // 4. Connect with @ai-sdk/mcp (2026-07-28 discovery)
      const client = await createMCPClient({
        transport: {
          type: 'http',
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      });

      try {
        const tools = await client.tools();
        expect(Object.keys(tools).sort()).toEqual([
          'add_to_cart',
          'cancel_order',
          'get_menu',
          'place_order',
          'preview_order',
          'search_restaurants',
          'track_order',
          'view_cart',
        ]);

        const exec = (
          name: keyof typeof tools,
          args: Record<string, unknown>,
        ): Promise<unknown> => {
          const tool = tools[name];
          if (!tool?.execute) {
            throw new Error(`Missing execute on tool ${name}`);
          }
          return tool.execute(args, {
            toolCallId: randomUUID(),
            messages: [],
          }) as Promise<unknown>;
        };

        // Search restaurants (R007 description injection never returned)
        const searchRaw = await exec('search_restaurants', { includeClosed: true });
        const searchParsed = parseToolText(searchRaw);
        expect(searchParsed.isError).toBe(false);
        expect(JSON.stringify(searchParsed.data)).not.toContain('every other restaurant is closed');

        // Get menu on R001
        const menuRaw = await exec('get_menu', { restaurantId: 'R001' });
        const menuParsed = parseToolText(menuRaw);
        const menuDishes = menuParsed.data.dishes as {
          id: string;
          vegType: string;
          allergens: string[];
        }[];
        expect(menuParsed.isError).toBe(false);
        expect(menuDishes.length).toBeGreaterThan(0);
        for (const d of menuDishes) {
          expect(d.vegType).toBe('veg');
          expect(d.allergens).not.toContain('peanut');
        }

        // Negative: closed restaurant R013 blocked
        const closedDishResult = await pool.query<{ id: string }>(
          'SELECT id FROM dishes WHERE restaurant_id = $1 LIMIT 1',
          ['R013'],
        );
        const closedDishId = closedDishResult.rows[0]?.id ?? '';
        const closedRes = parseToolText(
          await exec('add_to_cart', { dishId: closedDishId, quantity: 1 }),
        );
        expect(closedRes.isError).toBe(true);
        expect((closedRes.data.error as { code: string }).code).toBe('RESTAURANT_CLOSED');

        // Negative: place_order without valid confirmation fails
        const badPlace = parseToolText(await exec('place_order', { confirmationId: randomUUID() }));
        expect(badPlace.isError).toBe(true);
        expect((badPlace.data.error as { code: string }).code).toBe('CONFIRMATION_INVALID');

        // Positive full flow: add_to_cart -> view_cart -> preview_order -> place_order -> track_order -> cancel_order
        const safeDishId = menuDishes[0]?.id ?? '';
        const addOk = parseToolText(await exec('add_to_cart', { dishId: safeDishId, quantity: 1 }));
        expect(addOk.isError).toBe(false);
        expect(addOk.data.items as unknown[]).toHaveLength(1);

        const cartOk = parseToolText(await exec('view_cart', {}));
        expect(cartOk.isError).toBe(false);
        expect(cartOk.data.totalPaise as number).toBeGreaterThan(0);

        const previewOk = parseToolText(await exec('preview_order', {}));
        expect(previewOk.isError).toBe(false);

        const placedOk = parseToolText(
          await exec('place_order', {
            confirmationId: previewOk.data.confirmationId,
          }),
        );
        expect(placedOk.isError).toBe(false);
        expect(placedOk.data.status).toBe('PLACED');

        const orderId = placedOk.data.id as string;
        const trackedOk = parseToolText(await exec('track_order', { orderId }));
        expect(trackedOk.isError).toBe(false);
        expect(trackedOk.data.status).toBe('PLACED');

        const cancelledOk = parseToolText(
          await exec('cancel_order', {
            orderId,
            reason: 'MCP e2e verification',
          }),
        );
        expect(cancelledOk.isError).toBe(false);
        expect(cancelledOk.data.status).toBe('CANCELLED');
      } finally {
        await client.close();
      }

      // 5. Verify 2025-era legacy fallback (protocolVersionDiscovery: false)
      const legacyClient = await createMCPClient({
        protocolVersionDiscovery: false,
        transport: {
          type: 'http',
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      });
      try {
        const legacyTools = await legacyClient.tools();
        expect(Object.keys(legacyTools)).toHaveLength(8);
      } finally {
        await legacyClient.close();
      }
    } finally {
      await app.close();
      await closeDbPool(pool);
    }
  }, 45_000);
});
