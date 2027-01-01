import React from 'react';
import { CheckIcon } from '../../icons.js';

/** The tick at the end of a row: a check in the accent when the row is on, nothing when it is off. */
export function Tick({ on }: { on: boolean }) {
  return (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center text-accent" aria-hidden="true">
      {on && <CheckIcon className="h-4 w-4" />}
    </span>
  );
}

/**
 * One pickable row: leading mark, a title with one line of detail under it,
 * metadata at the right and a tick. Selected is the title in the accent plus
 * the check (docs/design-system.md), never a border.
 */
export function PickRow({
  on,
  disabled = false,
  mark,
  title,
  badge,
  detail,
  meta,
  onToggle,
  ...rest
}: {
  on: boolean;
  disabled?: boolean;
  mark?: React.ReactNode;
  title: React.ReactNode;
  badge?: React.ReactNode;
  detail: React.ReactNode;
  meta?: React.ReactNode;
  onToggle: () => void;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      disabled={disabled}
      onClick={onToggle}
      className="quiet-row flex w-full items-center gap-2 py-2 text-left disabled:cursor-not-allowed disabled:opacity-60"
      {...rest}
    >
      {mark}
      <span className="min-w-0 flex-1">
        {/* A long name drops the badge to the next line rather than being cut short by it. */}
        <span className="flex flex-wrap items-center gap-x-2">
          <span className="max-w-full truncate text-sm font-medium" style={{ color: on ? 'var(--accent)' : undefined }}>{title}</span>
          {badge}
        </span>
        {/* Wraps rather than truncates (the last part, the speed, is what the line is for), and only
            between its " · " parts, so "~27 tok/s" never splits across lines. */}
        <span className="block text-xs leading-snug text-ink-faint">
          {typeof detail === 'string'
            ? detail.split(' · ').map((part, i, all) => (
                <React.Fragment key={i}>
                  <span className="whitespace-nowrap">{part}{i < all.length - 1 && ' ·'}</span>{i < all.length - 1 && ' '}
                </React.Fragment>
              ))
            : detail}
        </span>
      </span>
      {meta && <span className="shrink-0 text-xs text-ink-faint">{meta}</span>}
      <Tick on={on} />
    </button>
  );
}

/** "For you": the picks that answer what was chosen in setup. */
export function ForYou() {
  return <span className="shrink-0 whitespace-nowrap rounded-full px-2 text-2xs font-medium text-accent" style={{ background: 'var(--accent-soft)' }}>For you</span>;
}

/** A section's label with its one line, the design system's group label. */
export function SectionHead({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline gap-2">
      <h2 className="text-sm font-semibold">{children}</h2>
      {aside && <span className="text-xs text-ink-faint">{aside}</span>}
    </div>
  );
}
