import { afterEach, describe, expect, it, vi } from 'vitest';
import { IpcChannels, type NekkoApi } from '@nekko-agent/shared';
import { ensureNekko } from './web-client.js';

const { exposeInMainWorld, engineCall } = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  engineCall: vi.fn(),
}));
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld } }));
vi.mock('../preload/engine-socket.js', () => ({ createEngineSocket: () => ({ call: engineCall }) }));

afterEach(() => vi.unstubAllGlobals());

const modelId = 'image/fixture-qwen-image-2.1';
const options = { acceptOfficialDecoderLicense: true };
const expectedArgs = [[modelId], [modelId], [modelId, options]];

async function requestCompanions(api: NekkoApi) {
  await api.engineDownloadImageCompanions(modelId);
  await api.engineDownloadImageCompanions(modelId, undefined);
  await api.engineDownloadImageCompanions(modelId, options);
}

describe('photo companion download bridge', () => {
  it('forwards consent to the desktop engine without adding an undefined argument', async () => {
    await import('../preload/index.js');
    const [, api] = exposeInMainWorld.mock.calls.find(([name]) => name === 'nekko')!;
    await requestCompanions(api);
    expect(engineCall.mock.calls).toEqual(expectedArgs.map(args => [IpcChannels.engineDownloadImageCompanions, args]));
  });

  it('preserves the default and consent arguments in the web request JSON', async () => {
    const win = {} as { nekko: NekkoApi };
    const storage = { getItem: () => null };
    vi.stubGlobal('window', win);
    vi.stubGlobal('location', new URL('https://fixture.invalid/'));
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('WebSocket', class {});
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    ensureNekko();
    await requestCompanions(win.nekko);
    expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string)])).toEqual(
      expectedArgs.map(args => [`/api/${IpcChannels.engineDownloadImageCompanions}`, { args }]),
    );
  });
});
