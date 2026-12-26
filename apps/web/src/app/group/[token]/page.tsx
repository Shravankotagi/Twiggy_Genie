'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DietBadge, FssaiIcon, SpiceBadge } from '@/components/FoodBadges';
import { formatRupees, readApiError } from '@/lib/client-api';
import type { CartView, GroupOrderShareView } from '@/lib/contracts';
import { ALLERGEN_LABELS } from '@/lib/ui-labels';

export default function GroupOrderSharePage() {
  const params = useParams<{ token: string }>();
  const token = typeof params.token === 'string' ? params.token : '';

  const [data, setData] = useState<GroupOrderShareView | null>(null);
  const [selectedRestId, setSelectedRestId] = useState<string | null>(null);
  const selectedRestRef = useRef<string | null>(null);
  const [participantName, setParticipantName] = useState('');
  const [nameSaved, setNameSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!token || typeof window === 'undefined') {
      return;
    }
    const saved = window.sessionStorage.getItem(`tg_group_name_${token}`) ?? '';
    if (saved.trim()) {
      setParticipantName(saved);
      setNameSaved(true);
    }
  }, [token]);

  useEffect(() => {
    selectedRestRef.current = selectedRestId;
  }, [selectedRestId]);

  const loadView = useCallback(
    async (restaurantIdOverride?: string | null) => {
      if (!token) {
        return;
      }
      try {
        const restId =
          restaurantIdOverride !== undefined ? restaurantIdOverride : selectedRestRef.current;
        const query = restId ? `?restaurantId=${encodeURIComponent(restId)}` : '';
        const res = await fetch(`/api/group/${encodeURIComponent(token)}${query}`);
        if (!res.ok) {
          setError(await readApiError(res, 'This group order link is invalid or expired.'));
          setData(null);
          return;
        }
        const view = (await res.json()) as GroupOrderShareView;
        setData(view);
        setError(null);
        if (view.cart.restaurantId) {
          selectedRestRef.current = view.cart.restaurantId;
          setSelectedRestId(view.cart.restaurantId);
        }
      } catch {
        setError('Could not load group order right now.');
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    void loadView();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      void loadView();
    }, 6000);
    return () => clearInterval(timer);
  }, [loadView]);

  function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    const clean = participantName.trim().slice(0, 40);
    if (!clean) {
      return;
    }
    setParticipantName(clean);
    setNameSaved(true);
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(`tg_group_name_${token}`, clean);
    }
  }

  async function handleUpdateDish(dishId: string, quantity: number) {
    const cleanName = participantName.trim();
    if (!cleanName) {
      setActionError('Please enter your name first before adding items.');
      return;
    }
    setActionError(null);
    setBusyDishId(dishId);
    try {
      const res = await fetch(`/api/group/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          participantName: cleanName,
          dishId,
          quantity: Math.max(0, quantity),
        }),
      });
      if (!res.ok) {
        setActionError(await readApiError(res, 'Could not update group basket item.'));
        return;
      }
      const nextCart = (await res.json()) as CartView;
      setData((cur) => (cur ? { ...cur, cart: nextCart } : cur));
      if (nextCart.restaurantId && nextCart.restaurantId !== selectedRestId) {
        void loadView(nextCart.restaurantId);
      }
    } catch {
      setActionError('Network error while updating group basket.');
    } finally {
      setBusyDishId(null);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAFAF8] p-6">
        <div className="mx-auto max-w-5xl animate-pulse space-y-4">
          <div className="h-14 rounded-2xl border border-stone-200 bg-white" />
          <div className="h-80 rounded-2xl border border-stone-200 bg-white" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAFAF8] p-4">
        <div className="max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm">
          <span className="inline-flex rounded-xl bg-[#EA4C14] px-3 py-1 text-xs font-extrabold text-white">
            Twiggy Genie · Group Order
          </span>
          <h1 className="mt-3 text-lg font-bold text-stone-900">Group link unavailable</h1>
          <p className="mt-2 text-xs text-stone-600">
            {error ?? 'This shared link has closed or expired.'}
          </p>
          <Link
            href="/"
            className="mt-5 inline-flex rounded-xl bg-[#EA4C14] px-4 py-2 text-xs font-bold text-white hover:bg-[#D13F0C]"
          >
            Go to Twiggy Genie
          </Link>
        </div>
      </div>
    );
  }

  const cartQtyMap = new Map(data.cart.items.map((item) => [item.dishId, item.quantity]));
  const cartOwnerMap = new Map(
    data.cart.items.map((item) => [item.dishId, (item.addedByName || 'Host').trim()]),
  );
  const isLocked = data.status !== 'OPEN';
  const guestName = participantName.trim();

  return (
    <div className="min-h-screen bg-[#FAFAF8]">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="rounded-xl bg-[#EA4C14] px-2.5 py-1 text-xs font-extrabold text-white">
              Twiggy Group Order
            </span>
            <h1 className="text-sm font-bold text-stone-900">{data.title}</h1>
            <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
              {data.city}
            </span>
            <DietBadge diet={data.diet} />
            {data.allergens.length > 0 && (
              <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
                No {data.allergens.map((a) => ALLERGEN_LABELS[a] ?? a).join(', ')}
              </span>
            )}
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              isLocked
                ? 'bg-amber-100 text-amber-900'
                : 'bg-[#E6F7EC] text-[#0F6B46]'
            }`}
          >
            {isLocked ? 'Locked by Host' : 'Open for Friends'}
          </span>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-5 px-4 py-5 lg:grid-cols-12">
        <section className="space-y-4 lg:col-span-8">
          <form
            onSubmit={handleSaveName}
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm"
          >
            <div className="min-w-0 flex-1">
              <label
                htmlFor="friend-name"
                className="block text-xs font-bold text-stone-800"
              >
                Your name on the shared basket
              </label>
              <p className="text-[11px] text-stone-500">
                Only the host&apos;s diet and allergies apply
                {data.allergens.length > 0 ? ` (${data.diet}, no ${data.allergens.join('/')})` : ` (${data.diet})`}.
                Guest preferences are not used.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="friend-name"
                type="text"
                maxLength={40}
                value={participantName}
                onChange={(e) => {
                  setParticipantName(e.target.value);
                  setNameSaved(false);
                }}
                placeholder="e.g. Aarav"
                className="w-44 rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-xs text-stone-900 outline-none focus:border-[#EA4C14]"
              />
              <button
                type="submit"
                disabled={!participantName.trim()}
                className="rounded-xl bg-stone-900 px-3 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-45"
              >
                {nameSaved ? 'Saved ✓' : 'Join'}
              </button>
            </div>
          </form>

          {actionError && (
            <div className="flex items-center justify-between rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {data.menu ? (
            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-stone-900">
                    {data.menu.restaurant.name}
                  </h2>
                  <p className="text-xs text-stone-500">
                    {data.menu.restaurant.cuisine} · ★ {data.menu.restaurant.rating.toFixed(1)} · ~
                    {data.menu.restaurant.etaMinutes} min ETA
                  </p>
                </div>
                {!data.cart.restaurantId && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRestId(null);
                      void loadView(null);
                    }}
                    className="rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    ← All restaurants
                  </button>
                )}
              </div>

              {data.menu.dishes.length === 0 ? (
                <p className="py-6 text-center text-xs text-stone-500">
                  No safe dishes match the host&apos;s dietary/allergen profile here.
                </p>
              ) : (
                <ul className="divide-y divide-stone-100">
                  {data.menu.dishes.map((dish) => {
                    const qty = cartQtyMap.get(dish.id) ?? 0;
                    const owner = cartOwnerMap.get(dish.id);
                    const ownedByGuest = Boolean(guestName) && owner === guestName;
                    const busy = busyDishId === dish.id;
                    return (
                      <li
                        key={dish.id}
                        className="flex items-center justify-between gap-3 py-3 text-sm"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <FssaiIcon kind={dish.vegType} />
                            <span className="truncate font-semibold text-stone-900">
                              {dish.name}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-500">
                            <span className="font-semibold text-stone-800 tabular-nums">
                              {formatRupees(dish.pricePaise)}
                            </span>
                            <SpiceBadge level={dish.spiceLevel} />
                            <span>~{dish.prepMinutes}m prep</span>
                          </div>
                        </div>
                        {qty > 0 && ownedByGuest ? (
                          <div className="flex items-center rounded-lg border border-orange-200 bg-orange-50/70">
                            <button
                              type="button"
                              disabled={busy || isLocked}
                              onClick={() => {
                                void handleUpdateDish(dish.id, qty - 1);
                              }}
                              className="h-8 w-7 text-xs font-bold text-[#EA4C14] hover:bg-orange-100 disabled:opacity-45"
                            >
                              −
                            </button>
                            <span className="w-6 text-center text-xs font-bold text-stone-900 tabular-nums">
                              {qty}
                            </span>
                            <button
                              type="button"
                              disabled={busy || isLocked}
                              onClick={() => {
                                void handleUpdateDish(dish.id, qty + 1);
                              }}
                              className="h-8 w-7 text-xs font-bold text-[#EA4C14] hover:bg-orange-100 disabled:opacity-45"
                            >
                              +
                            </button>
                          </div>
                        ) : qty > 0 ? (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                            {qty}× by {owner}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || isLocked}
                            onClick={() => {
                              void handleUpdateDish(dish.id, 1);
                            }}
                            className="rounded-xl border border-[#EA4C14] px-3.5 py-1.5 text-xs font-bold text-[#EA4C14] transition hover:bg-[#EA4C14] hover:text-white disabled:opacity-45"
                          >
                            + Add
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
              <h2 className="text-sm font-bold text-stone-900">
                Choose a safe restaurant in {data.city}
              </h2>
              <p className="mt-0.5 text-xs text-stone-500">
                Once the first item is added, everyone adds from that restaurant.
              </p>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {data.restaurants.map((rest) => (
                  <button
                    key={rest.id}
                    type="button"
                    onClick={() => {
                      setSelectedRestId(rest.id);
                      void loadView(rest.id);
                    }}
                    className="rounded-xl border border-stone-200 bg-[#FAFAF8] p-3.5 text-left transition hover:border-[#EA4C14] hover:bg-orange-50/30"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-bold text-stone-900">
                        {rest.name}
                      </span>
                      <span className="rounded-md bg-[#0F6B46] px-1.5 py-0.5 text-[11px] font-bold text-white">
                        {rest.rating.toFixed(1)}★
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-stone-500">
                      {rest.cuisine} · ~{rest.etaMinutes} min
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        <aside className="lg:col-span-4">
          <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-stone-900">Shared Group Basket</h2>
              <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-bold text-[#EA4C14] tabular-nums">
                {data.cart.items.reduce((sum, i) => sum + i.quantity, 0)} items
              </span>
            </div>

            {data.cart.items.length === 0 ? (
              <p className="mt-4 rounded-xl bg-[#FAFAF8] p-4 text-center text-xs text-stone-500">
                No items yet — enter your name and add a safe dish to start the group order.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                <div className="flex items-center justify-between rounded-xl bg-[#FAFAF8] px-3 py-2 text-xs">
                  <span className="truncate font-bold text-stone-900">
                    {data.cart.restaurantName}
                  </span>
                  {data.cart.etaMinutes !== null && (
                    <span className="rounded-full bg-[#E6F7EC] px-2 py-0.5 text-[11px] font-semibold text-[#0F6B46]">
                      ~{data.cart.etaMinutes} min
                    </span>
                  )}
                </div>

                <ul className="divide-y divide-stone-100">
                  {data.cart.items.map((item) => (
                    <li key={item.dishId} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-stone-900">
                          {item.quantity}× {item.name}
                        </p>
                        <span className="inline-block rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                          by {item.addedByName || 'Host'}
                        </span>
                      </div>
                      <span className="text-xs font-bold text-stone-900 tabular-nums">
                        {formatRupees(item.lineTotalPaise)}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="flex items-center justify-between border-t border-stone-200 pt-3 text-sm font-extrabold text-stone-900">
                  <span>Group Total</span>
                  <span className="tabular-nums">{formatRupees(data.cart.totalPaise)}</span>
                </div>
              </div>
            )}

            <p className="mt-3 rounded-xl border border-stone-200 bg-[#FAFAF8] p-2.5 text-[11px] text-stone-600">
              Only the host can review, confirm, and place the final order.
            </p>
          </div>
        </aside>
      </main>
    </div>
  );
}
