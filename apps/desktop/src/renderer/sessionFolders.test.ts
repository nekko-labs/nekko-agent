import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null } }); });
import type { WorkspaceFolder } from '@nekko-agent/shared';
import { useStore } from './store.js';
import { addFolderToChat, addRemoteFolderToChat, addRepoToChat, answerRepoFolderOffer, offerRepoFolder, RepoFolderNeeded, shouldAutoFile, withExcluded, withIncluded, withoutPrimary, withPrimary } from './sessionFolders.js';

const folder = (id: string, path = `/code/${id}`): WorkspaceFolder => ({ id, name: id, path, addedAt: 0 });

describe('folder selection rules', () => {
  it('demotes the old primary to supporting', () => {
    expect(withPrimary({ workspaceId: 'a', supportingWorkspaceIds: ['b', 'c'] }, 'c')).toEqual({ primary: 'c', supporting: ['a', 'b'] });
    expect(withPrimary(null, 'a')).toEqual({ primary: 'a', supporting: [] });
    expect(withPrimary({ workspaceId: 'a' }, 'a')).toEqual({ primary: 'a', supporting: [] });
  });

  it('clears the primary and keeps it as supporting', () => {
    expect(withoutPrimary({ workspaceId: 'a', supportingWorkspaceIds: ['b'] })).toEqual({ primary: undefined, supporting: ['a', 'b'] });
    expect(withoutPrimary({})).toEqual({ primary: undefined, supporting: [] });
  });

  it('includes as primary only when the chat has none', () => {
    expect(withIncluded({}, 'a')).toEqual({ primary: 'a', supporting: [] });
    expect(withIncluded({ workspaceId: 'a' }, 'b')).toEqual({ primary: 'a', supporting: ['b'] });
    expect(withIncluded({ workspaceId: 'a', supportingWorkspaceIds: ['b'] }, 'b')).toEqual({ primary: 'a', supporting: ['b'] });
  });

  it('promotes the first supporting folder when the primary is excluded', () => {
    expect(withExcluded({ workspaceId: 'a', supportingWorkspaceIds: ['b', 'c'] }, 'a')).toEqual({ primary: 'b', supporting: ['c'] });
    expect(withExcluded({ workspaceId: 'a', supportingWorkspaceIds: ['b', 'c'] }, 'c')).toEqual({ primary: 'a', supporting: ['b'] });
    expect(withExcluded({ workspaceId: 'a' }, 'a')).toEqual({ primary: undefined, supporting: [] });
  });
});

describe('auto-filing on send', () => {
  const prompt = { id: 'm', role: 'user' as const, content: 'hi', createdAt: 0 };

  it('files only an unfiled chat on its first prompt', () => {
    expect(shouldAutoFile({ messages: [] }, {})).toBe(true);
    expect(shouldAutoFile({ messages: [prompt] }, {})).toBe(false);
    expect(shouldAutoFile({ messages: [] }, { workspaceId: 'a' })).toBe(false);
    expect(shouldAutoFile(null, {})).toBe(false);
  });

  it('does not auto-file after an explicit No folder choice', () => {
    const storage = globalThis.localStorage;
    Object.assign(globalThis, { localStorage: { getItem: () => 'null' } });
    try { expect(shouldAutoFile({ messages: [] }, {})).toBe(false); }
    finally { Object.assign(globalThis, { localStorage: storage }); }
  });

  it('leaves a chat whose primary was cleared alone', () => {
    // withoutPrimary keeps the old primary as supporting.
    expect(shouldAutoFile({ messages: [] }, { supportingWorkspaceIds: ['a'] })).toBe(false);
  });
});

