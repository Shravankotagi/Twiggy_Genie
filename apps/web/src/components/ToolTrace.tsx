'use client';

import { useState } from 'react';
import type { ToolTraceEntryDto } from '@/lib/contracts';

interface ToolTraceProps {
  entries: ToolTraceEntryDto[];
}

const FRIENDLY_ACTION_LABELS: Record<string, string> = {
  search_restaurants: 'Searched restaurants',
  get_menu: 'Checked safe menu',
  add_to_cart: 'Updated basket',
  view_cart: 'Checked basket',
  preview_order: 'Prepared preview',
  place_order: 'Placed order',
  track_order: 'Checked order status',
  cancel_order: 'Cancelled order',
};

function isErrorResult(entry: ToolTraceEntryDto): boolean {
  if (entry.error) {
    return true;
  }
  if (entry.result && typeof entry.result === 'object') {
    return Boolean((entry.result as { isError?: boolean }).isError);
  }
  return false;
}

function summarizeSteps(entries: ToolTraceEntryDto[]): string {
  const labels: string[] = [];
  for (const e of entries) {
    if (isErrorResult(e)) {
      continue;
    }
    const label = FRIENDLY_ACTION_LABELS[e.toolName] ?? e.toolName;
    if (labels[labels.length - 1] !== label) {
      labels.push(label);
    }
  }
  if (labels.length === 0) {
    return `${entries.length} ${entries.length === 1 ? 'check' : 'checks'}`;
  }
  return labels.slice(0, 3).join(' · ') + (labels.length > 3 ? ` +${labels.length - 3}` : '');
}

function formatErrorDisplay(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; code?: string } };
    if (parsed.error?.message) {
      return parsed.error.message;
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export function ToolTrace({ entries }: ToolTraceProps) {
  const [open, setOpen] = useState(false);

  if (entries.length === 0) {
    return null;
  }

  return (
    <div className="mt-2.5 border-t border-stone-200/70 pt-2 text-xs">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
        className="flex w-full items-center justify-between gap-3 rounded-lg px-1 py-0.5 text-left text-[11px] text-stone-500 transition hover:text-stone-800"
      >
        <span className="min-w-0 truncate">
          ✓ {summarizeSteps(entries)}{' '}
          <span className="text-stone-400">
            ({entries.length} {entries.length === 1 ? 'step' : 'steps'})
          </span>
        </span>
        <span className="shrink-0 font-semibold text-[#EA4C14]">
          {open ? 'Hide details ▴' : 'Details ▾'}
        </span>
      </button>

      {open && (
        <div className="mt-2 flex flex-col gap-2">
          {entries.map((entry) => {
            const failed = isErrorResult(entry);
            return (
              <div
                key={entry.toolCallId}
                className="rounded-lg border border-stone-200 bg-white p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-stone-900">
                    {entry.toolName}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      failed ? 'bg-amber-100 text-amber-800' : 'bg-[#E6F7EC] text-[#0F6B46]'
                    }`}
                  >
                    {failed ? 'SKIPPED / RULE CHECK' : 'VERIFIED'}
                  </span>
                </div>
                <pre className="mt-1.5 overflow-x-auto rounded bg-stone-50 p-1.5 text-[10px] text-stone-600">
                  args: {JSON.stringify(entry.args)}
                </pre>
                {entry.error ? (
                  <p className="mt-1 text-[11px] font-medium text-amber-900">
                    {formatErrorDisplay(entry.error)}
                  </p>
                ) : (
                  entry.result !== undefined && (
                    <pre className="mt-1 max-h-28 overflow-auto rounded bg-stone-50 p-1.5 text-[10px] text-stone-500">
                      result: {JSON.stringify(entry.result)}
                    </pre>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
