import { createContext, useContext, useState } from 'react';
import type { ToolResult } from '@nekko-agent/shared';
import { isCut } from '../../chatPages.js';

/** Reads a cut tool output in full and puts it in the chat on screen; null where that can't be done. */
export const WholeOutputContext = createContext<((result: ToolResult) => Promise<void>) | null>(null);

/** Under a tool's output that was too long to arrive with its chat from another computer. */
export function RestOfOutput({ result }: { result?: ToolResult }) {
  const read = useContext(WholeOutputContext);
  const [state, setState] = useState<'idle' | 'reading' | 'failed'>('idle');
  if (!result || !isCut(result) || !read) return null;
  const load = () => {
    setState('reading');
    read(result).then(() => setState('idle'), () => setState('failed'));
  };
  return (
    <div className="mt-1 flex items-center gap-2 font-sans text-xs text-ink-faint" data-rest-of-output>
      <span role="status">{state === 'failed' ? "Couldn't load the rest." : 'This output was cut to load faster.'}</span>
      <button type="button" className="font-medium text-accent hover:underline disabled:opacity-50" disabled={state === 'reading'} onClick={load}>
        {state === 'reading' ? 'Loading…' : state === 'failed' ? 'Try again' : 'Show all'}
      </button>
    </div>
  );
}