describe('adding a folder to a chat', () => {
  const prev = useStore.getState();
  afterEach(() => { useStore.setState({ settings: prev.settings, refreshSettings: prev.refreshSettings, refreshSessions: prev.refreshSessions }); });

  const setup = (picked: string | null, folders: WorkspaceFolder[]) => {
    const api = {
      pickFolder: vi.fn(async () => picked),
      addWorkspaceByPath: vi.fn(async () => folders),
      removeWorkspace: vi.fn(async () => folders),
      setSessionWorkspace: vi.fn(async () => null),
      setSessionSupportingWorkspaces: vi.fn(async () => ({ id: 's' })),
    };
    (globalThis as any).window.nekko = api;
    useStore.setState({ refreshSettings: vi.fn(async () => {}), refreshSessions: vi.fn(async () => {}) });
    return api;
  };

  it('adds a folder by path on another computer and makes it the chat\'s main folder there (#5897)', async () => {
    const api = { ...setup(null, []), computerRead: vi.fn(async () => [folder('w9', '/srv/app')]), computerCatalog: vi.fn(async () => ({ providers: [], workspaces: [folder('@gomi:w9', '/srv/app')] })) };
    (globalThis as any).window.nekko = api;
    useStore.setState({ activeProjectId: 'keep' } as any);
    await addRemoteFolderToChat('@gomi:s1', {}, 'gomi', '/srv/app');
    expect(api.computerRead).toHaveBeenCalledWith('gomi', 'workspace:addByPath', ['/srv/app']);
    expect(api.setSessionWorkspace).toHaveBeenCalledWith('@gomi:s1', '@gomi:w9');
    expect(useStore.getState().computerCatalogs.gomi?.workspaces[0]?.path).toBe('/srv/app');
    // The active project is this computer's folder: a chat over there leaves it alone.
    expect(useStore.getState().activeProjectId).toBe('keep');
  });

  it('clones a repository on the chat\'s other computer, with ids that computer knows', async () => {
    const result: any = { workspaces: [], folderId: 'w9', path: '/srv/app' };
    const api = { ...setup(null, []), cloneRepo: vi.fn(), computerRead: vi.fn(async (): Promise<any> => result), computerCatalog: vi.fn(async () => ({ providers: [], workspaces: [] })) };
    (globalThis as any).window.nekko = api;
    const repo = { provider: 'github' as const, fullName: 'me/app', cloneUrl: 'https://github.com/me/app.git', webUrl: '' };
    await addRepoToChat('@gomi:s1', {}, repo);
    expect(api.computerRead).toHaveBeenCalledWith('gomi', 'repos:clone', [repo, { sessionId: 's1' }]);
    expect(api.setSessionWorkspace).toHaveBeenCalledWith('@gomi:s1', '@gomi:w9');
    expect(api.cloneRepo).not.toHaveBeenCalled();
    // Its repositories folder is chosen there: this computer's folder question would save the wrong one.
    api.computerRead.mockResolvedValueOnce({ needsFolder: true, suggested: '/srv/nekko-repos' });
    await expect(addRepoToChat('@gomi:s1', {}, repo)).rejects.toThrow('Choose its Repositories folder there first');
  });

  it('says what to do about a relative path or a computer that is too old', async () => {
    const api = { ...setup(null, []), computerRead: vi.fn(async () => { throw new Error('Not allowed from a paired phone (channel-denied): workspace:addByPath'); }) };
    (globalThis as any).window.nekko = api;
    await expect(addRemoteFolderToChat('@gomi:s1', {}, 'gomi', '~/code/app')).rejects.toThrow('Type the full path');
    expect(api.computerRead).not.toHaveBeenCalled();
    await expect(addRemoteFolderToChat('@gomi:s1', {}, 'gomi', '/srv/app')).rejects.toThrow('Update Nekko Agent on that computer');
  });

  it('does nothing when the picker is cancelled', async () => {
    const api = setup(null, [folder('a')]);
    expect(await addFolderToChat('s', { workspaceId: 'a' }, 'primary')).toBeNull();
    expect(api.addWorkspaceByPath).not.toHaveBeenCalled();
    expect(api.setSessionWorkspace).not.toHaveBeenCalled();
  });

  it('makes the new folder primary and keeps the old one', async () => {
    const api = setup('/code/b', [folder('a'), folder('b')]);
    await addFolderToChat('s', { workspaceId: 'a' }, 'primary');
    expect(api.addWorkspaceByPath).toHaveBeenCalledWith('/code/b');
    expect(api.setSessionWorkspace).toHaveBeenCalledWith('s', 'b');
    expect(api.setSessionSupportingWorkspaces).toHaveBeenCalledWith('s', ['a']);
    expect(useStore.getState().activeProjectId).toBe('b');
  });

  it('reuses an already registered folder', async () => {
    const api = setup('/code/b/', [folder('a'), folder('b')]);
    await addFolderToChat('s', { workspaceId: 'a' }, 'include');
    expect(api.removeWorkspace).not.toHaveBeenCalled();
    expect(api.setSessionWorkspace).toHaveBeenCalledWith('s', 'a');
    expect(api.setSessionSupportingWorkspaces).toHaveBeenCalledWith('s', ['b']);
  });

  describe('offering the folder that holds the repositories as the repositories folder', () => {
    afterEach(() => { useStore.setState({ repoFolderOffer: null }); });
    const settle = () => new Promise((r) => setTimeout(r, 0));

    it('offers it in the chat the folder was added to', async () => {
      const api = { ...setup('/code/b', [folder('a'), folder('b')]), suggestRepoFolder: vi.fn(async () => ({ suggested: '/code' })) };
      (globalThis as any).window.nekko = api;
      useStore.setState({ settings: { ...(prev.settings as any), repoCloneDir: undefined, repoCloneDirOffered: undefined } });
      await addFolderToChat('s', { workspaceId: 'a' }, 'include');
      await settle();
      expect(api.suggestRepoFolder).toHaveBeenCalledWith('/code/b');
      expect(useStore.getState().repoFolderOffer).toEqual({ sessionId: 's', suggested: '/code' });
    });

    it('never asks once a folder is chosen or the offer was answered', async () => {
      for (const s of [{ repoCloneDir: '/clones' }, { repoCloneDirOffered: true }]) {
        const suggestRepoFolder = vi.fn(async () => ({ suggested: '/code' }));
        (globalThis as any).window.nekko = { suggestRepoFolder };
        useStore.setState({ settings: { ...(prev.settings as any), ...s } });
        await offerRepoFolder('s', '/code/b');
        expect(suggestRepoFolder).not.toHaveBeenCalled();
        expect(useStore.getState().repoFolderOffer).toBeNull();
      }
    });

    it('either answer ends the offer for good', async () => {
      const updateSettings = vi.fn(async () => ({}));
      (globalThis as any).window.nekko = { updateSettings };
      useStore.setState({ repoFolderOffer: { sessionId: 's', suggested: '/code' }, refreshSettings: vi.fn(async () => {}) });
      await answerRepoFolderOffer('/code');
      expect(updateSettings).toHaveBeenLastCalledWith({ repoCloneDir: '/code', repoCloneDirOffered: true });
      await answerRepoFolderOffer(null);
      expect(updateSettings).toHaveBeenLastCalledWith({ repoCloneDirOffered: true });
      expect(useStore.getState().repoFolderOffer).toBeNull();
    });
  });

  it('asks for the repositories folder instead of adding anything when the daemon needs one (#2561)', async () => {
    const cloneRepo = vi.fn(async () => ({ needsFolder: true as const, suggested: '/home/me/nekko-repos' }));
    const setSessionFolders = vi.fn();
    (globalThis as any).window.nekko = { cloneRepo, setSessionFolders };
    const err = await addRepoToChat('s1', { workspaceId: null, supportingWorkspaceIds: [] } as any,
      { provider: 'github', fullName: 'me/app', cloneUrl: 'https://github.com/me/app.git', webUrl: '' }).catch((e) => e);
    expect(err).toBeInstanceOf(RepoFolderNeeded);
    expect(err.suggested).toBe('/home/me/nekko-repos');
    expect(setSessionFolders).not.toHaveBeenCalled();
  });

  it('adds a repository to a sandbox chat\'s sandbox, not this computer (#2561)', async () => {
    const session = { id: 's1', sandboxRepos: [{ provider: 'github', fullName: 'me/app', cloneUrl: '', webUrl: '' }] };
    const cloneRepo = vi.fn(async () => ({ sandbox: true as const, session }));
    (globalThis as any).window.nekko = { cloneRepo };
    const out = await addRepoToChat('s1', { workspaceId: null, supportingWorkspaceIds: [] } as any,
      { provider: 'github', fullName: 'me/app', cloneUrl: 'https://github.com/me/app.git', webUrl: '' });
    expect(cloneRepo).toHaveBeenCalledWith(expect.objectContaining({ fullName: 'me/app' }), { sessionId: 's1' });
    expect(out.session).toBe(session);
    expect(out.path).toContain('sandbox');
  });
});
