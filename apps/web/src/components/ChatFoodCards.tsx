'use client';

import { useState } from 'react';
import type { CartView, OrderResponse, ToolTraceEntryDto } from '@/lib/contracts';
import { formatRupees } from '@/lib/client-api';
import { FssaiIcon, RatingPill, SpiceBadge } from '@/components/FoodBadges';

interface DishShape {
  id: string;
  restaurantId: string;
  name: string;
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly: boolean;
  spiceLevel: number;
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

interface RestaurantShape {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  etaMinutes: number;
  currentlyOpen: boolean;
  priceBand: number;
  matchingDishes?: DishShape[];
}

interface PreviewShape {
  confirmationId: string;
  restaurantName: string;
  deliveryAddress: string;
  items: { dishId: string; name: string; quantity: number; lineTotalPaise: number }[];
  totalPaise: number;
  etaMinutes: number;
  requiresHighValueConfirmation: boolean;
}

interface ChatFoodCardsProps {
  traces: ToolTraceEntryDto[];
  cart: CartView | null;
  cartBusy: boolean;
  onUpdateQty: (dishId: string, quantity: number) => Promise<void>;
  onBrowseMenu: (restaurantName: string, restaurantId: string) => void;
  onOpenOrderTracker?: () => void;
}

function getCartQty(cart: CartView | null, dishId: string): number {
  const found = cart?.items.find((i) => i.dishId === dishId);
  return found?.quantity ?? 0;
}

export function ChatFoodCards({
  traces,
  cart,
  cartBusy,
  onUpdateQty,
  onBrowseMenu,
  onOpenOrderTracker,
}: ChatFoodCardsProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (traces.length === 0) {
    return null;
  }

  let restaurants: RestaurantShape[] = [];
  let menuDishes: { restaurantName: string; dishes: DishShape[] } | null = null;
  let preview: PreviewShape | null = null;
  let placedOrder: OrderResponse | null = null;

  for (const t of traces) {
    if (t.error || !t.result || typeof t.result !== 'object') {
      continue;
    }
    const res = t.result as Record<string, unknown>;
    if (t.toolName === 'search_restaurants' && Array.isArray(res.restaurants)) {
      restaurants = (res.restaurants as RestaurantShape[]).slice(0, 3);
    } else if (t.toolName === 'get_menu' && Array.isArray(res.dishes)) {
      const rest = res.restaurant as { name?: string } | undefined;
      menuDishes = {
        restaurantName: rest?.name ?? 'Menu',
        dishes: (res.dishes as DishShape[]).slice(0, 4),
      };
    } else if (t.toolName === 'preview_order' && typeof res.confirmationId === 'string') {
      preview = res as unknown as PreviewShape;
    } else if (t.toolName === 'place_order' && typeof res.id === 'string') {
      placedOrder = res as unknown as OrderResponse;
    }
  }

  const copyOrderId = (id: string) => {
    void navigator.clipboard?.writeText(id);
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 2000);
  };

