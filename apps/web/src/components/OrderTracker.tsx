'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { OrderResponse, OrderStatus } from '@/lib/contracts';
import { formatRupees, readApiError } from '@/lib/client-api';
import { ORDER_STATUS_LABELS } from '@/lib/ui-labels';

const STEPS: readonly { status: OrderStatus; short: string }[] = [
  { status: 'PLACED', short: 'Placed' },
  { status: 'ACCEPTED', short: 'Accepted' },
  { status: 'PREPARING', short: 'Preparing' },
  { status: 'OUT_FOR_DELIVERY', short: 'On way' },
  { status: 'DELIVERED', short: 'Delivered' },
];

interface OrderTrackerProps {
  order: OrderResponse;
  csrfToken: string;
  onOrderUpdated: (updated: OrderResponse) => void;
}

export function OrderTracker({ order, csrfToken, onOrderUpdated }: OrderTrackerProps) {
  const [liveStatus, setLiveStatus] = useState<OrderStatus>(order.status);
  const [events, setEvents] = useState(order.events);
  const [streamMode, setStreamMode] = useState<'live' | 'polling'>('live');
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const onOrderUpdatedRef = useRef(onOrderUpdated);

  useEffect(() => {
    onOrderUpdatedRef.current = onOrderUpdated;
  }, [onOrderUpdated]);

  useEffect(() => {
    setLiveStatus(order.status);
    setEvents(order.events);
    setConfirmCancelOpen(false);
  }, [order.id, order.status, order.events]);

  const refreshOrder = useCallback(async () => {
    const res = await fetch(`/api/bff/orders/${order.id}`);
    if (res.ok) {
      const latest = (await res.json()) as OrderResponse;
      setLiveStatus(latest.status);
      setEvents(latest.events);
      onOrderUpdatedRef.current(latest);
    }
  }, [order.id]);

  useEffect(() => {
    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
      return;
    }

    let closed = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const source = new EventSource(`/api/bff/orders/${order.id}/events`);

    const startFallbackPoll = () => {
      if (closed || pollTimer) {
        return;
      }
      setStreamMode('polling');
      pollTimer = setInterval(() => {
        void refreshOrder();
      }, 15000);
    };

    source.addEventListener('open', () => {
      if (!closed) {
        setStreamMode('live');
      }
    });

    source.addEventListener('snapshot', (ev) => {
      const parsed = JSON.parse((ev as MessageEvent<string>).data) as OrderResponse;
      setLiveStatus(parsed.status);
      setEvents(parsed.events);
      onOrderUpdatedRef.current(parsed);
      if (parsed.status === 'DELIVERED' || parsed.status === 'CANCELLED') {
        source.close();
      }
    });

    source.addEventListener('order_status', (ev) => {
      const parsed = JSON.parse((ev as MessageEvent<string>).data) as {
        status: OrderStatus;
        note?: string;
        createdAt: string;
      };
      setLiveStatus(parsed.status);
      setEvents((prev) => {
        const key = `${parsed.createdAt}-${parsed.status}`;
        if (prev.some((e) => e.id === key || (e.status === parsed.status && e.createdAt === parsed.createdAt))) {
          return prev;
        }
        return [
          ...prev,
          {
            id: key,
            status: parsed.status,
            note: parsed.note ?? null,
            createdAt: parsed.createdAt,
          },
        ];
      });
      if (parsed.status === 'DELIVERED' || parsed.status === 'CANCELLED') {
        source.close();
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }
    });

    source.addEventListener('error', () => {
      startFallbackPoll();
    });

    return () => {
      closed = true;
      source.close();
      if (pollTimer) {
        clearInterval(pollTimer);
      }
    };
  }, [order.id, order.status, refreshOrder]);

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
      setConfirmCancelOpen(false);
      onOrderUpdatedRef.current(updated);
    } finally {
      setCancelling(false);
    }
  }

  const activeIdx = STEPS.findIndex((s) => s.status === liveStatus);
  const canCancel = liveStatus === 'PLACED' || liveStatus === 'ACCEPTED';
  const isTerminal = liveStatus === 'DELIVERED' || liveStatus === 'CANCELLED';

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-[0_1px_4px_rgba(0,0,0,0.04)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {!isTerminal && (
              <span
                className={`h-2 w-2 rounded-full ${
                  streamMode === 'live' ? 'animate-pulse bg-[#1BA672]' : 'bg-amber-500'
                }`}
              />
            )}
            <span className="text-[11px] font-bold uppercase tracking-wide text-[#EA4C14]">
              {isTerminal
                ? 'Order Status'
                : streamMode === 'live'
                  ? 'Live Tracking'
                  : 'Auto-refreshing · 15s'}
            </span>
          </div>
          <h3 className="mt-0.5 truncate text-sm font-bold text-stone-900">{order.restaurantName}</h3>
          <p className="text-xs text-stone-500 tabular-nums">
            {formatRupees(order.totalPaise)} · ETA ~{order.etaMinutes} min
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              liveStatus === 'CANCELLED'
                ? 'bg-red-100 text-red-700'
                : liveStatus === 'DELIVERED'
                  ? 'bg-[#E6F7EC] text-[#0F6B46]'
                  : 'bg-orange-100 text-[#EA4C14]'
            }`}
          >
            {ORDER_STATUS_LABELS[liveStatus]}
          </span>
          {!isTerminal && (
            <button
              type="button"
              onClick={() => void refreshOrder()}
              className="text-[10px] font-medium text-stone-400 hover:text-stone-700"
            >
              Refresh ↻
            </button>
          )}
        </div>
      </div>

      {liveStatus !== 'CANCELLED' && (
        <div className="mt-3.5 grid grid-cols-5 gap-1.5">
          {STEPS.map((step, idx) => {
            const done = activeIdx >= idx;
            const current = activeIdx === idx;
            return (
              <div key={step.status} className="flex flex-col items-center gap-1">
                <div
                  className={`h-1.5 w-full rounded-full transition-colors ${
                    done ? 'bg-[#EA4C14]' : 'bg-stone-200'
                  } ${current ? 'ring-2 ring-orange-200' : ''}`}
                />
                <span
                  className={`text-[10px] ${
                    current
                      ? 'font-bold text-[#EA4C14]'
                      : done
                        ? 'font-semibold text-stone-700'
                        : 'text-stone-400'
                  }`}
                >
                  {step.short}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <ul className="mt-3 max-h-28 space-y-1.5 overflow-y-auto border-t border-stone-100 pt-2.5 text-xs text-stone-600">
        {events.map((ev) => (
          <li key={ev.id} className="flex items-start justify-between gap-2">
            <span className="min-w-0">
              <strong className="font-semibold text-stone-800">
                {ORDER_STATUS_LABELS[ev.status] ?? ev.status}
              </strong>
              {ev.note ? <span className="text-stone-500"> · {ev.note}</span> : ''}
            </span>
            <span className="shrink-0 text-[10px] text-stone-400 tabular-nums">
              {new Date(ev.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </li>
        ))}
      </ul>

      {cancelError && <p className="mt-2 text-xs text-red-600">{cancelError}</p>}

      {canCancel && (
        <div className="mt-2.5 flex items-center justify-end border-t border-stone-100 pt-2">
          {confirmCancelOpen ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-stone-600">Cancel this order?</span>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void handleCancel()}
                className="font-bold text-red-600 hover:underline disabled:opacity-50"
              >
                {cancelling ? 'Cancelling…' : 'Yes, cancel'}
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setConfirmCancelOpen(false)}
                className="font-medium text-stone-500 hover:text-stone-800"
              >
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmCancelOpen(true)}
              className="text-xs font-medium text-stone-400 hover:text-red-600"
            >
              Cancel order
            </button>
          )}
        </div>
      )}
    </section>
  );
}
