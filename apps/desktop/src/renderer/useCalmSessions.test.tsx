// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { SessionSummary } from '@nekko-agent/shared';
import { useStore } from './store.js';
import { sameChats, useCalmSessions } from './useCalmSessions.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const chat = (id: string, title = id) => ({ id, title, createdAt: 1, updatedAt: 1 }) as SessionSummary;
afterEach(() => useStore.setState({ sessions: [] }));

it('tells a changed or reordered list from one with a chat added or removed', () => {
  expect(sameChats([chat('a'), chat('b')], [chat('b', 'new'), chat('a')])).toBe(true);
  expect(sameChats([chat('a')], [chat('a'), chat('b')])).toBe(false);
  expect(sameChats([chat('a')], [chat('b')])).toBe(false);
});

it('ends on the newest list, typing or not', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const Titles = () => <p>{useCalmSessions().map((s) => s.title).join(',')}</p>;
  useStore.setState({ sessions: [chat('a')] });
  const root = createRoot(host);
  await act(async () => root.render(<Titles />));
  const box = document.body.appendChild(document.createElement('textarea'));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
  await act(async () => { useStore.setState({ sessions: [chat('a', 'renamed')] }); useStore.setState({ sessions: [chat('a', 'renamed'), chat('b')] }); });
  expect(host.textContent).toBe('renamed,b');
  await act(async () => { useStore.setState({ sessions: [chat('a', 'again'), chat('b')] }); });
  expect(host.textContent).toBe('again,b');
  act(() => root.unmount());
});
