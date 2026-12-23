'use client';

import { useState } from 'react';
import type { ToolTraceEntryDto } from '@twiggy/contracts';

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
    <div className="mt-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
        className="flex w-full items-center justify-between text-left font-medium text-neutral-700"
      >
        <span>
          Tool trace ({entries.length} {entries.length === 1 ? 'call' : 'calls'}):{' '}
          <span className="font-mono text-neutral-500">
            {entries.map((e) => e.toolName).join(' → ')}
          </span>
        </span>
        <span className="text-orange-600">{open ? 'Hide' : 'Inspect'}</span>
      </button>

      {open && (
        <div className="mt-2 flex flex-col gap-2 border-t border-neutral-200 pt-2">
          {entries.map((entry) => {
            const failed = isErrorResult(entry);
            return (
              <div
                key={entry.toolCallId}
                className="rounded-lg border border-neutral-200 bg-white p-2"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-neutral-900">{entry.toolName}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      failed ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {failed ? 'BLOCKED / ERROR' : 'OK'}
                  </span>
                </div>
                <pre className="mt-1 overflow-x-auto text-[11px] text-neutral-600">
                  args: {JSON.stringify(entry.args)}
                </pre>
                {entry.error && <p className="mt-1 text-[11px] text-red-600">{entry.error}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
