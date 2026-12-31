import { useCallback, useEffect, useRef, useState } from 'react';

import type { WebTaskControl, WebTaskState } from '@nekko-agent/shared';
import { GfGlobeIcon } from '../../gentleface-icons.js';

/** How often the strip asks the window shell what the task is doing. */
export const WEB_TASK_POLL_MS = 2000;

export interface WebTaskStripWords { title: string; note?: string; actions: Array<{ op: WebTaskControl; label: string }> }

/** What the strip says and offers for each state. Someone else's window (a sign-in) offers nothing. */
export function webTaskStripWords(state: WebTaskState): WebTaskStripWords | null {
  if (!state.active) return null;
  if (state.signingIn) return { title: 'Sign-in window open', note: 'Nekko cannot see it. Close the window when you are done.', actions: [] };
  if (state.takenOver) return { title: 'You have the browser window', note: 'Nekko cannot see it or act in it until you hand it back.', actions: [{ op: 'handBack', label: 'Hand back' }] };
  if (state.paused) return { title: 'Web task paused', note: 'Nothing happens in the browser until you resume.', actions: [{ op: 'resume', label: 'Resume' }, { op: 'takeOver', label: 'Take over' }] };
  return { title: 'Web task', actions: [{ op: 'pause', label: 'Pause' }, { op: 'takeOver', label: 'Take over' }] };
}

export function WebTaskStripView({ state, onControl, error }: { state: WebTaskState; onControl: (op: WebTaskControl) => void; error?: string }) {
  const words = webTaskStripWords(state);
  if (!words) return null;
  return (
    <div
      role="status"
      aria-label={words.title}
      data-web-task-strip={state.takenOver ? 'taken-over' : state.signingIn ? 'signing-in' : state.paused ? 'paused' : 'running'}
      className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-1.5"
    >
      <span className="text-xs font-semibold">{words.title}</span>
      {state.host && (
        <span className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 font-mono text-2xs text-ink-soft" data-web-task-site>
          <GfGlobeIcon className="h-3 w-3" />{state.host}
        </span>
      )}
      {words.note && <span className="min-w-0 flex-1 basis-48 text-2xs text-ink-faint">{words.note}</span>}
      {error && <span role="alert" className="text-2xs text-danger">{error}</span>}
      <span className="ml-auto flex items-center gap-1.5">
        {words.actions.map(({ op, label }) => (
          <button key={op} type="button" data-web-task-control={op} onClick={() => onControl(op)} className="btn-outline rounded-lg px-2.5 py-1 text-xs">
            {label}
          </button>
        ))}
      </span>
    </div>
  );
}

const NONE: WebTaskState = { active: false, host: '', paused: false, takenOver: false, signingIn: false };

/**
 * The chat's own controls for its web task: pause, resume, take the window,
 * hand it back (spec/agents/web-tasks.md). It asks the window shell while a
 * turn runs or a task is open, and not otherwise. Absent where the shell has
 * no agent browser (the Local Web UI, a phone).
 */
type StripProps = { sessionId: string; streaming: boolean };

export function WebTaskStrip(props: StripProps) {
  // Cold chat switches should not install the browser poller or its effects.
  // Keep it mounted after a turn so an active task can outlive streaming.
  const [started, setStarted] = useState(false);
  if (!started && props.streaming) setStarted(true);
  return started ? <TaskMonitor {...props} /> : null;
}

function TaskMonitor({ sessionId, streaming }: StripProps) {
  const [state, setState] = useState<WebTaskState>(NONE);
  const [error, setError] = useState<string>();
  const live = useRef(true);
  const watch = streaming || state.active;

  const read = useCallback(async () => {
    const next = await window.nekko.webTaskState?.(sessionId).catch(() => NONE) ?? NONE;
    if (live.current) setState(next);
  }, [sessionId]);

  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { setState(NONE); setError(undefined); }, [sessionId]);
  useEffect(() => {
    if (!watch || !window.nekko.webTaskState) return;
    void read();
    const timer = setInterval(() => void read(), WEB_TASK_POLL_MS);
    return () => clearInterval(timer);
  }, [watch, read]);

  const control = useCallback(async (op: WebTaskControl) => {
    setError(undefined);
    try {
      const next = await window.nekko.webTaskControl?.(sessionId, op);
      if (next && live.current) setState(next);
    } catch (e) {
      // The task closed between the last look and the click.
      if (live.current) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : 'That did not work.'); void read(); }
    }
  }, [sessionId, read]);

  return <WebTaskStripView state={state} onControl={(op) => void control(op)} error={error} />;
}
