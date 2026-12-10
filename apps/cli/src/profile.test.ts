import { afterEach, describe, expect, it, vi } from 'vitest';
import { callerHeaders, eventsUrl, getClient, remoteStatusIfShown } from './lib.js';
import { parseFlags } from './run.js';

/**
 * The CLI is a caller bound to one profile (spec/platform/profiles.md,
 * "Enforcement" 7): every call says it is the CLI, and names the profile
 * `--profile` (or NEKKO_PROFILE) gave it; with none, the daemon binds it to
 * the active profile, or the API server to the token's.
 */
describe('--profile', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it('says it is the CLI, and names the profile only when one was given', () => {
    expect(callerHeaders()).toEqual({ 'X-Nekko-Caller': 'cli' });
    expect(callerHeaders('Work')).toEqual({ 'X-Nekko-Caller': 'cli', 'X-Nekko-Profile': 'Work' });
  });

  it('puts the caller on the events socket as query parameters', () => {
    expect(eventsUrl('http://127.0.0.1:1439', 't k')).toBe('ws://127.0.0.1:1439/api/events?caller=cli&token=t+k');
    expect(eventsUrl('https://box:1439', 'tok', 'My Work')).toBe(
      'wss://box:1439/api/events?caller=cli&token=tok&profile=My+Work',
    );
  });

  it('parses as a flag with a value', () => {
    expect(parseFlags(['sessions', '--profile', 'Work', '--json']).flags).toEqual({ profile: 'Work', json: true });
  });

  it('sends the profile on every call, from the flag or else NEKKO_PROFILE', async () => {
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
        seen.push(init.headers);
        return new Response('[]', { status: 200 });
      }),
    );
    await getClient({ url: 'http://127.0.0.1:9', token: 'tok', profile: 'Work' }).listSessionSummaries();
    process.env.NEKKO_PROFILE = 'p_home';
    await getClient({ url: 'http://127.0.0.1:9', token: 'tok' }).listSessionSummaries();
    delete process.env.NEKKO_PROFILE;
    await getClient({ url: 'http://127.0.0.1:9', token: 'tok' }).listSessionSummaries();
    expect(seen.map((h) => [h['X-Nekko-Caller'], h['X-Nekko-Profile'], h.Authorization])).toEqual([
      ['cli', 'Work', 'Bearer tok'],
      ['cli', 'p_home', 'Bearer tok'],
      ['cli', undefined, 'Bearer tok'],
    ]);
  });

  it('binds `computer` to no profile: pairing a device is the person at this computer', async () => {
    expect(callerHeaders(null)).toEqual({});
    expect(eventsUrl('http://127.0.0.1:1439', 'tok', null)).toBe('ws://127.0.0.1:1439/api/events?token=tok');
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
        seen.push(init.headers);
        return new Response('null', { status: 200 });
      }),
    );
    process.env.NEKKO_PROFILE = 'Work';
    await getClient({ url: 'http://127.0.0.1:9', token: 'tok', profile: 'Work', person: true }).remotePairing();
    expect(seen[0]['X-Nekko-Caller']).toBeUndefined();
    expect(seen[0]['X-Nekko-Profile']).toBeUndefined();
  });

  it('reads remote access as not shown when the daemon keeps it to the app, and fails on anything else', async () => {
    const refused = { remoteStatus: () => Promise.reject(new Error('remote:status is only available in the app.')) };
    await expect(remoteStatusIfShown(refused)).resolves.toBeNull();
    const shown = { remoteStatus: () => Promise.resolve({ enabled: true } as never) };
    await expect(remoteStatusIfShown(shown)).resolves.toEqual({ enabled: true });
    const down = { remoteStatus: () => Promise.reject(new Error('fetch failed')) };
    await expect(remoteStatusIfShown(down)).rejects.toThrow('fetch failed');
  });
});
