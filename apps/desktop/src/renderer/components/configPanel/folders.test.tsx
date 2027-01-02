import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, WorkspaceFolder } from '@nekko-agent/shared';

vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null, setItem: () => {} } }); });
vi.mock('../../store.js', async (original) => {
  const actual = await original<typeof import('../../store.js')>();
  return { ...actual, useStore: Object.assign((selector: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()), actual.useStore) };
});
import { useStore } from '../../store.js';
import { ChatProfileContext } from '../../chatProfileSettings.js';
import { nextDefaultFolders } from '../../defaultFolders.js';
import { FolderPlacePanel, FoldersPanel, connectedFolders, findFolders, folderPlaces, foldersSummary, parentOf, recentFolders, useChatFolders } from './folders.js';

const folder = (id: string, path = `/Users/me/code/${id}`): WorkspaceFolder => ({ id, name: id, path, addedAt: 0 });
const nekko = folder('nekko-agent');
const hyper = folder('hypergate');
const repo = { ...folder('app', '/Users/me/nekko-repos/me/app'), repo: { provider: 'github' as const, fullName: 'me/app' } } as WorkspaceFolder;

const before = useStore.getState();
afterEach(() => { useStore.setState({ settings: before.settings, sessions: before.sessions }); });
let settings: Record<string, unknown>;
beforeEach(() => { settings = { workspaces: [nekko, hyper] }; });

