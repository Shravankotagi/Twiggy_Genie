'use client';

import type { ReactNode } from 'react';

function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-stone-900">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[11px] text-stone-800"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

/** XSS-safe Markdown renderer for Genie prose (bold, italic, inline code, headings, lists). */
export function MarkdownText({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let listItems: { ordered: boolean; text: string }[] = [];

  const flushList = (idx: number) => {
    const first = listItems[0];
    if (!first) {
      return;
    }
    const isOrdered = first.ordered;
    const Tag = isOrdered ? 'ol' : 'ul';
    blocks.push(
      <Tag
        key={`list-${idx}`}
        className={`my-1.5 space-y-1 pl-4 ${isOrdered ? 'list-decimal' : 'list-disc'}`}
      >
        {listItems.map((item, liIdx) => (
          <li key={`li-${idx}-${liIdx}`} className="leading-relaxed">
            {renderInline(item.text, `li-${idx}-${liIdx}`)}
          </li>
        ))}
      </Tag>,
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    const bulletMatch = /^[-*•]\s+(.*)$/.exec(trimmed);
    const orderedMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    const headingMatch = /^#{1,3}\s+(.*)$/.exec(trimmed);

    if (bulletMatch) {
      if (listItems[0]?.ordered) {
        flushList(idx);
      }
      listItems.push({ ordered: false, text: bulletMatch[1] ?? '' });
      return;
    }
    if (orderedMatch) {
      if (listItems.length > 0 && !listItems[0]?.ordered) {
        flushList(idx);
      }
      listItems.push({ ordered: true, text: orderedMatch[1] ?? '' });
      return;
    }

    flushList(idx);
    if (!trimmed) {
      return;
    }
    if (headingMatch) {
      blocks.push(
        <p key={`h-${idx}`} className="mt-1.5 text-sm font-bold text-stone-900">
          {renderInline(headingMatch[1] ?? '', `h-${idx}`)}
        </p>,
      );
      return;
    }
    blocks.push(
      <p key={`p-${idx}`} className="leading-relaxed">
        {renderInline(trimmed, `p-${idx}`)}
      </p>,
    );
  });

  flushList(lines.length);
  return <div className="space-y-1.5 text-[14px] text-stone-800">{blocks}</div>;
}
