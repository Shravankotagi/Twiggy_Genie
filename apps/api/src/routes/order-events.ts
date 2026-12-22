import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { DomainError, trackOrder } from '@twiggy/domain';
import { createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

const orderIdParamSchema = z.object({
  id: z.uuid(),
});

const orderNotifyPayloadSchema = z.object({
  orderId: z.uuid(),
  userId: z.uuid(),
  status: z.string(),
  note: z.string().nullable().optional(),
  createdAt: z.string(),
});

type Subscriber = (payload: z.infer<typeof orderNotifyPayloadSchema>) => void;

/**
 * Maintains a single dedicated Postgres LISTEN client on `order_events`
 * and fans out notifications in-memory to matching SSE connections.
 */
class OrderEventListener {
  private client: PoolClient | null = null;
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private connecting: Promise<void> | null = null;

  constructor(private readonly pool: Pool) {}

  private async ensureConnected(): Promise<void> {
    if (this.client) {
      return;
    }
    if (this.connecting) {
      return this.connecting;
    }

    this.connecting = (async () => {
      const client = await this.pool.connect();
      client.on('notification', (msg) => {
        if (msg.channel !== 'order_events' || !msg.payload) {
          return;
        }
        try {
          const parsed = orderNotifyPayloadSchema.safeParse(JSON.parse(msg.payload));
          if (!parsed.success) {
            return;
          }
          const listeners = this.subscribers.get(parsed.data.orderId);
          if (!listeners) {
            return;
          }
          for (const cb of listeners) {
            cb(parsed.data);
          }
        } catch {
          // Ignore malformed notification payloads
        }
      });

      client.on('error', () => {
        this.client = null;
        try {
          client.release(true);
        } catch {
          // Ignore release errors
        }
      });

      await client.query('LISTEN order_events');
      this.client = client;
    })();

    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  public async subscribe(orderId: string, cb: Subscriber): Promise<() => void> {
    await this.ensureConnected();
    let set = this.subscribers.get(orderId);
    if (!set) {
      set = new Set();
      this.subscribers.set(orderId, set);
    }
    set.add(cb);

    return () => {
      const current = this.subscribers.get(orderId);
      if (!current) {
        return;
      }
      current.delete(cb);
      if (current.size === 0) {
        this.subscribers.delete(orderId);
      }
    };
  }

  public close(): void {
    if (this.client) {
      try {
        this.client.release();
      } catch {
        // Ignore close errors
      }
      this.client = null;
    }
    this.subscribers.clear();
  }
}

export function registerOrderEventRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const authGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: false });
  const listener = opts.pool ? new OrderEventListener(opts.pool) : null;

  if (listener) {
    app.addHook('onClose', () => {
      listener.close();
    });
  }

  app.get('/api/orders/:id/events', { preHandler: authGuard }, async (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const userId = req.authUser.userId;
    const { id } = orderIdParamSchema.parse(req.params);
    const initialOrder = await trackOrder(opts.db, userId, id);

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const writeEvent = (event: string, data: unknown): void => {
      if (!raw.writableEnded) {
        raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    writeEvent('snapshot', initialOrder);

    if (initialOrder.status === 'DELIVERED' || initialOrder.status === 'CANCELLED' || !listener) {
      raw.end();
      return;
    }

    const unsubscribe = await listener.subscribe(id, (payload) => {
      if (payload.userId !== userId) {
        return;
      }
      writeEvent('order_status', payload);
      if (payload.status === 'DELIVERED' || payload.status === 'CANCELLED') {
        cleanup();
      }
    });

    const keepalive = setInterval(() => {
      if (!raw.writableEnded) {
        raw.write(': keepalive\n\n');
      }
    }, 15_000);
    keepalive.unref();

    const cleanup = (): void => {
      clearInterval(keepalive);
      unsubscribe();
      if (!raw.writableEnded) {
        raw.end();
      }
    };

    req.raw.on('close', cleanup);
  });
}
