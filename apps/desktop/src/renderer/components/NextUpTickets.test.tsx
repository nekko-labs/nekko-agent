// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_NEXT_UP, type NextUpPrefs } from '../nextUp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no SMIL; the status icons pause theirs.
Object.assign(SVGSVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });

const today = new Date();
const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const nekko = {
  assignedTasks: vi.fn(async (kind: string) => ({
    me: ['sam'],
    items: kind === 'linear' ? [{ id: 'u1', title: 'ENG-4 Fix sync', subtitle: 'Linear issue', due: iso }, { id: 'u2', title: 'ENG-5 Docs', subtitle: 'Linear issue' }]
      : kind === 'todoist' ? [{ id: 't1', title: 'Buy stamps', url: 'https://todoist.com/t1' }]
      : kind === 'gdocs' ? [{ id: 'd1', title: 'Launch plan', subtitle: 'Google Doc · edited 2026-12-18', url: 'https://docs.google.com/d1' }] : [],
  })),
  updateTicket: vi.fn(async () => ({ ok: true })),
  // Google Docs is on through a Google account, so only connectors:list has it.
  listConnectors: vi.fn(async () => [{ kind: 'linear', connected: true }, { kind: 'todoist', connected: true }, { kind: 'gdocs', connected: true, via: 'accounts' }]),
  telemetryCapture: vi.fn(async () => null),
};
(window as unknown as { nekko: object }).nekko = nekko;
const { useStore } = await import('../store.js');
const { NextUpPanel } = await import('./NextUpPanel.js');

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({ settings: { connectors: [{ kind: 'linear', connected: true }] } } as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root?.unmount()); host.remove(); });

async function render(prefs: Partial<NextUpPrefs>) {
  await act(async () => {
    root!.render(<NextUpPanel prefs={{ ...DEFAULT_NEXT_UP, show: true, tab: 'next', ...prefs }} setPrefs={vi.fn()} pending={{}} sessions={[]} running={new Set()} onOpenChat={vi.fn()} onHandToAgent={vi.fn()} onReviewUnfinished={() => {}} />);
  });
  await act(async () => { await Promise.resolve(); });
}
const titles = () => [...host.querySelectorAll('[data-next-up-section="assigned"] .next-up__item-title')].map((t) => t.textContent);
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

describe('tickets assigned to you', () => {
  it('reads your own tickets, soonest due first, with the due day and no update buttons while updates are off', async () => {
    await render({});
    expect(nekko.assignedTasks).toHaveBeenCalledWith('linear');
    expect(titles()).toEqual(['ENG-4 Fix sync', 'ENG-5 Docs']);
    expect(host.querySelector('.next-up__due')?.textContent).toBe('Due today');
    expect(button('Mark ENG-4 Fix sync done in Linear')).toBeNull();
  });

  it('marks a ticket done and comments once updates are on for its tool', async () => {
    await render({ writeBack: ['linear'] });
    await act(async () => { button('Comment on ENG-5 Docs')!.click(); });
    const box = host.querySelector('.next-up__comment textarea') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'On it');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { [...host.querySelectorAll('.next-up__comment button')].find((b) => b.textContent === 'Comment')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(nekko.updateTicket).toHaveBeenCalledWith('linear', 'u2', 'comment', 'On it');
    expect(host.querySelector('.next-up__comment')).toBeNull();

    await act(async () => { button('Mark ENG-4 Fix sync done in Linear')!.click(); });
    expect(nekko.updateTicket).toHaveBeenCalledWith('linear', 'u1', 'done', undefined);
    expect(titles()).toEqual(['ENG-5 Docs']);
  });
});

describe('to-do and notes apps', () => {
  it('shows Todoist under your to-dos, not among assigned tickets', async () => {
    await render({});
    expect(titles()).not.toContain('Buy stamps');
    expect(nekko.assignedTasks).not.toHaveBeenCalledWith('todoist');
    await render({ tab: 'todos' });
    const todoist = host.querySelector('[data-next-up-app="todoist"]');
    expect(todoist?.textContent).toContain('Buy stamps');
    expect(host.textContent).toContain('Add a to-do app');
  });

  it('shows Google Docs, connected through an account, under your notes', async () => {
    await render({ tab: 'notes' });
    expect(nekko.assignedTasks).toHaveBeenCalledWith('gdocs');
    expect(host.querySelector('[data-next-up-app="gdocs"]')?.textContent).toContain('Launch plan');
  });

  it('leaves an app out when it is switched off in the menu', async () => {
    await render({ tab: 'notes', hiddenSources: ['gdocs'] });
    expect(host.querySelector('[data-next-up-app="gdocs"]')).toBeNull();
    expect(host.textContent).toContain('Add a notes app, such as Google Docs.');
  });
});
