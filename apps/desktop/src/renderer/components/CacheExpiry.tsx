import React, { useEffect, useState } from 'react';
import { CACHE_WARN_MS, FRESH_CHAT_MIN_TOKENS, formatCountdown, formatIdle, formatUsd, resendCost, type ChatCache } from '../promptCache.js';
import { formatContextTokens } from './ChatMetrics.js';

/** Redraw every `stepMs` until `until`, then once more at it (so an expiry lands on time). */
function useClock(until: number | undefined, stepMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === undefined) return;
    setNow(Date.now());
    const left = until - Date.now();
    if (left <= 0) return;
    const tick = window.setInterval(() => setNow(Date.now()), stepMs);
    const end = window.setTimeout(() => { window.clearInterval(tick); setNow(Date.now()); }, left + 50);
    return () => { window.clearInterval(tick); window.clearTimeout(end); };
  }, [until, stepMs]);
  return now;
}

/** True once `cache` has expired; flips by itself at the moment it does. */
export function useCacheExpired(cache: ChatCache | null): boolean {
  const now = useClock(cache?.expiresAt, 30_000);
  return !!cache && now >= cache.expiresAt;
}

function at(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * The composer's countdown: a ring that empties over the cache's lifetime and
 * the time left beside it, gone once the cache is cold (the transcript says so
 * then). Its tooltip says what the cache is saving.
 */
export function CacheChip({ cache, tokens, auth }: { cache: ChatCache; tokens: number; auth?: 'apikey' | 'subscription' }) {
  const now = useClock(cache.expiresAt, 1000);
  const left = cache.expiresAt - now;
  if (left <= 0) return null;
  const share = Math.min(100, (left / (cache.expiresAt - cache.touchedAt)) * 100);
  const warn = left <= CACHE_WARN_MS;
  const tone = warn ? 'var(--warning)' : 'var(--success)';
  const cost = resendCost(cache.modelId, tokens, auth);
  return (
    <div className="group relative flex min-w-0 shrink-0 items-center text-2xs text-ink-faint" data-cache-chip={warn ? 'ending' : 'warm'}>
      <span
        className="flex h-6 cursor-default items-center gap-2 rounded-md px-2 tabular-nums outline-hidden focus-visible:ring-2 focus-visible:ring-(--ring)"
        tabIndex={0}
        aria-label={`Prompt cache: ${formatCountdown(left)} left`}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 -rotate-90">
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--surface-2)" strokeWidth="3" />
          <circle cx="8" cy="8" r="6.5" fill="none" stroke={tone} strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={`${share} 100`} className="transition-[stroke-dasharray,stroke] duration-300" />
        </svg>
        <span className={warn ? 'text-(--warning-text)' : 'text-ink-soft'}>cache {formatCountdown(left)}</span>
      </span>
      <div
        className="pointer-events-none absolute bottom-7 right-0 z-40 hidden w-64 rounded-xl border border-line p-3 text-2xs shadow-(--shadow-float) group-hover:block group-focus-within:block"
        style={{ background: 'var(--surface)' }}
        role="tooltip"
      >
        <p className="font-semibold text-ink">Prompt cache is warm until {at(cache.expiresAt)}</p>
        <p className="mt-1 text-ink-soft">
          {tokens > 0 ? `Your next message reuses about ${formatContextTokens(tokens)} cached tokens` : 'Your next message reuses this chat from the cache'}
          {cost ? `, about ${formatUsd(cost.warm)} instead of ${formatUsd(cost.cold)}` : ''}. Each reply keeps it warm for 5 more minutes.
        </p>
      </div>
    </div>
  );
}

/**
 * Under the last reply once the cache has gone cold: when it went, what the
 * next message costs to send, and, for a long chat, the cheaper ways on.
 */
export function CacheExpiredNote({ cache, tokens, conversationTokens, auth, onNewChat, onSummarize }: {
  cache: ChatCache;
  /** The context the next message re-sends. */
  tokens: number;
  /** The part of it that is conversation, which a new chat would leave behind. */
  conversationTokens: number;
  auth?: 'apikey' | 'subscription';
  onNewChat: () => void;
  /** Absent where Nekko does not compact (Claude Code keeps its own context). */
  onSummarize?: () => void;
}) {
  const cost = resendCost(cache.modelId, tokens, auth);
  const suggest = conversationTokens >= FRESH_CHAT_MIN_TOKENS;
  return (
    <div className="cache-expired fade-in" role="status" data-cache-expired>
      <p className="cache-expired-rule"><span>Cache expired {at(cache.expiresAt)}</span></p>
      <p className="text-center text-xs text-ink-faint">
        {tokens > 0 ? `Your next message re-sends about ${formatContextTokens(tokens)} tokens at full price` : 'Your next message re-sends the whole chat at full price'}{cost ? ` (about ${formatUsd(cost.cold)})` : ''}.
        {suggest && ' Moving on to something new? A new chat is cheaper.'}
      </p>
      {suggest && (
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <button type="button" className="btn h-7 px-3 text-xs" onClick={onNewChat} title="A blank chat on the same folder and model. Nothing from this chat is sent.">
            New chat
          </button>
          {onSummarize && (
            <button type="button" className="btn h-7 px-3 text-xs" onClick={onSummarize} title="Reads this chat once to summarize it; later messages send only the summary. This chat stays as it is.">
              Summarize into new chat
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** An earlier expiry, between the turns it sat between. */
export function CacheGapDivider({ idleMs }: { idleMs: number }) {
  return (
    <p className="cache-expired-rule" data-cache-gap title="The prompt cache had expired, so this message re-sent the whole chat at full price.">
      <span>Cache expired · idle {formatIdle(idleMs)}</span>
    </p>
  );
}
