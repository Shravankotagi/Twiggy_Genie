'use client';

import { useEffect, useState } from 'react';
import type { OrderResponse, OrderStatus } from '@twiggy/contracts';
import { formatRupees, readApiError } from '@/lib/client-api';

const STEPS: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

interface OrderTrackerProps {
  order: OrderResponse;
  csrfToken: string;
  onOrderUpdated: (updated: OrderResponse) => void;
}

export function OrderTracker({ order, csrfToken, onOrderUpdated }: OrderTrackerProps) {
  const [liveStatus, setLiveStatus] = useState<OrderStatus>(order.status);
  const [events, setEvents] = useState(order.events);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  useEffect(() => {
    setLiveStatus(order.status);
    setEvents(order.events);
  }, [order]);

  useEffect(() => {
    if (liveStatus === 'DELIVERED' || liveStatus === 'CANCELLED') {
      return;
    }

    const source = new EventSource(`/api/bff/orders/${order.id}/events`);
    source.addEventListener('snapshot', (ev) => {
      const parsed = JSON.parse((ev as MessageEvent<string>).data) as OrderResponse;
      setLiveStatus(parsed.status);
      setEvents(parsed.events);
      onOrderUpdated(parsed);
    });
    source.addEventListener('order_status', (ev) => {
      const parsed = JSON.parse((ev as MessageEvent<string>).data) as {
        status: OrderStatus;
        note?: string;
        createdAt: string;
      };
      setLiveStatus(parsed.status);
      setEvents((prev) => [
        ...prev,
        {
          id: `${parsed.createdAt}-${parsed.status}`,
          status: parsed.status,
          note: parsed.note ?? null,
          createdAt: parsed.createdAt,
        },
      ]);
    });

    return () => {
      source.close();
    };
  }, [order.id, liveStatus, onOrderUpdated]);

  async function handleCancel() {
    setCancelError(null);
    setCancelling(true);
    try {
      const res = await fetch(`/api/bff/orders/${order.id}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': csrfToken,
        },
        body: JSON.stringify({ reason: 'Cancelled by user in chat' }),
      });
      if (!res.ok) {
        setCancelError(await readApiError(res, 'Could not cancel order'));
        return;
      }
      const updated = (await res.json()) as OrderResponse;
      setLiveStatus(updated.status);
      setEvents(updated.events);
      onOrderUpdated(updated);
    } finally {
      setCancelling(false);
    }
  }

  const activeIdx = STEPS.indexOf(liveStatus);
  const canCancel = liveStatus === 'PLACED' || liveStatus === 'ACCEPTED';

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="text-[11px] font-semibold uppercase tracking-wide text-orange-600">
            Live Order Tracking
          </span>
          <h3 className="text-sm font-bold text-neutral-900">{order.restaurantName}</h3>
          <p className="text-xs text-neutral-500">
            {formatRupees(order.totalPaise)} · ETA {order.etaMinutes} min
          </p>
        </div>
        <span
          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
            liveStatus === 'CANCELLED'
              ? 'bg-red-100 text-red-700'
              : liveStatus === 'DELIVERED'
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-orange-100 text-orange-700'
          }`}
        >
          {liveStatus}
        </span>
      </div>

      {liveStatus !== 'CANCELLED' && (
        <div className="mt-4 grid grid-cols-5 gap-1">
          {STEPS.map((step, idx) => {
            const done = activeIdx >= idx;
            return (
              <div key={step} className="flex flex-col items-center gap-1">
                <div
                  className={`h-1.5 w-full rounded-full ${
                    done ? 'bg-orange-600' : 'bg-neutral-200'
                  }`}
                />
                <span className="text-[9px] font-medium text-neutral-500">
                  {step.replace(/_/g, ' ')}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <ul className="mt-3 space-y-1 text-xs text-neutral-600">
        {events.map((ev) => (
          <li key={ev.id} className="flex items-center justify-between gap-2">
            <span>
              <strong className="text-neutral-800">{ev.status}</strong>
              {ev.note ? ` — ${ev.note}` : ''}
            </span>
            <span className="shrink-0 text-[10px] text-neutral-400">
              {new Date(ev.createdAt).toLocaleTimeString()}
            </span>
          </li>
        ))}
      </ul>

      {cancelError && <p className="mt-2 text-xs text-red-600">{cancelError}</p>}

      {canCancel && (
        <button
          type="button"
          disabled={cancelling}
          onClick={() => {
            void handleCancel();
          }}
          className="mt-3 w-full rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
        >
          {cancelling ? 'Cancelling…' : 'Cancel Order'}
        </button>
      )}
    </section>
  );
}
