import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';

const seed = vi.hoisted(() => vi.fn(async () => {}));
let store: { settings: AppSettings; applyTheme: () => void };
vi.mock('../../store.js', () => ({
  useStore: Object.assign((f: (s: unknown) => unknown) => f(store), {
    getState: () => store,
    setState: (s: Partial<typeof store>) => { store = { ...store, ...s }; },
  }),
}));
vi.mock('./seedDetail.js', () => ({ seedDetailFromUses: seed }));
vi.mock('./MakeItYoursStep.js', () => ({ OFFLINE_MODE_ID: 'local' }));

const { answersOf, cleanSetupAnswers, restoreSetupAnswers, saveSetupAnswers } = await import('./setupAnswers.js');

const cloudApi = vi.fn();
let signedIn = true;
const fresh = { theme: 'dark', onboarding: { version: 1, step: 'updates', steps: { welcome: 'done' } } } as unknown as AppSettings;
const SAVED = { name: 'Sam', uses: ['design', 'code'], firstTimeAI: false, theme: 'dark', themePreset: 'nebula', accent: '#112233', accent2: '#445566', internet: true, reports: true };

beforeEach(() => {
  signedIn = true;
  seed.mockClear();
  cloudApi.mockReset();
  store = { settings: fresh, applyTheme: vi.fn() };
  vi.stubGlobal('window', {
    nekko: {
      cloudApi,
      cloudStatus: async () => ({ signedIn }),
      updateSettings: async (patch: Partial<AppSettings>) => ({ ...store.settings, ...patch }),
    },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('signing in during setup', () => {
  it('brings the answers back and marks setup restored, keeping where it is', async () => {
    cloudApi.mockResolvedValue({ setup: SAVED });
    await restoreSetupAnswers();
    expect(store.settings).toMatchObject({ userName: 'Sam', uses: ['design', 'code'], workProfile: 'designer', firstTimeAI: false, themePreset: 'nebula', accent: '#112233' });
    expect(store.settings.onboarding).toMatchObject({ restored: true, step: 'updates', steps: { welcome: 'done' } });
    expect(store.settings).not.toHaveProperty('defaultSavedModeId');
    expect(store.applyTheme).toHaveBeenCalled();
    expect(seed).toHaveBeenCalledWith(['design', 'code']);
  });

  it('never turns reports on, and keeps off off', async () => {
    cloudApi.mockResolvedValue({ setup: SAVED });
    await restoreSetupAnswers();
    expect(store.settings.telemetry).toBeUndefined();

    store.settings = { ...fresh, telemetry: { enabled: false } } as AppSettings;
    await restoreSetupAnswers();
    expect(store.settings.telemetry).toEqual({ enabled: false });

    store.settings = fresh;
    cloudApi.mockResolvedValue({ setup: { ...SAVED, reports: false, internet: false } });
    await restoreSetupAnswers();
    expect(store.settings).toMatchObject({ telemetry: { enabled: false }, defaultSavedModeId: 'local' });
  });

  it('changes nothing with no answers, an older Nekko Cloud or an error', async () => {
    for (const answer of [{ setup: null }, { displayName: null }, null, { setup: { name: 'Sam' } }]) {
      cloudApi.mockResolvedValueOnce(answer);
      await restoreSetupAnswers();
    }
    cloudApi.mockRejectedValueOnce(new Error('offline'));
    await restoreSetupAnswers();
    expect(store.settings).toBe(fresh);
  });

  it('gives up on a slow answer, and ignores it when it comes', async () => {
    vi.useFakeTimers();
    let late: (v: unknown) => void = () => {};
    cloudApi.mockReturnValue(new Promise((done) => { late = done; }));
    const restored = restoreSetupAnswers();
    await vi.advanceTimersByTimeAsync(4000);
    await restored;
    late({ setup: SAVED });
    await vi.runAllTimersAsync();
    expect(store.settings).toBe(fresh);
  });

  it('keeps the answers someone already gave on this computer', async () => {
    store.settings = { ...fresh, userName: 'Ada' };
    await restoreSetupAnswers();
    expect(cloudApi).not.toHaveBeenCalled();
  });
});

describe('what an account holds', () => {
  it('drops anything that is not one of the answers', () => {
    expect(cleanSetupAnswers({ internet: true, name: ' '.repeat(3), uses: ['code', 'code', 'hack', 4], workProfile: 'root', firstTimeAI: 'yes', theme: 'sepia', themePreset: 'nebula', providers: [{}], reports: 1 }))
      .toEqual({ internet: true, uses: ['code'] });
    expect(cleanSetupAnswers({ internet: true, theme: 'dark', themePreset: 'plugin:theme' })).toEqual({ internet: true });
  });

  it('sends only the answers, never the email, the note or the models', () => {
    const s = { ...fresh, userName: 'Sam', userEmail: 'sam@example.com', aboutUser: 'private', providers: [{ id: 'x' }], telemetry: { enabled: true, installId: 'id' }, defaultSavedModeId: 'local' } as unknown as AppSettings;
    expect(Object.keys(answersOf(s)!).sort()).toEqual(['accent', 'accent2', 'internet', 'name', 'reports', 'theme', 'themePreset']);
    expect(answersOf(s)).toMatchObject({ name: 'Sam', internet: false, reports: true, theme: 'dark', themePreset: 'dark' });
  });

  it('saves only when signed in, forgets a cleared name, and never throws', async () => {
    signedIn = false;
    await saveSetupAnswers(fresh);
    expect(cloudApi).not.toHaveBeenCalled();
    signedIn = true;
    await saveSetupAnswers(fresh, { name: null });
    expect(cloudApi).toHaveBeenCalledWith('PUT', '/v1/account/profile', { setup: expect.objectContaining({ name: null, internet: true }) });
    cloudApi.mockRejectedValueOnce(new Error('offline'));
    await expect(saveSetupAnswers(fresh)).resolves.toBeUndefined();
  });
});
