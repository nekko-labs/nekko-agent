import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat, createChatIn, foldersLike, newChatFolders, terminalFolder, type FolderState } from './newChatFolders.js';

const state = (over: { saved?: string[]; starred?: string[]; last?: string | null; loaded?: boolean } = {}): FolderState => ({
  settingsLoaded: over.loaded ?? true,
  settings: { workspaces: (over.saved ?? ['a', 'b', 'repo']).map((id) => ({ id })), defaultWorkspaceIds: over.starred } as never,
  activeProjectId: over.last ?? null,
});

describe('the folders a new chat starts with (#5848)', () => {
  it('connects every starred folder and repository, the first as main', () => {
    expect(newChatFolders(state({ starred: ['b', 'repo', 'gone', 'b'], last: 'a' }))).toEqual(['b', 'repo']);
  });
  it('uses only the folder asked for, unless this computer does not have it', () => {
    expect(newChatFolders(state({ starred: ['b', 'repo'] }), 'a')).toEqual(['a']);
    expect(newChatFolders(state({ starred: ['b', 'repo'] }), 'gone')).toEqual(['b', 'repo']);
  });
  it('uses the last folder with none starred, and no folder when this computer does not have it', () => {
    expect(newChatFolders(state({ last: 'a' }))).toEqual(['a']);
    expect(newChatFolders(state({ last: 'from-another-computer' }))).toEqual([]);
    expect(newChatFolders(state({ last: 'gone' }), 'also-gone')).toEqual([]);
    expect(newChatFolders(state())).toEqual([]);
  });
  it('copies a chat’s own folders, or starts as a new chat when none are here', () => {
    const s = state({ starred: ['b'] });
    expect(foldersLike(s, { workspaceId: 'a', supportingWorkspaceIds: ['gone', 'repo'] })).toEqual(['a', 'repo']);
    expect(foldersLike(s, { workspaceId: 'gone' })).toEqual(['b']);
    expect(foldersLike(s, {})).toEqual([]);
  });
  it('opens a terminal in a folder that exists, or none', () => {
    expect(terminalFolder(state({ last: 'a' }), 'b')).toBe('b');
    expect(terminalFolder(state({ last: 'a' }), 'gone')).toBe('a');
    expect(terminalFolder(state({ last: 'gone' }))).toBeUndefined();
  });
});

describe('creating the chat', () => {
  const createSession = vi.fn();
  const setSessionSupportingWorkspaces = vi.fn();
  beforeEach(() => {
    createSession.mockReset().mockImplementation(async (id?: string) => ({ id: 'new', workspaceId: id }));
    setSessionSupportingWorkspaces.mockReset().mockImplementation(async (id: string, ids: string[]) => ({ id, supportingWorkspaceIds: ids }));
    (globalThis as { window?: unknown }).window = { nekko: { createSession, setSessionSupportingWorkspaces } };
  });

  it('connects the rest as supporting folders', async () => {
    const made = await createChat(state({ starred: ['a', 'repo'] }));
    expect(createSession).toHaveBeenCalledExactlyOnceWith('a');
    expect(made.supportingWorkspaceIds).toEqual(['repo']);
  });
  it('makes the chat without a folder the daemon no longer has', async () => {
    createSession.mockImplementation(async (id?: string) => { if (id === 'a') throw new Error('Workspace not found'); return { id: 'new', workspaceId: id }; });
    const refreshSettings = vi.fn().mockResolvedValue(undefined);
    expect((await createChat({ ...state({ last: 'a' }), refreshSettings })).workspaceId).toBeUndefined();
    expect(refreshSettings).toHaveBeenCalledOnce();
    expect((await createChatIn(state(), ['a', 'b'])).workspaceId).toBe('b');
  });
  it('still reports any other failure', async () => {
    createSession.mockRejectedValue(new Error('offline'));
    await expect(createChat(state({ last: 'a' }))).rejects.toThrow('offline');
  });
  it('opens the chat even if the other folders could not be connected', async () => {
    setSessionSupportingWorkspaces.mockRejectedValue(new Error('no'));
    expect((await createChat(state({ starred: ['a', 'b'] }))).id).toBe('new');
  });
});