function Panel({ session, disabled = false, dir }: { session: Session; disabled?: boolean; dir?: string }) {
  const f = useChatFolders(session, { onChange: () => {} });
  const { name, more } = foldersSummary(f);
  return <><output>{`${name} +${more}`}</output>{dir ? <FolderPlacePanel f={f} path={dir} disabled={disabled} /> : <FoldersPanel f={f} disabled={disabled} onDir={() => {}} onRepos={() => {}} onPath={() => {}} />}</>;
}
const show = (chat: Partial<Session> = {}, props: { disabled?: boolean; dir?: string } = {}) => {
  useStore.setState({ settings: settings as never, sessions: [] });
  return renderToStaticMarkup(<Panel session={{ id: 's', messages: [], ...chat } as unknown as Session} {...props} />);
};
/** One folder's row. */
const row = (html: string, id: string) => html.split(`data-folder="${id}"`)[1]?.split(/data-folder="|cfg-lab|cfg-foot/)[0] ?? '';

describe('the folders of a chat', () => {
  it('lists what is in the chat first, the main one on top, then the others', () => {
    settings.workspaces = [nekko, hyper, repo];
    const html = show({ workspaceId: 'app', supportingWorkspaceIds: ['hypergate', 'gone'] });
    const at = (t: string) => html.indexOf(t);
    expect(at('In this chat')).toBeLessThan(at('data-folder="app"'));
    expect(at('data-folder="app"')).toBeLessThan(at('data-folder="hypergate"'));
    expect(at('data-folder="hypergate"')).toBeLessThan(at('Other folders'));
    expect(at('Other folders')).toBeLessThan(at('data-folder="nekko-agent"'));
    expect(html).toContain('me/app +1');
    expect(html).not.toContain('gone');
  });

  it('tags the main folder only where there is another, which can be made main', () => {
    expect(show({ workspaceId: 'nekko-agent' })).not.toContain('>main<');
    const html = show({ workspaceId: 'nekko-agent', supportingWorkspaceIds: ['hypergate'] });
    expect(row(html, 'nekko-agent')).toContain('>main<');
    expect(row(html, 'nekko-agent')).not.toContain('Make nekko-agent the main folder');
    expect(row(html, 'hypergate')).toContain('Make hypergate the main folder');
  });

  it('revokes saved access only from a folder that is not in the chat', () => {
    const html = show({ workspaceId: 'nekko-agent' });
    expect(row(html, 'hypergate')).toContain('Revoke access to hypergate');
    expect(row(html, 'hypergate')).toContain('Revoke saved folder access, not delete files');
    expect(html).not.toContain('Revoke access to nekko-agent');
    expect(row(html, 'nekko-agent')).toContain('Remove nekko-agent from this chat');
  });

  it('says when nothing is connected, and when the folders are supporting only (#2403)', () => {
    const none = show();
    expect(none).toContain('None. The chat works without a folder.');
    expect(none).toContain('None +0');
    expect(none).not.toContain('No main folder');
    expect(show({ supportingWorkspaceIds: ['hypergate'] })).toContain('No main folder: these are supporting only.');
    expect(show({ workspaceId: 'hypergate' })).toContain('Keep the folders as supporting only');
  });

  it('lists a folder saved twice (any case or trailing slash) once', () => {
    settings.workspaces = [folder('c', 'C:\\Users\\p\\code'), folder('d', 'c:\\users\\p\\code\\')];
    expect(show().match(/data-folder="/g)).toHaveLength(1);
  });

  it('stars the folders new chats start with', () => {
    settings.defaultWorkspaceIds = ['hypergate'];
    const html = show();
    expect(row(html, 'hypergate')).toContain('Stop starting new chats in hypergate');
    expect(row(html, 'nekko-agent')).toContain('Start new chats in nekko-agent');
  });

  it('removes a sandbox repository only before the sandbox is made (#2561)', () => {
    const sandboxRepos = [{ provider: 'github', fullName: 'acme/billing', cloneUrl: '', webUrl: '' }];
    const html = show({ sandboxRepos } as never);
    expect(html).toContain('In the sandbox');
    expect(html).toContain('Remove acme/billing from this chat');
    expect(show({ sandboxRepos, sandbox: {} } as never)).not.toContain('Remove acme/billing');
  });

  it('adds a repository where an account is connected, and offers to connect one where not', () => {
    expect(show()).toContain('data-add-repo="connect"');
    settings.connectors = [{ kind: 'github', connected: true }];
    expect(show()).toContain('data-add-repo="browse"');
  });

  it('a chat of another profile picks among its folders but adds none from here', () => {
    vi.stubGlobal('window', { nekko: { getSettings: () => new Promise(() => {}) } });
    settings.profiles = [{ id: 'p_work', name: 'Work' }];
    useStore.setState({ settings: settings as never });
    const html = renderToStaticMarkup(<ChatProfileContext.Provider value="p_work"><Panel session={{ id: 's', messages: [] } as unknown as Session} /></ChatProfileContext.Provider>);
    expect(html).toContain('To add a folder, switch to Work.');
    expect(html).not.toMatch(/data-add-folder|data-add-repo|Revoke access/);
    expect(show()).toMatch(/data-add-folder/);
  });

  it('holds still while a reply runs', () => {
    const html = show({ workspaceId: 'nekko-agent' }, { disabled: true });
    expect(html).toContain('The environment can change once the reply finishes');
    expect(row(html, 'nekko-agent')).toMatch(/disabled=""[^>]*aria-label="Remove nekko-agent|aria-label="Remove nekko-agent[^>]*disabled=""/);
  });
});

describe('many folders', () => {
  const many = Array.from({ length: 30 }, (_, i) => folder(`site-${String(i).padStart(2, '0')}`, `/Users/me/${i < 20 ? 'code' : 'work'}/site-${i}`));
  it('groups them by place, with a search, in place of one long list', () => {
    settings.workspaces = many;
    const html = show({ workspaceId: 'site-00' });
    expect(html).toContain('Search 30 folders and repositories');
    expect(html).toContain('data-folder-place="~/code"');
    expect(html.indexOf('~/code"')).toBeLessThan(html.indexOf('data-folder-place="~/work"'));
    expect(html.match(/data-folder="/g)).toHaveLength(1);
    expect(show({}, { dir: '~/work' }).match(/data-folder="/g)).toHaveLength(10);
  });
  it('finds by name before place, the earliest match first', () => {
    const list = [folder('my-api', '/x/my-api'), folder('docs', '/api/docs'), folder('api', '/x/api')];
    expect(findFolders(list, ' API ').map((f) => f.id)).toEqual(['api', 'my-api', 'docs']);
    expect(findFolders(list, 'zzz')).toEqual([]);
  });
  it('reads recent folders from this computer\'s own chats, newest first', () => {
    const sessions = [{ id: 'a', updatedAt: 1, workspaceId: 'hypergate' }, { id: 'b', updatedAt: 3, workspaceId: 'nekko-agent' }, { id: 'c', updatedAt: 2, workspaceId: 'nekko-agent' }, { id: '@desk:d', updatedAt: 9, workspaceId: 'app' }];
    expect(recentFolders([nekko, hyper, repo], sessions, null).map((f) => f.id)).toEqual(['nekko-agent', 'hypergate']);
    expect(recentFolders([nekko, hyper, repo], sessions, 'desk').map((f) => f.id)).toEqual(['app']);
  });
  it('names a place from the home folder', () => {
    expect(parentOf('/Users/me/code/x')).toBe('~/code');
    expect(parentOf('/home/me/x/')).toBe('~');
    expect(parentOf('C:\\Users\\me\\code\\x')).toBe('~\\code');
    expect(parentOf('/srv/x')).toBe('/srv');
    expect(parentOf('/x')).toBe('/');
    expect(folderPlaces([nekko, hyper, folder('z', '/srv/z')])).toEqual([{ path: '~/code', count: 2 }, { path: '/srv', count: 1 }]);
  });
  it('puts the main folder first whatever the saved order', () => {
    expect(connectedFolders([nekko, hyper], { workspaceId: 'hypergate', supportingWorkspaceIds: ['nekko-agent', 'hypergate'] }).map((f) => f.id)).toEqual(['hypergate', 'nekko-agent']);
  });
});

describe('nextDefaultFolders', () => {
  it('stars by appending, unstars by removing, and drops folders that are gone', () => {
    const list = [folder('a'), folder('b')];
    expect(nextDefaultFolders(undefined, 'a', list)).toEqual(['a']);
    expect(nextDefaultFolders(['a'], 'b', list)).toEqual(['a', 'b']);
    expect(nextDefaultFolders(['a', 'b'], 'a', list)).toEqual(['b']);
    expect(nextDefaultFolders(['gone', 'a', 'a'], 'b', list)).toEqual(['a', 'b']);
  });
});
