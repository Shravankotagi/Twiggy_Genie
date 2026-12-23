'use client';

import type { DietType } from '@/lib/contracts';
import { DIET_SHORT_LABELS } from '@/lib/ui-labels';

export type DishVegKind = 'veg' | 'egg' | 'nonveg' | 'jain' | DietType;

/** Standardized Indian FSSAI Veg / Non-Veg / Egg / Jain food safety indicator. */
export function FssaiIcon({ kind, className = '' }: { kind: DishVegKind; className?: string }) {
  const isNonVeg = kind === 'nonveg';
  const isEgg = kind === 'egg' || kind === 'eggetarian';
  const isJain = kind === 'jain';
  const border = isNonVeg
    ? 'border-[#B91C1C]'
    : isEgg
      ? 'border-[#D97706]'
      : isJain
        ? 'border-[#047857]'
        : 'border-[#1BA672]';
  const title = isNonVeg
    ? 'Non-Vegetarian'
    : isEgg
      ? 'Contains Egg'
      : isJain
        ? 'Jain Friendly'
        : 'Vegetarian';

  return (
    <span
      title={title}
      aria-label={title}
      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] bg-white ${border} ${className}`}
    >
      {isNonVeg ? (
        <span
          className="h-0 w-0 border-x-[3.5px] border-b-[6px] border-x-transparent border-b-[#B91C1C]"
        />
      ) : (
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            isEgg ? 'bg-[#D97706]' : isJain ? 'bg-[#047857]' : 'bg-[#1BA672]'
          }`}
        />
      )}
    </span>
  );
}

/** Crisp pill showing user's active dietary safeguard with FSSAI badge. */
export function DietBadge({ diet }: { diet: DietType }) {
  const tone =
    diet === 'nonveg'
      ? 'border-rose-200 bg-rose-50 text-rose-800'
      : diet === 'eggetarian'
        ? 'border-amber-200 bg-amber-50 text-amber-800'
        : 'border-emerald-200 bg-[#E6F7EC] text-[#0F6B46]';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tone}`}
    >
      <FssaiIcon kind={diet} />
      <span>{DIET_SHORT_LABELS[diet]}</span>
    </span>
  );
}

/** Visual spice level badge (never shows developer-like 'spice 2/5'). */
export function SpiceBadge({ level }: { level: number }) {
  if (level <= 0) {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
        No spice
      </span>
    );
  }
  const label = level <= 1 ? 'Mild' : level <= 3 ? 'Medium' : 'Hot';
  const chilies = level <= 1 ? '🌶️' : level <= 3 ? '🌶️🌶️' : '🌶️🌶️🌶️';
  const tone =
    level >= 4
      ? 'bg-red-50 text-red-700 border-red-200'
      : level >= 2
        ? 'bg-orange-50 text-orange-700 border-orange-200'
        : 'bg-amber-50 text-amber-700 border-amber-200';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${tone}`}
    >
      <span aria-hidden="true">{chilies}</span>
      <span>{label}</span>
    </span>
  );
}

/** Zomato/EatSure-style emerald restaurant rating badge. */
export function RatingPill({ rating }: { rating: number }) {
  const tone =
    rating >= 4.2
      ? 'bg-[#24963F] text-white'
      : rating >= 3.7
        ? 'bg-[#1BA672] text-white'
        : 'bg-amber-500 text-white';
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${tone}`}
    >
      <span>{rating.toFixed(1)}</span>
      <span aria-hidden="true" className="text-[9px]">
        ★
      </span>
    </span>
  );
}
