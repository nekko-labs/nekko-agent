import React from 'react';
import { CheckIcon } from '../icons.js';

export interface PickRow {
  id: string;
  /** The name, with whatever marks it (a slash, a star). */
  label: React.ReactNode;
  /** A second, muted part: the description, or the prompt's text. */
  hint?: string;
  checked: boolean;
  title?: string;
}

/**
 * The rows of the composer's **+** menu for skills and saved prompts. A click,
 * Enter or Space toggles a row and the list stays open, so several can be picked
 * in one go; a checked row is one that is on. **Done** closes the menu (Escape
 * and a click outside do too, in the menu that holds this).
 */
export function PickList({ rows, onToggle, onDone, className = '' }: {
  rows: readonly PickRow[];
  onToggle: (id: string) => void;
  onDone: () => void;
  className?: string;
}) {
  return (
    <div className={className} data-pick-list>
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          role="menuitemcheckbox"
          aria-checked={row.checked}
          data-pick-row={row.id}
          className={`flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left hover:bg-surface-2 ${row.checked ? 'bg-accent-soft' : ''}`}
          title={row.title}
          onClick={() => onToggle(row.id)}
        >
          <span className="grid h-3.5 w-3.5 shrink-0 place-items-center text-accent" aria-hidden="true">{row.checked && <CheckIcon className="h-3.5 w-3.5" />}</span>
          {row.label}
          {row.hint && <span className="min-w-0 flex-1 truncate text-2xs text-ink-faint" aria-hidden="true">{row.hint}</span>}
        </button>
      ))}
      <div className="mt-1 border-t border-line pt-1">
        <button type="button" role="menuitem" data-pick-done className="flex w-full items-center justify-end rounded-lg px-3 py-1 text-xs text-accent hover:bg-surface-2" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
