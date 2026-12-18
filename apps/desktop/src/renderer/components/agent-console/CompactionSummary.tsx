import React, { useId, useState } from 'react';
import type { ChatMessage } from '@nekko-agent/shared';
import { Markdown } from '../Markdown.js';
import { ChevronIcon } from '../../icons.js';

function contextSize(result: ChatMessage['compaction']) {
  const count = (n?: number) => n != null && Number.isSafeInteger(n) && n > 0 ? n.toLocaleString() : '';
  const before = count(result?.tokensBefore);
  const after = count(result?.tokensAfter);
  if (!before && !after) return '';
  const label = before && after ? 'Context' : after ? 'New context' : 'Previous context';
  return (result?.estimated ? 'Estimated ' + label.toLowerCase() : label)
    + ': ' + [before, after].filter(Boolean).join(' → ') + ' tokens';
}

/** How long after finishing a compaction still plays its cut. */
const FRESH_MS = 5000;

/** The gap between the two halves of the chat, with each half's shadow on it. */
function PaperCut() {
  return (
    <div className="paper-cut-table" aria-hidden="true">
      <div className="paper-cut-edge upper"><i /></div>
      <div className="paper-cut-edge lower"><i /></div>
    </div>
  );
}

export function CompactionSummary({ message, latest }: { message: ChatMessage; latest: boolean }) {
  const [open, setOpen] = useState(false);
  const summaryId = useId();
  const result = message.compaction;
  const claude = result?.by === 'claude-code';
  // Older Nekko summaries carry the date of the last message they replaced.
  const at = result?.completedAt ?? (claude ? message.createdAt : undefined);
  const date = at && Number.isFinite(new Date(at).getTime()) ? new Date(at) : null;
  // Only a compaction that just finished pulls apart; scrolling back to one does not.
  const [fresh] = useState(() => latest && !!date && Math.abs(Date.now() - date.getTime()) < FRESH_MS);
  const count = result?.summarized ?? 0;
  const summarized = count > 0 ? count + ' earlier message' + (count === 1 ? '' : 's') + ' summarized' : 'Earlier conversation summarized';
  const why = result?.trigger === 'auto' ? 'Automatically, near the context limit' : result?.trigger === 'manual' ? 'On /compact' : '';
  const size = contextSize(result);
  const hasSummary = !!message.content.trim();
  const heading = (
    <>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <span className="font-medium text-ink">{claude ? 'Claude Code compacted the conversation' : 'Conversation compacted'}</span>
        {date && <time className="text-xs text-ink-soft" dateTime={date.toISOString()} title={date.toLocaleString()}>
          {date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
        </time>}
      </span>
      <span className="block text-xs text-ink-soft">{[why, summarized].filter(Boolean).join(' · ')}</span>
      {size && <span className="block text-xs tabular-nums text-ink">{size}</span>}
    </>
  );
  return (
    <section className="paper-cut min-w-0 text-sm" data-compaction={latest ? 'latest' : 'earlier'} data-fresh={fresh || undefined}>
      <PaperCut />
      {hasSummary ? (
        <button type="button" className="group relative grid w-full gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          onClick={() => setOpen(value => !value)} aria-expanded={open} aria-controls={summaryId}>
          {heading}
          <span className="flex items-center gap-1 text-xs font-medium text-accent group-hover:underline">
            <ChevronIcon className={'size-3 motion-safe:transition-transform ' + (open ? 'rotate-90' : '')} />
            {open ? 'Hide summary' : 'Show summary'}
          </span>
        </button>
      ) : <div className="relative grid gap-1">{heading}</div>}
      <div id={summaryId} hidden={!open} className="relative pt-2 text-ink-soft">
        {open && hasSummary && <>
          <p className="mb-1 text-xs font-medium">{latest ? 'Summary the model continues from' : 'Earlier summary'}</p>
          <Markdown text={message.content} />
        </>}
      </div>
    </section>
  );
}
