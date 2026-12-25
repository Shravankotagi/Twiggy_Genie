'use client';

import type { CartView, GroupOrderHostView, GroupSessionStatus } from '@/lib/contracts';
import { formatRupees } from '@/lib/client-api';
import { ALLERGEN_LABELS } from '@/lib/ui-labels';
import { DietBadge, FssaiIcon, SpiceBadge } from '@/components/FoodBadges';

interface CartPanelProps {
  cart: CartView | null;
  loading: boolean;
  onUpdateQty: (dishId: string, quantity: number) => Promise<void>;
  onClearCart: () => Promise<void>;
  onPreviewCheckout?: () => void;
  hasPendingConfirmation?: boolean;
  error?: string | null;
  onDismissError?: () => void;
  groupSession?: GroupOrderHostView | null;
  groupShareUrl?: string | null;
  groupBusy?: boolean;
  groupCopied?: boolean;
  onCreateGroupLink?: () => void;
  onCopyGroupLink?: () => void;
  onUpdateGroupStatus?: (status: GroupSessionStatus) => void;
}

export function CartPanel({
  cart,
  loading,
  onUpdateQty,
  onClearCart,
  onPreviewCheckout,
  hasPendingConfirmation = false,
  error = null,
  onDismissError,
  groupSession = null,
  groupShareUrl = null,
  groupBusy = false,
  groupCopied = false,
  onCreateGroupLink,
  onCopyGroupLink,
  onUpdateGroupStatus,
}: CartPanelProps) {
  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-[0_1px_4px_rgba(0,0,0,0.04)]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-bold text-stone-900">Your Basket</h2>
          {cart && cart.items.length > 0 && (
            <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-bold text-[#EA4C14] tabular-nums">
              {cart.items.reduce((sum, i) => sum + i.quantity, 0)}
            </span>
          )}
        </div>
        {cart && cart.items.length > 0 && (
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              void onClearCart();
            }}
            className="text-xs font-semibold text-stone-500 hover:text-red-600 disabled:opacity-50"
          >
            Clear all
          </button>
        )}
      </div>

      {!cart || cart.items.length === 0 ? (
        <div className="mt-3 rounded-xl bg-[#FAFAF8] p-4 text-center">
          <p className="text-xs font-medium text-stone-600">Your basket is empty</p>
          <p className="mt-1 text-[11px] text-stone-400">
            Ask Genie for a craving or tap + Add on any dish card.
          </p>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex items-center justify-between rounded-xl bg-[#FAFAF8] px-3 py-2 text-xs">
            <span className="truncate font-bold text-stone-900">{cart.restaurantName}</span>
            {cart.etaMinutes !== null && (
              <span className="shrink-0 rounded-full bg-[#E6F7EC] px-2 py-0.5 text-[11px] font-semibold text-[#0F6B46] tabular-nums">
                ~{cart.etaMinutes} min
              </span>
            )}
          </div>

          <ul className="divide-y divide-stone-100">
            {cart.items.map((item) => (
              <li key={item.dishId} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <FssaiIcon kind={cart.effectiveDiet} />
                    <p className="truncate text-[13px] font-semibold text-stone-900">{item.name}</p>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-stone-500 tabular-nums">
                      {formatRupees(item.unitPricePaise)}
                    </span>
                    <SpiceBadge level={item.spiceLevel} />
                    {item.addedByName && (
                      <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-700">
                        by {item.addedByName}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <div className="flex items-center rounded-lg border border-orange-200 bg-orange-50/60">
                    <button
                      type="button"
                      onClick={() => {
                        void onUpdateQty(item.dishId, item.quantity - 1);
                      }}
                      className="h-7 w-6 text-xs font-bold text-[#EA4C14] hover:bg-orange-100"
                      aria-label={`Decrease ${item.name}`}
                    >
                      −
                    </button>
                    <span className="w-5 text-center text-xs font-bold text-stone-900 tabular-nums">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void onUpdateQty(item.dishId, item.quantity + 1);
                      }}
                      className="h-7 w-6 text-xs font-bold text-[#EA4C14] hover:bg-orange-100"
                      aria-label={`Increase ${item.name}`}
                    >
                      +
                    </button>
                  </div>
                  <span className="w-14 text-right text-xs font-bold text-stone-900 tabular-nums">
                    {formatRupees(item.lineTotalPaise)}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div className="space-y-1.5 border-t border-stone-200 pt-3 text-xs">
            <div className="flex items-center justify-between text-stone-500">
              <span>Item Total</span>
              <span className="tabular-nums">{formatRupees(cart.totalPaise)}</span>
            </div>
            <div className="flex items-center justify-between text-stone-500">
              <span>Delivery &amp; Partner Fee</span>
              <span className="font-semibold text-[#0F6B46]">Free</span>
            </div>
            <div className="flex items-center justify-between pt-1 text-sm font-extrabold text-stone-900">
              <span>To Pay</span>
              <span className="tabular-nums">{formatRupees(cart.totalPaise)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <DietBadge diet={cart.effectiveDiet} />
              {cart.effectiveAllergens.length > 0 && (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  No {cart.effectiveAllergens.map((a) => ALLERGEN_LABELS[a] ?? a).join(', ')}
                </span>
              )}
            </div>
          </div>

          {error && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
              <span>{error}</span>
              {onDismissError && (
                <button
                  type="button"
                  onClick={onDismissError}
                  className="shrink-0 font-semibold text-red-800 hover:underline"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}

          {cart.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              {cart.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          )}

          {onPreviewCheckout && !hasPendingConfirmation && (
            <button
              type="button"
              disabled={loading}
              onClick={onPreviewCheckout}
              className="w-full rounded-xl bg-[#EA4C14] px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-[#D13F0C] disabled:opacity-50"
            >
              Review &amp; Place Order · {formatRupees(cart.totalPaise)}
            </button>
          )}
        </div>
      )}

      {onCreateGroupLink && (
        <div className="mt-3 border-t border-stone-200 pt-3">
          {!groupSession ? (
            <button
              type="button"
              disabled={groupBusy}
              onClick={onCreateGroupLink}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-[#FAFAF8] px-3 py-2 text-xs font-semibold text-stone-800 transition hover:border-[#EA4C14] hover:bg-orange-50/40 disabled:opacity-50"
            >
              <span>🤝</span>
              <span>{groupBusy ? 'Creating link…' : 'Start Group Order Link'}</span>
            </button>
          ) : (
            <div className="space-y-2 rounded-xl border border-stone-200 bg-[#FAFAF8] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-stone-900">
                  Group Link ·{' '}
                  <span
                    className={
                      groupSession.status === 'OPEN' ? 'text-[#0F6B46]' : 'text-amber-700'
                    }
                  >
                    {groupSession.status === 'OPEN' ? 'Live' : 'Locked'}
                  </span>
                </span>
                <div className="flex items-center gap-1.5">
                  {onUpdateGroupStatus && (
                    <button
                      type="button"
                      disabled={groupBusy}
                      onClick={() =>
                        onUpdateGroupStatus(
                          groupSession.status === 'OPEN' ? 'LOCKED' : 'OPEN',
                        )
                      }
                      className="rounded-lg border border-stone-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-stone-700 hover:bg-stone-100"
                    >
                      {groupSession.status === 'OPEN' ? 'Lock' : 'Unlock'}
                    </button>
                  )}
                  {onUpdateGroupStatus && (
                    <button
                      type="button"
                      disabled={groupBusy}
                      onClick={() => onUpdateGroupStatus('CLOSED')}
                      className="rounded-lg border border-stone-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-red-600 hover:bg-red-50"
                    >
                      End
                    </button>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {groupShareUrl ? (
                  <button
                    type="button"
                    onClick={onCopyGroupLink}
                    className="flex-1 rounded-lg bg-stone-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800"
                  >
                    {groupCopied ? 'Copied Link ✓' : 'Copy Friend Link'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={onCreateGroupLink}
                    className="flex-1 rounded-lg bg-stone-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-stone-800"
                  >
                    Rotate &amp; Copy Link
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
