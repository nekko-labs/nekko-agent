import { readTasks } from './flow/flowReads.js';
import React, { useEffect, useState } from 'react';
import type { AutomationTask } from '@nekko-agent/shared';
import { taskCadence } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { track } from '../usage.js';
import { FeatureFeedback } from './FeatureFeedback.js';
import { when } from '../nextUp.js';
import { periodOf, systemPurpose, whatIDidTask } from '../whatIDid.js';

/** Every automation task, kept current from `tasks:updated`. `null` until the first read. */
export function useAutomationTasks(): AutomationTask[] | null {
  const [tasks, setTasks] = useState<AutomationTask[] | null>(null);
  useEffect(() => {
    let initial = true;
    void readTasks().then((t) => { if (initial) setTasks(t); }).catch(() => { if (initial) setTasks([]); });
    const off = window.nekko.onTasksUpdated((t) => { initial = false; setTasks(t); });
    return () => { initial = false; off(); };
  }, []);
  return tasks;
}

/** A run is under way: the engine clears `nextRunAt` while it runs. */
export const isWriting = (t: AutomationTask) => t.status === 'active' && t.nextRunAt == null && t.lastRunAt != null;

/** "today at 09:00", "tomorrow", "on Friday", "on 3 Jan": when something will happen. */
export function whenNext(at: number, now = Date.now()): string {
  const d = new Date(at), n = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(n)) / 86400000);
  if (days <= 0) return `today at ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'tomorrow';
  if (days < 7) return `on ${d.toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `on ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

/** Where a system automation is in its cycle, in a few words. */
export function systemState(t: AutomationTask, now: number): string {
  if (t.status === 'paused') return 'Paused';
  if (t.status === 'error') return t.lastResult || 'Its last run failed';
  if (isWriting(t)) return 'Running now';
  if (t.waitingSince) return 'Waiting until you step away';
  const last = t.lastRunAt ? `Last ran ${when(t.lastRunAt, now)}` : 'Not run yet';
  return t.nextRunAt && t.nextRunAt > now ? `${last} · next ${whenNext(t.nextRunAt, now).replace(/^on /, '')}` : last;
}

/**
 * The Automations page's System automations: what Nekko Agent set up for
 * the person (the What I did summaries), apart from the ones they made, so
 * they can tell what the app runs on their behalf and turn it off.
 */
export function SystemAutomations({ onOpenChat }: { onOpenChat?: (sessionId: string) => void }) {
  const tasks = useAutomationTasks();
  const openChatPane = useStore((s) => s.openChatPane);
  const open = onOpenChat ?? openChatPane;
  const now = Date.now();
  const system = (tasks ?? []).filter((t) => t.system).sort((a, b) => (a.intervalMs ?? 0) - (b.intervalMs ?? 0));
  const remove = async (t: AutomationTask) => {
    await window.nekko.deleteTask(t.id);
    track('system_automations', 'removed', t.system);
    const period = periodOf(t);
    useStore.getState().pushToast('info', `${t.title} removed. Its summaries stay in your chats.`, period ? {
      action: { label: 'Undo', run: () => void window.nekko.createTask(whatIDidTask(period)) },
    } : undefined);
  };
  return <section className="mx-auto max-w-3xl" data-system-automations aria-labelledby="system-automations-title">
    <h2 id="system-automations-title" className="text-sm font-semibold">System automations</h2>
    <p className="mt-1 text-xs text-ink-soft">
      Nekko Agent set these up for you when you asked for them. They run on this computer with your default model and read only your chats here, never incognito ones.
      Pause or remove any of them; set them up again from Next up, under What I did.
    </p>
    {tasks === null ? <p className="mt-3 text-sm text-ink-soft" role="status">Loading…</p>
      : system.length === 0 ? <p className="mt-3 text-sm text-ink-soft">None yet. Open Next up beside View on the Agents page, pick What I did, and choose Set it up.</p>
      : <ul className="mt-3 divide-y divide-line border-y border-line" aria-label="System automations">
        {system.map((t) => <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5" data-system-automation={t.system}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{t.title}</p>
            <p className="text-xs text-ink-soft">{systemPurpose(t)}</p>
            <p className={`text-2xs ${t.status === 'error' ? 'text-danger-text' : 'text-ink-faint'}`}>{taskCadence(t)} · {systemState(t, now)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {t.lastSessionId && t.lastRunAt != null && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { track('system_automations', 'opened_chat', t.system); open(t.lastSessionId!); }}>Open latest</button>}
            <button type="button" className="btn btn-sm btn-ghost" disabled={isWriting(t)} onClick={() => { track('system_automations', 'ran', t.system); void window.nekko.runTaskNow(t.id); }}>Run now</button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { track('system_automations', t.status === 'active' ? 'paused' : 'resumed', t.system); void window.nekko.updateTask(t.id, { status: t.status === 'active' ? 'paused' : 'active' }); }}>
              {t.status === 'active' ? 'Pause' : 'Resume'}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void remove(t)}>Remove</button>
          </div>
        </li>)}
      </ul>}
    <FeatureFeedback className="mt-4" feature="system_automations" source="automations" label="System automations" />
  </section>;
}
