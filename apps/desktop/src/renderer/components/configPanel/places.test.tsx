// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { AppSettings, CloudStatus, Session } from '@nekko-agent/shared';
import { useFleet } from '../../fleet.js';
import { useStore } from '../../store.js';
import { PlaceTiles, usePlaces } from './places.js';

it('keeps Fleet selected while the plan check on reopening is pending or fails', async () => {
  const session = { id: 'blank', messages: [] } as unknown as Session;
  let rejectRefresh!: (error: Error) => void;
  const refresh = new Promise<CloudStatus>((_, reject) => { rejectRefresh = reject; });
  const cloudStatus = vi.fn<() => Promise<CloudStatus>>()
    .mockResolvedValueOnce({ signedIn: true, account: { plan: 'pro' } } as CloudStatus)
    .mockReturnValueOnce(refresh);
  vi.stubGlobal('nekko', { cloudStatus });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initialStore = useStore.getState();
  const initialFleet = useFleet.getState();
  useStore.setState({ settings: { experimental: { fleet: true } } as AppSettings, computers: [] });
  useFleet.setState({ profile: 'default', chosen: {}, hosts: { here: { model: 'test-model', tier: 'Quick', dedicated: false } } });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const tile = (id: string) => container.querySelector<HTMLButtonElement>(`[data-run-on-choice="${id}"]`);
  function Panel() {
    const places = usePlaces(session, { prefs: { pins: null, kept: [] }, setPrefs: vi.fn(), onSandboxSetup: vi.fn(), setExecution: vi.fn() });
    return <PlaceTiles places={places} disabled={false} />;
  }
  try {
    await act(async () => root.render(<Panel />));
    expect(tile('here')?.getAttribute('aria-checked')).toBe('true');
    await act(async () => tile('fleet')!.click());
    expect(tile('fleet')?.getAttribute('aria-checked')).toBe('true');
    await act(async () => root.render(null));

    await act(async () => root.render(<Panel />));
    expect(cloudStatus).toHaveBeenCalledTimes(2);
    expect(tile('fleet')?.getAttribute('aria-checked')).toBe('true');
    await act(async () => rejectRefresh(new Error('Plan lookup failed')));
    expect(tile('fleet')?.getAttribute('aria-checked')).toBe('true');
    expect(tile('here')?.getAttribute('aria-checked')).toBe('false');

    await act(async () => tile('here')!.click());
    expect(tile('here')?.getAttribute('aria-checked')).toBe('true');
    expect(tile('fleet')).toBeNull();
    expect(useFleet.getState().chosen[session.id]).toBeUndefined();
  } finally {
    act(() => root.unmount());
    container.remove();
    useStore.setState(initialStore, true);
    useFleet.setState(initialFleet, true);
    vi.unstubAllGlobals();
  }
});
