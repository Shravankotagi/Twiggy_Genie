import { eq, sql } from 'drizzle-orm';
import type { OrderStatus } from '@twiggy/contracts';
import { orderEvents, orders, type Database } from '@twiggy/db';
import { DEFAULT_ORDER_TRANSITION_DELAY_MS } from '@twiggy/domain';

export const ORDER_EVENT_CHANNEL = 'order_events';

const NEXT_STATUS: Partial<Record<OrderStatus, { next: OrderStatus; note: string }>> = {
  PLACED: { next: 'ACCEPTED', note: 'Restaurant accepted your order' },
  ACCEPTED: { next: 'PREPARING', note: 'Kitchen is preparing your order' },
  PREPARING: { next: 'OUT_FOR_DELIVERY', note: 'Delivery partner is on the way' },
  OUT_FOR_DELIVERY: { next: 'DELIVERED', note: 'Order delivered' },
};

export interface TransitionedOrder {
  orderId: string;
  userId: string;
  status: OrderStatus;
  note: string;
  createdAt: string;
}

/**
 * Claim due orders with FOR UPDATE SKIP LOCKED, advance each one state,
 * insert an order_events row, and emit Postgres NOTIFY for SSE listeners.
 */
export async function processDueOrderTransitions(
  db: Database,
  transitionDelayMs = DEFAULT_ORDER_TRANSITION_DELAY_MS,
  nowUtc = new Date(),
): Promise<TransitionedOrder[]> {
  return db.transaction(async (tx) => {
    const claimed = await tx.execute<{
      id: string;
      user_id: string;
      status: string;
    }>(sql`
      SELECT id, user_id, status
      FROM orders
      WHERE next_transition_at IS NOT NULL
        AND next_transition_at <= ${nowUtc}
        AND status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')
      ORDER BY next_transition_at ASC
      LIMIT 25
      FOR UPDATE SKIP LOCKED
    `);

    const results: TransitionedOrder[] = [];

    for (const row of claimed.rows) {
      const transition = NEXT_STATUS[row.status as OrderStatus];
      if (!transition) {
        continue;
      }

      const nextTransitionAt =
        transition.next === 'DELIVERED' ? null : new Date(nowUtc.getTime() + transitionDelayMs);

      await tx
        .update(orders)
        .set({
          status: transition.next,
          nextTransitionAt,
          updatedAt: nowUtc,
        })
        .where(eq(orders.id, row.id));

      const [eventRow] = await tx
        .insert(orderEvents)
        .values({
          orderId: row.id,
          status: transition.next,
          note: transition.note,
          createdAt: nowUtc,
        })
        .returning();

      const eventPayload: TransitionedOrder = {
        orderId: row.id,
        userId: row.user_id,
        status: transition.next,
        note: transition.note,
        createdAt: (eventRow?.createdAt ?? nowUtc).toISOString(),
      };

      await tx.execute(
        sql`SELECT pg_notify(${ORDER_EVENT_CHANNEL}, ${JSON.stringify(eventPayload)})`,
      );
      results.push(eventPayload);
    }

    return results;
  });
}