  if (placedOrder) {
    return (
      <div className="mt-3 rounded-xl border border-emerald-200 bg-[#E6F7EC]/70 p-3.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold text-[#0F6B46]">Order Confirmed · {placedOrder.restaurantName}</span>
          <span className="rounded-full bg-[#1BA672] px-2 py-0.5 text-[10px] font-bold text-white">
            {placedOrder.status.replace(/_/g, ' ')}
          </span>
        </div>
        <p className="mt-1 text-stone-700 tabular-nums">
          Total {formatRupees(placedOrder.totalPaise)} · ETA ~{placedOrder.etaMinutes} min ·{' '}
          {placedOrder.deliveryAddress}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => copyOrderId(placedOrder.id)}
            className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 font-mono text-[11px] font-medium text-stone-700 hover:bg-emerald-50"
          >
            #{placedOrder.id.slice(0, 8)} · {copiedId === placedOrder.id ? 'Copied!' : 'Copy ID'}
          </button>
          {onOpenOrderTracker && (
            <button
              type="button"
              onClick={onOpenOrderTracker}
              className="rounded-lg bg-[#0F6B46] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0B5336]"
            >
              Track Live →
            </button>
          )}
        </div>
      </div>
    );
  }

  if (preview) {
    return (
      <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold text-stone-900">{preview.restaurantName}</span>
          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 tabular-nums">
            ETA ~{preview.etaMinutes} min
          </span>
        </div>
        <ul className="mt-2 space-y-1 border-y border-amber-200/70 py-2">
          {preview.items.map((item) => (
            <li key={item.dishId} className="flex items-center justify-between text-stone-800">
              <span>
                {item.quantity}× {item.name}
              </span>
              <span className="font-semibold tabular-nums">{formatRupees(item.lineTotalPaise)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex items-center justify-between font-bold text-stone-900">
          <span>Order Total (Free Delivery)</span>
          <span className="tabular-nums">{formatRupees(preview.totalPaise)}</span>
        </div>
      </div>
    );
  }

  if (menuDishes && menuDishes.dishes.length > 0) {
    return (
      <div className="mt-3 space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
          Safe picks from {menuDishes.restaurantName}
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {menuDishes.dishes.map((dish) => {
            const qty = getCartQty(cart, dish.id);
            const vegKind = dish.jainFriendly ? 'jain' : dish.vegType;
            return (
              <div
                key={dish.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-white p-2.5 text-xs shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <FssaiIcon kind={vegKind} />
                    <span className="truncate font-semibold text-stone-900">{dish.name}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-stone-900 tabular-nums">
                      {formatRupees(dish.pricePaise)}
                    </span>
                    <SpiceBadge level={dish.spiceLevel} />
                  </div>
                </div>
                {qty > 0 ? (
                  <div className="flex shrink-0 items-center rounded-lg bg-[#EA4C14] text-white">
                    <button
                      type="button"
                      disabled={cartBusy}
                      onClick={() => void onUpdateQty(dish.id, qty - 1)}
                      className="px-2 py-1 text-xs font-bold hover:bg-[#D13F0C]"
                    >
                      −
                    </button>
                    <span className="px-1.5 text-xs font-bold tabular-nums">{qty}</span>
                    <button
                      type="button"
                      disabled={cartBusy}
                      onClick={() => void onUpdateQty(dish.id, qty + 1)}
                      className="px-2 py-1 text-xs font-bold hover:bg-[#D13F0C]"
                    >
                      +
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={cartBusy}
                    onClick={() => void onUpdateQty(dish.id, 1)}
                    className="shrink-0 rounded-lg border border-[#EA4C14] bg-white px-3 py-1 text-xs font-bold text-[#EA4C14] hover:bg-orange-50 disabled:opacity-50"
                  >
                    ADD
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (restaurants.length > 0) {
    return (
      <div className="mt-3 space-y-2">
        {restaurants.map((rest) => (
          <div
            key={rest.id}
            className="rounded-xl border border-stone-200 bg-white p-3 text-xs shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-bold text-stone-900">{rest.name}</span>
                  <RatingPill rating={rest.rating} />
                </div>
                <p className="mt-0.5 text-[11px] text-stone-500">
                  {rest.cuisine} · {rest.etaMinutes} min · {'₹'.repeat(rest.priceBand)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onBrowseMenu(rest.name, rest.id)}
                className="shrink-0 rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold text-stone-700 hover:border-[#EA4C14] hover:text-[#EA4C14]"
              >
                Menu
              </button>
            </div>
            {rest.matchingDishes && rest.matchingDishes.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-stone-100 pt-2">
                {rest.matchingDishes.slice(0, 3).map((dish) => {
                  const qty = getCartQty(cart, dish.id);
                  const vegKind = dish.jainFriendly ? 'jain' : dish.vegType;
                  return (
                    <button
                      key={dish.id}
                      type="button"
                      disabled={cartBusy || !rest.currentlyOpen}
                      onClick={() => void onUpdateQty(dish.id, qty + 1)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-[#FAFAF8] px-2.5 py-1 text-[11px] font-medium text-stone-800 hover:border-[#EA4C14] hover:bg-orange-50/50 disabled:opacity-50"
                    >
                      <FssaiIcon kind={vegKind} />
                      <span className="max-w-[140px] truncate">{dish.name}</span>
                      <span className="font-bold text-stone-900 tabular-nums">
                        {formatRupees(dish.pricePaise)}
                      </span>
                      <span className="font-bold text-[#EA4C14]">
                        {qty > 0 ? `(${qty})` : '+ Add'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  return null;
}
