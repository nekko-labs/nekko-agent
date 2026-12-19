import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

describe('first settings load while the service is still starting', () => {
  it('keeps retrying and opens setup once the service answers', async () => {
    vi.useFakeTimers();
    const settings = { onboarding: undefined, workspaces: [], theme: 'dark' };
    const getSettings = vi.fn()
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
      .mockResolvedValue(settings);
    (globalThis as unknown as { window: unknown }).window = Object.assign((globalThis as { window?: object }).window ?? {}, {
      nekko: new Proxy({ getSettings }, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : vi.fn(async () => null)) }),
    });
    const { useStore } = await import('./store.js');
    useStore.setState({ providers: [], applyTheme: () => {}, loadCustomFonts: async () => {}, loadPluginThemes: async () => {}, loadPluginSurfaces: async () => {} } as never);

    await useStore.getState().refreshSettings();
    expect(useStore.getState().settings).toBeNull();
    expect(useStore.getState().onboardingOpen).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(getSettings).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(getSettings).toHaveBeenCalledTimes(3);
    expect(useStore.getState().settings).toEqual(settings);
    expect(useStore.getState().onboardingOpen).toBe(true);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getSettings).toHaveBeenCalledTimes(3);
  });
});
