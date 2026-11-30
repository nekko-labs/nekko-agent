import React, { useCallback, useId, useRef } from 'react';
import { TipBubble } from './HoverTip.js';

export function PromptReuseTip({ onDismiss, onSave }: { onDismiss: () => void; onSave: () => void }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const anchor = useCallback(() => trigger.current?.getBoundingClientRect() ?? null, []);
  return <>
    <button ref={trigger} type="button" className="btn btn-ghost text-xs" aria-controls={id} aria-expanded="true"
      onClick={() => primary.current?.focus()} onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); onDismiss(); }
        if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); primary.current?.focus(); }
      }}>
      Save this prompt?
    </button>
    <TipBubble id={id} anchor={anchor} side="top" className="hover-tip-rich pointer-events-auto!" role="dialog" label="Save this prompt?" interactive>
      <div onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onDismiss(); } }}>
        <p role="status" className="text-ink">You’ve run a similar prompt three times.</p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={onDismiss}>No thanks</button>
          <button ref={primary} type="button" className="btn btn-primary" onClick={onSave}>Save prompt</button>
        </div>
      </div>
    </TipBubble>
  </>;
}
