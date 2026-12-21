// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AutomationTask } from '@nekko-agent/shared';
import { whatIDidTask } from '../whatIDid.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tasks: AutomationTask[] = [];
let tasksUpdated: ((t: AutomationTask[]) => void) | undefined;
const nekko = {
  listTasks: vi.fn(async () => tasks),
  onTasksUpdated: vi.fn((cb: (t: AutomationTask[]) => void) => { tasksUpdated = cb; return () => {}; }),
  createTask: vi.fn(async () => tasks),
  runTaskNow: vi.fn(async () => {}),
  updateTask: vi.fn(async () => tasks),
  deleteTask: vi.fn(async () => tasks),
  getSession: vi.fn(async (id: string) => ({ id, messages: [
    { id: 'u', role: 'user', content: 'Summarize', createdAt: 1 },
    { id: 'm', role: 'assistant', content: 'You shipped **the panel**.', createdAt: Date.now() - 3_600_000 },
  ] })),
};
(window as unknown as { nekko: object }).nekko = nekko;

const { WhatIDidTab } = await import('./WhatIDidTab.js');
const { SystemAutomations } = await import('./SystemAutomations.js');

// An hour ago, but never before midnight: run just after midnight, an hour ago is yesterday.
const daily: AutomationTask = {
  ...whatIDidTask('day'), id: 't1', status: 'active', createdAt: 1, runCount: 1, lastRunAt: Math.max(Date.now() - 3_600_000, new Date().setHours(0, 0, 0, 0)), nextRunAt: new Date(new Date().setHours(36, 0, 0, 0)).getTime(), lastSessionId: 's1',
} as AutomationTask;

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => { vi.clearAllMocks(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root?.unmount()); host.remove(); });

async function render(node: React.ReactElement) {
  await act(async () => { root!.render(node); });
  await act(async () => {});
}

const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;

describe('What I did', () => {
  it('offers to set a period up, and creates its system automation', async () => {
    tasks = [];
    await render(<WhatIDidTab onOpenChat={vi.fn()} />);
    expect(host.querySelector('[data-did-setup]')?.textContent).toContain('in the last 24 hours, every day');
    await act(async () => { button('Set it up').click(); });
    expect(nekko.createTask).toHaveBeenCalledWith(expect.objectContaining({ system: 'whatIDid.day', digestMs: 86_400_000, intervalMs: 86_400_000, kind: 'recurring' }));
  });

  it('shows the latest summary with its actions, and Refresh runs it now', async () => {
    tasks = [daily];
    const open = vi.fn();
    await render(<WhatIDidTab onOpenChat={open} />);
    expect(nekko.getSession).toHaveBeenCalledWith('s1');
    expect(host.querySelector('.next-up__did-summary strong')?.textContent).toBe('the panel');
    expect(host.textContent).toContain('Last ran today');
    expect(host.textContent).toContain('next tomorrow');
    button('Refresh').click();
    expect(nekko.runTaskNow).toHaveBeenCalledWith('t1');
    button('Open chat').click();
    expect(open).toHaveBeenCalledWith('s1');
  });

  it('says it is writing while a run is under way, and keeps the last summary', async () => {
    tasks = [daily];
    await render(<WhatIDidTab onOpenChat={vi.fn()} />);
    await act(async () => { tasksUpdated!([{ ...daily, nextRunAt: undefined, lastSessionId: 's2' }]); });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Writing…');
    expect(button('Refresh').disabled).toBe(true);
    expect(host.querySelector('.next-up__did-summary')).not.toBeNull();
    expect(nekko.getSession).not.toHaveBeenCalledWith('s2');
  });

  it('lists system automations apart, and each can be paused or removed', async () => {
    tasks = [daily, { ...daily, id: 'mine', title: 'My nightly report', system: undefined, digestMs: undefined }];
    await render(<SystemAutomations onOpenChat={vi.fn()} />);
    const rows = host.querySelectorAll('[data-system-automation]');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('What I did today');
    expect(rows[0].textContent).toContain('Writes What I did for the last 24 hours from your chats, every day.');
    expect(host.textContent).not.toContain('My nightly report');
    button('Pause').click();
    expect(nekko.updateTask).toHaveBeenCalledWith('t1', { status: 'paused' });
    await act(async () => { button('Remove').click(); });
    expect(nekko.deleteTask).toHaveBeenCalledWith('t1');
  });
});
