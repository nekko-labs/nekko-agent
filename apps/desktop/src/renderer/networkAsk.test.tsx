import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkAskStatus } from '@nekko-agent/shared';

vi.mock('./store.js', () => ({ useStore: Object.assign(() => undefined, { getState: () => ({}) }) }));

import { networkAskRows } from './components/NetworkAskDialog.js';
import { answerNetworkAsk, networkAskDue, setNetworkAsk, startLocalRelay, useNetworkAsk } from './networkAsk.js';

const relay = (running: boolean) => ({ available: true, enabled: true, port: 4400, running });
let host: { waiting: NetworkAskStatus['waiting']; later: NetworkAskStatus['later'] };

beforeEach(() => {
  host = { waiting: [], later: [] };
  useNetworkAsk.setState({ mac: false, waiting: [], later: [], review: false });
  vi.stubGlobal('window', {
    nekko: {
      localRelayStart: vi.fn(async () => relay(!host.waiting.includes('local-relay'))),
      networkAskStatus: vi.fn(async () => host),
      networkAskAnswer: vi.fn(async (ok: boolean) => (host = ok ? { waiting: [], later: [] } : { ...host, later: host.waiting })),
    },
  });
});

describe('before Windows asks about network access', () => {
  it('is due only when something waits that was not put off', () => {
    expect(networkAskDue(useNetworkAsk.getState())).toBe(false);
    setNetworkAsk({ waiting: ['local-relay'], later: [] });
    expect(networkAskDue(useNetworkAsk.getState())).toBe(true);
    setNetworkAsk({ waiting: ['local-relay'], later: ['local-relay'] });
    expect(networkAskDue(useNetworkAsk.getState())).toBe(false);
    setNetworkAsk({ waiting: ['local-relay', 'network-visibility'], later: ['local-relay'] });
    expect(networkAskDue(useNetworkAsk.getState())).toBe(true);
  });

  it('names one row for each question Windows asks, with only what is on', () => {
    expect(networkAskRows(['network-visibility', 'model-server-lan'])).toEqual([{ name: 'Nekko Agent Service', uses: [expect.any(String), expect.any(String)] }]);
    expect(networkAskRows(['local-relay', 'network-visibility']).map((r) => r.name)).toEqual(['Nekko Agent', 'Nekko Agent Service']);
  });

  it('on a Mac names the app once, since macOS asks once for all of it', () => {
    expect(networkAskRows(['network-visibility', 'runner-router'], true)).toEqual([{ name: 'Nekko Agent', uses: [expect.any(String), expect.stringContaining('router')] }]);
    setNetworkAsk({ system: 'macos', waiting: ['runner-router'], later: [] });
    expect(useNetworkAsk.getState().mac).toBe(true);
  });

  it('starts the relay once the person goes on, even after an earlier Not now', async () => {
    host = { waiting: ['local-relay'], later: ['local-relay'] };
    const started = startLocalRelay();
    await vi.waitFor(() => expect(networkAskDue(useNetworkAsk.getState())).toBe(true));
    await answerNetworkAsk(true);
    expect((await started).running).toBe(true);
  });

  it('says why the relay did not start after Not now', async () => {
    host = { waiting: ['local-relay'], later: [] };
    const started = startLocalRelay();
    await vi.waitFor(() => expect(networkAskDue(useNetworkAsk.getState())).toBe(true));
    await answerNetworkAsk(false);
    expect(await started).toMatchObject({ running: false, error: expect.stringContaining('Windows has to ask') });
  });

  it('starts at once when nothing waits', async () => {
    expect((await startLocalRelay()).running).toBe(true);
    expect(window.nekko.networkAskStatus).not.toHaveBeenCalled();
  });
});
