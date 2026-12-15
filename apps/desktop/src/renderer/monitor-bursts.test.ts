import { afterEach, expect, it, vi } from 'vitest';
import { IpcChannels, type NekkoApi } from '@nekko-agent/shared';
import { ensureNekko } from './web-client.js';

const { exposeInMainWorld, engineCall } = vi.hoisted(() => ({ exposeInMainWorld: vi.fn(), engineCall: vi.fn() }));
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld } }));
vi.mock('../preload/engine-socket.js', () => ({ createEngineSocket: () => ({ call: engineCall }) }));
afterEach(() => vi.unstubAllGlobals());

// Actual adapters, no local daemon: measure calls, not model performance or network latency.
it('counts monitor bursts and checks command delivery through both transports', async () => {
  const calls: string[] = [];
  engineCall.mockImplementation(async (channel: string) => { calls.push(channel); return {}; });
  await import('../preload/index.js');
  const desktop: NekkoApi = exposeInMainWorld.mock.calls.find(([name]) => name === 'nekko')![1];
  const win = {} as { nekko: NekkoApi };
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', new URL('https://fixture.invalid/'));
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  vi.stubGlobal('WebSocket', class {});
  vi.stubGlobal('fetch', async (url: string) => { calls.push(url.slice('/api/'.length)); return new Response('{}'); });
  ensureNekko();
  for (const [name, api] of Object.entries({ desktop, web: win.nekko })) {
    const poll = () => [api.engineStatus(), api.engineModels(), api.engineDownloads(), api.getGpuStats(), api.getSystemStats()];
    for (const width of [1, 8, 32]) {
      calls.length = 0;
      for (let i = 0; i < 40; i++) {
        await Promise.all(Array.from({ length: width }, poll).flat());
        await Promise.all([api.engineCancelDownload('a'), api.engineCancelDownload('b')]);
      }
      const commands = calls.filter(c => c === IpcChannels.engineCancelDownload).length;
      const reads = calls.length - commands;
      console.log({ name, width, reads, commands });
      expect(commands).toBe(80);
      expect(reads).toBe(200);
    }
  }
});
