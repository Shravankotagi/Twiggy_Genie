'use client';

import { useState } from 'react';
import type { ToolTraceEntryDto } from '@/lib/contracts';

interface ToolTraceProps {
  entries: ToolTraceEntryDto[];
}

function isErrorResult(entry: ToolTraceEntryDto): boolean {
  if (entry.error) {
    return true;
  }
  if (entry.result && typeof entry.result === 'object') {
    return Boolean((entry.result as { isError?: boolean }).isError);
  }
  return false;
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
          ⚡ {entries.length} concierge {entries.length === 1 ? 'action' : 'actions'}{' '}
          <span className="font-mono text-[10px] text-stone-400">
            ({entries.map((e) => e.toolName).join(' → ')})
          </span>
        </span>
        <span className="shrink-0 font-semibold text-[#EA4C14]">
          {open ? 'Hide ▴' : 'Details ▾'}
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
                      failed ? 'bg-red-100 text-red-700' : 'bg-[#E6F7EC] text-[#0F6B46]'
                    }`}
                  >
                    {failed ? 'BLOCKED' : 'VERIFIED'}
                  </span>
                </div>
                <pre className="mt-1.5 overflow-x-auto rounded bg-stone-50 p-1.5 text-[10px] text-stone-600">
                  args: {JSON.stringify(entry.args)}
                </pre>
                {entry.error ? (
                  <p className="mt-1 text-[11px] text-red-600">{entry.error}</p>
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
