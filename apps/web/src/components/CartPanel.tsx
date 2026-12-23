'use client';

import type { CartView } from '@twiggy/contracts';
import { formatRupees } from '@/lib/client-api';

interface CartPanelProps {
  cart: CartView | null;
  loading: boolean;
  onUpdateQty: (dishId: string, quantity: number) => Promise<void>;
  onClearCart: () => Promise<void>;
}

export function CartPanel({ cart, loading, onUpdateQty, onClearCart }: CartPanelProps) {
  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-neutral-900">Live Cart</h2>
        {cart && cart.items.length > 0 && (
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              void onClearCart();
            }}
            className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50"
          >
            Clear
          </button>
        )}
      </div>

      {!cart || cart.items.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-500">
          Your cart is empty. Ask Genie to search restaurants or add a dish.
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-2 text-xs">
            <span className="font-semibold text-neutral-800">{cart.restaurantName}</span>
            {cart.etaMinutes !== null && (
              <span className="text-neutral-600">ETA ~{cart.etaMinutes} min</span>
            )}
          </div>

          <ul className="divide-y divide-neutral-100">
            {cart.items.map((item) => (
              <li key={item.dishId} className="flex items-center justify-between py-2 text-sm">
                <div className="pr-2">
                  <p className="font-medium text-neutral-900">{item.name}</p>
                  <p className="text-xs text-neutral-500">
                    {formatRupees(item.unitPricePaise)} · spice {item.spiceLevel}/5
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      void onUpdateQty(item.dishId, item.quantity - 1);
                    }}
                    className="h-6 w-6 rounded border border-neutral-300 text-xs font-bold hover:bg-neutral-100"
                  >
                    -
                  </button>
                  <span className="w-4 text-center text-xs font-semibold">{item.quantity}</span>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      void onUpdateQty(item.dishId, item.quantity + 1);
                    }}
                    className="h-6 w-6 rounded border border-neutral-300 text-xs font-bold hover:bg-neutral-100"
                  >
                    +
                  </button>
                  <span className="ml-1 w-14 text-right text-xs font-semibold text-neutral-800">
                    {formatRupees(item.lineTotalPaise)}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div className="border-t border-neutral-200 pt-3">
            <div className="flex items-center justify-between text-sm font-bold text-neutral-900">
              <span>Total (no tax/fees in v1)</span>
              <span>{formatRupees(cart.totalPaise)}</span>
            </div>
            <p className="mt-1 text-[11px] text-neutral-500">
              Diet: {cart.effectiveDiet} · Allergens:{' '}
              {cart.effectiveAllergens.length > 0 ? cart.effectiveAllergens.join(', ') : 'none'}
            </p>
          </div>

          {cart.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              {cart.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
