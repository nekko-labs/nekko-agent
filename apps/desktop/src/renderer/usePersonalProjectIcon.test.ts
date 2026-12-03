import { describe, expect, it, vi } from 'vitest';
import type { CloudStatus, PersonalProjectIcons } from '@nekko-agent/shared';
import { createPersonalProjectIconStore } from './usePersonalProjectIcon.js';

const project = 'repo:github:owner/project';
const dataUrl = 'data:image/png;base64,icon';
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
const status = (accountId: string | null, version = 0) => ({ projectIcons: accountId ? { accountId, version } : null }) as CloudStatus;

function fixture() {
  const emit = new Set<(s: CloudStatus) => void>();
  const get = vi.fn<() => Promise<PersonalProjectIcons | null>>();
  const save = vi.fn(async (accountId: string, _project: string, icon: string | null): Promise<PersonalProjectIcons> => ({
    accountId, version: 2, icons: icon ? { [project]: icon } : {},
  }));
  const store = createPersonalProjectIconStore(() => ({
    cloudStatus: async () => status('a'),
    onCloudStatus: (cb) => { emit.add(cb); return () => { emit.delete(cb); }; },
    getPersonalProjectIcons: get, setPersonalProjectIcon: save,
    getWorkspaceProjectKey: async () => project,
  }));
  return { store, get, save, event: (s: CloudStatus) => emit.forEach((cb) => cb(s)) };
}

describe('personal project icons in a renderer window', () => {
  it('shares an initial read, refreshes on sync, and saves a reset as null', async () => {
    const { store, get, save, event } = fixture();
    get.mockResolvedValueOnce({ accountId: 'a', version: 0, icons: {} });
    const stop1 = store.subscribe(() => {}), stop2 = store.subscribe(() => {});
    await tick();
    expect(get).toHaveBeenCalledTimes(1);
    get.mockResolvedValueOnce({ accountId: 'a', version: 1, icons: { [project]: dataUrl } });
    event(status('a', 1));
    await tick();
    expect(store.read().icons?.[project]).toBe(dataUrl);
    await store.save('a', project, null);
    expect(save).toHaveBeenCalledWith('a', project, null);
    expect(store.read().icons).toEqual({});
    stop1(); stop2();
  });

  it('drops old icons on switch and ignores an old account response and stale editor', async () => {
    const { store, get, save, event } = fixture();
    get.mockResolvedValueOnce({ accountId: 'a', version: 0, icons: { [project]: dataUrl } });
    const stop = store.subscribe(() => {});
    await tick();
    expect(store.read().icons?.[project]).toBe(dataUrl);
    let finish!: (value: PersonalProjectIcons) => void;
    get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    event(status('a', 1));
    get.mockResolvedValueOnce({ accountId: 'b', version: 0, icons: {} });
    event(status('b'));
    expect(store.read().icons).toBeNull();
    finish({ accountId: 'a', version: 1, icons: { [project]: dataUrl } });
    await tick();
    expect(store.read()).toEqual({ scope: expect.objectContaining({ accountId: 'b' }), icons: {} });
    await expect(store.save('a', project, null)).rejects.toThrow('account changed');
    expect(save).not.toHaveBeenCalled();
    event(status(null));
    expect(store.read()).toEqual({ scope: null, icons: null });
    stop();
  });
});
