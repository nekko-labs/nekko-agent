import { useRef, useState } from 'react';
import { tx } from '../../texts.js';
import { KEY_GROUPS, enterKey, groupState, normalizeKey } from './recoveryKeyText.js';
import '../banner/banner.css';

/** The key, group by group. It arrives in turn, and a copy runs through it. */
export function KeyShown({ recoveryKey, copied = 0 }: { recoveryKey: string; /** How many times it was copied. */ copied?: number }) {
  return (
    <div key={copied} className="key-groups" data-copied={copied > 0 || undefined} data-testid="recovery-key" role="group" aria-label={tx('Recovery key')}>
      {recoveryKey.split('-').map((g, i) => <span key={i} style={{ '--i': i } as React.CSSProperties}>{g}</span>)}
    </div>
  );
}

/** Eleven boxes to type or paste a key into. A full group moves on to the next, and only the wrong one shakes. */
export function KeyGroups({ groups, onChange, recoveryKey, disabled = false }: {
  groups: string[]; onChange: (groups: string[]) => void;
  /** The key itself, while this computer still has it: each group is then checked as it is typed. */
  recoveryKey?: string | null; disabled?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [pasted, setPasted] = useState(false);
  const expected = recoveryKey?.split('-');
  const focus = (i: number) => root.current?.querySelectorAll('input')[i]?.focus();
  const enter = (i: number, text: string) => {
    const r = enterKey(groups, i, text);
    setPasted(normalizeKey(text).length > 5);
    onChange(r.groups);
    // A wrong group keeps the focus, so it can be put right.
    if (r.next !== i && groupState(r.groups[i], expected?.[i]) !== 'no') focus(r.next);
  };
  const states = groups.map((g, i) => groupState(g, expected?.[i]));
  const wrong = states.indexOf('no');
  return (
    <>
      <div ref={root} className="key-groups" data-pasted={pasted || undefined} role="group" aria-label={tx('Recovery key')}>
        {groups.map((g, i) => (
          <input key={i} value={g} disabled={disabled} spellCheck={false} autoComplete="off" autoCapitalize="characters" style={{ '--i': i } as React.CSSProperties}
            aria-label={tx('Group {n} of {total}', { n: i + 1, total: KEY_GROUPS })} aria-invalid={states[i] === 'no' || undefined} data-state={states[i]} data-testid={i === 0 ? 'recovery-typed' : undefined}
            onChange={(e) => enter(i, e.target.value)}
            onPaste={(e) => { e.preventDefault(); enter(i, e.clipboardData.getData('text')); }}
            onKeyDown={(e) => { if (e.key === 'Backspace' && !g && i > 0) { e.preventDefault(); focus(i - 1); } }} />
        ))}
      </div>
      <p role="alert" className="mt-(--q-inline) min-h-5 text-xs text-danger-text">
        {wrong < 0 ? '' : expected ? tx('Group {n} does not match. Look for a letter that reads like a number.', { n: wrong + 1 }) : tx('Group {n} has a character no key uses. Look for a U that is a V.', { n: wrong + 1 })}
      </p>
    </>
  );
}
