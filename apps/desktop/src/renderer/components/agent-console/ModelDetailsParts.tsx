import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { InfoIcon } from '../../icons.js';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { tx, useTexts } from '../../texts.js';
import type { MemoryPool } from './usePickerServers.js';

/**
 * A setting's name with an (i) that says what it does. The words open in
 * place, under the name, so they can be read while the setting is changed.
 */
export function Explained({ label, info, trailing, strong = false, htmlFor, children }: {
  label: string; info?: string; trailing?: React.ReactNode; strong?: boolean; htmlFor?: string; children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const Name = htmlFor ? 'label' : 'span';
  return <div className="min-w-0">
    <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex min-w-0 items-center gap-1">
        <Name htmlFor={htmlFor} className={`min-w-0 text-xs ${strong ? 'font-semibold text-ink-soft' : 'font-medium text-ink'}`}>{label}</Name>
        {info && <button type="button" className={`inline-flex size-6 touch:size-11 shrink-0 items-center justify-center rounded-md hover:text-ink ${open ? 'text-accent' : 'text-ink-faint'}`}
          aria-label={tx('What is {name}?', { name: label })} title={tx('What is {name}?', { name: label })} aria-expanded={open} aria-controls={open ? id : undefined} data-explain onClick={() => setOpen((v) => !v)}>
          <InfoIcon className="size-3.5" aria-hidden="true" />
        </button>}
      </span>
      {trailing != null && <span className="ml-auto flex min-w-0 items-center gap-2">{trailing}</span>}
    </div>
    {open && <p id={id} className="pb-2 text-xs leading-relaxed text-ink-soft motion-safe:animate-[fade_var(--dur-med)_var(--ease-out)]" data-explanation>{info}</p>}
    {children}
  </div>;
}

/** One fact: what it is, and its value at the right edge. */
export function Fact({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return <div className="flex min-w-0 items-baseline justify-between gap-4 py-1 text-xs">
    <dt className="shrink-0 text-ink-soft">{label}</dt><dd className="min-w-0 select-text text-right tabular-nums text-ink wrap-anywhere" title={title}>{children}</dd>
  </div>;
}

export interface OwnMemory { vram?: number; ram?: number }

/** What a pool would hold: everyone else's part, this model's, and the sum. */
export function poolUse(pool: MemoryPool, own: OwnMemory, loaded: boolean): { others: number; own: number; after: number; over: boolean } {
  // On a Mac a model's graphics memory is part of the RAM too.
  const mine = own[pool.key] ?? 0;
  const held = loaded ? Math.min(mine, pool.usedBytes) : mine;
  const others = loaded ? pool.usedBytes - held : pool.usedBytes;
  return { others, own: held, after: others + held, over: others + held > pool.totalBytes };
}

/**
 * Memory in use now, and with this model in it. One bar for each kind, so a
 * model that fits in VRAM but would crowd the RAM shows both.
 */
export function MemoryUse({ pools, own, loaded, updating = false }: { pools: MemoryPool[]; own: OwnMemory | null; loaded: boolean; updating?: boolean }) {
  useTexts();
  return <div className="space-y-2" data-memory-use={loaded ? 'now' : 'estimate'} aria-busy={updating || undefined}>
    {pools.map((pool) => {
      const use = poolUse(pool, own ?? {}, loaded);
      const pct = (n: number) => `${Math.max(0, Math.min(100, (n / pool.totalBytes) * 100))}%`;
      const color = use.over ? 'var(--danger)' : 'var(--accent)';
      const room = Math.max(0, pool.totalBytes - use.others);
      return <div key={pool.key} data-memory-pool={pool.key}>
        <div className="mb-1 flex items-baseline justify-between gap-2 text-2xs text-ink-soft">
          <span>{pool.label}</span>
          <span className={`tabular-nums ${use.over ? 'text-danger-text' : ''}`}>
            {!loaded && use.own > 0
              ? tx('{now} now, {after} of {total} with it', { now: formatBytes(pool.usedBytes), after: formatBytes(use.after), total: formatBytes(pool.totalBytes) })
              : tx('{used} of {total}', { used: formatBytes(pool.usedBytes), total: formatBytes(pool.totalBytes) })}
          </span>
        </div>
        <div role="meter" aria-label={tx('{pool} in use', { pool: pool.label })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((use.after / pool.totalBytes) * 100))}
          className="flex h-1.5 overflow-hidden rounded-full bg-surface-2">
          <span className="h-full transition-[width] duration-(--dur-slow) ease-(--ease-out)" style={{ width: pct(use.others), background: 'color-mix(in srgb, var(--ink-faint) 55%, transparent)' }} />
          <span className="h-full transition-[width] duration-(--dur-slow) ease-(--ease-out)" style={{ width: pct(Math.min(use.own, room)), background: loaded ? color : `repeating-linear-gradient(135deg, ${color} 0 3px, color-mix(in srgb, ${color} 55%, transparent) 3px 6px)` }} />
        </div>
      </div>;
    })}
    {own && pools.length > 0 && <p className="flex flex-wrap gap-x-4 text-2xs text-ink-faint" aria-hidden="true">
      <span className="inline-flex items-center gap-1"><i className="size-2 rounded-xs" style={{ background: 'color-mix(in srgb, var(--ink-faint) 55%, transparent)' }} />{tx('Everything else')}</span>
      <span className="inline-flex items-center gap-1"><i className="size-2 rounded-xs bg-accent" />{tx('This model')}</span>
    </p>}
  </div>;
}

const K = 1024;
export const CONTEXT_MIN_K = 4;

/** Tokens for a stop of the slider, which moves 1K at a time and ends on the model's own maximum. */
export const contextAt = (k: number, max: number) => Math.min(k * K, max);
export const contextStop = (tokens: number, max: number) => Math.max(Math.min(CONTEXT_MIN_K, Math.ceil(max / K)), tokens >= max ? Math.ceil(max / K) : Math.round(tokens / K));

/**
 * Context in steps of 1K tokens, or typed. The change is saved once the slider
 * rests, not on each step of a drag.
 */
export function ContextSlider({ value, max, recommended, onChange, info }: { value: number; max: number; recommended?: number; onChange: (tokens: number) => void; info: string }) {
  useTexts();
  const id = useId();
  const [draft, setDraft] = useState<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<number | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const flush = () => {
    clearTimeout(timer.current);
    const tokens = pending.current;
    pending.current = null;
    if (tokens !== null) change.current(tokens);
  };
  // The keyed details panel may go away before the debounce fires. Save to
  // that model before replacing the panel, not to the newly shown model.
  useLayoutEffect(() => flush, []);
  useEffect(() => { setDraft(null); }, [value]);
  const last = Math.ceil(max / K);
  const first = Math.min(CONTEXT_MIN_K, last);
  const at = draft ?? contextStop(value, max);
  const edit = (k: number, immediate = false) => {
    setDraft(k);
    pending.current = contextAt(k, max);
    if (immediate) flush();
    else {
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 200);
    }
  };
  const place = (k: number) => (last === first ? 0 : (k - first) / (last - first));
  const f = place(at);
  const rec = recommended === undefined ? undefined : contextStop(recommended, max);
  const stop = (x: number) => `calc(2px + (100% - 4px) * ${x})`;
  const commit = () => {
    const k = Number(typed);
    setTyped(null);
    if (typed?.trim() && Number.isFinite(k)) edit(Math.max(first, Math.min(last, Math.round(k))), true);
  };
  return <Explained label={tx('Context')} strong info={info} htmlFor={id} trailing={<>
    <input className="quiet-field w-16! px-2! py-1! text-right text-xs tabular-nums" inputMode="numeric" aria-label={tx('Context in thousands of tokens')} value={typed ?? String(at)}
      onFocus={(e) => e.currentTarget.select()} onChange={(e) => setTyped(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape' && typed !== null) { e.stopPropagation(); setTyped(null); } }} data-context-typed />
    <span className="text-xs text-ink-soft">{tx('K tokens')}</span>
    {rec !== undefined && <button type="button" className="btn btn-ghost px-2! text-xs" disabled={at === rec} title={tx('Puts back only the context')} data-context-reset
      onClick={() => { setTyped(null); edit(rec, true); }}>{tx('Reset')}</button>}
  </>}>
    <span className="effort-track block w-full! pointer-coarse:h-11" data-context-slider>
      <input id={id} type="range" min={first} max={last} step={1} value={at} disabled={first === last} aria-valuetext={tx('{tokens} tokens', { tokens: formatTokens(contextAt(at, max)) })}
        onChange={(e) => edit(Number(e.target.value))} />
      <span aria-hidden="true" className="effort-track__seg effort-track__fill bg-accent" style={{ width: `max(0px, calc((100% - 4px) * ${f} - 4px))` }} />
      <span aria-hidden="true" className="effort-track__seg effort-track__rest" style={{ width: `max(0px, calc((100% - 4px) * ${1 - f} - 4px))` }} />
      {rec !== undefined && rec !== at && <span aria-hidden="true" className="effort-track__dot" style={{ left: stop(place(rec)) }} />}
      <span aria-hidden="true" className="effort-track__handle" style={{ left: stop(f) }} />
    </span>
    <div className="relative flex justify-between gap-2 text-2xs tabular-nums text-ink-faint">
      <span>{first}K</span>
      {rec !== undefined && <span className={`absolute -translate-x-1/2 whitespace-nowrap ${rec === at ? 'text-accent' : ''}`} style={{ left: `clamp(24%, ${place(rec) * 100}%, 74%)` }} data-context-recommended>{rec === at ? tx('Recommended') : tx('Recommended: {tokens}', { tokens: `${rec}K` })}</span>}
      <span>{formatTokens(max).toUpperCase()}</span>
    </div>
  </Explained>;
}
