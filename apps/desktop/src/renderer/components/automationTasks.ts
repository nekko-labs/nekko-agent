import { readTasks } from './flow/flowReads.js';
import { useEffect, useState } from 'react';
import type { AutomationTask } from '@nekko-agent/shared';
import { when } from '../nextUp.js';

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
