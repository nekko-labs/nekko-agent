import React, { useEffect, useRef } from 'react';
import type { ConnectorAccount } from '@nekko-agent/shared';

/**
 * Small pieces the connector account wizard and the account's own panel share:
 * an avatar, a tick or radio row, and the dialog's footer.
 */

/** The account's picture, or its initial. Not an icon, so it keeps a soft disc (the design's avatar). */
export function Avatar({ account, size = 32 }: { account: Pick<ConnectorAccount, 'avatar' | 'account' | 'name'>; size?: number }) {
  const letter = ((account.name ?? account.account).trim()[0] ?? '?').toUpperCase();
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  return account.avatar ? (
    <img src={account.avatar} alt="" aria-hidden className="shrink-0 rounded-full object-cover" style={style} referrerPolicy="no-referrer" />
  ) : (
    <span className="grid shrink-0 place-items-center rounded-full bg-surface-2 font-medium text-ink-soft" style={style} aria-hidden>
      {letter}
    </span>
  );
}

/**
 * A row you tick (checkbox, with a half state) or pick (radio). The whole row
 * is the target; it keeps the 44px height under a finger.
 */
export function PickRow({
  type, checked, partial = false, onChange, name, leading, title, detail, trailing, disabled = false, indent = false,
}: {
  type: 'checkbox' | 'radio';
  checked: boolean;
  partial?: boolean;
  onChange: (next: boolean) => void;
  /** The radio group's name. */
  name?: string;
  leading?: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
  trailing?: React.ReactNode;
  disabled?: boolean;
  indent?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial && !checked;
  }, [partial, checked]);
  return (
    <label className={`quiet-row pointer-coarse:min-h-11 cursor-pointer ${indent ? 'ml-5 w-auto' : ''}`} aria-disabled={disabled || undefined}>
      <input
        ref={ref}
        type={type}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="m-0 h-4 w-4 shrink-0 cursor-pointer"
        style={{ accentColor: 'var(--accent)' }}
      />
      {leading != null && <span className="flex shrink-0 items-center">{leading}</span>}
      <span className="flex min-w-0 flex-1 flex-col" style={{ gap: 'var(--q-tight)' }}>
        <span className={`truncate text-sm font-medium ${checked && type === 'radio' ? 'text-accent' : ''}`}>{title}</span>
        {detail != null && <span className="truncate text-xs text-ink-faint">{detail}</span>}
      </span>
      {trailing}
    </label>
  );
}

/** The dialog's footer: Back at the left, the step's actions at the right. */
export function Foot({ left, right }: { left?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-2 pt-5 max-[599px]:flex-col-reverse max-[599px]:items-stretch">
      {left}
      <span className="flex-1 max-[599px]:hidden" />
      {right}
    </div>
  );
}
