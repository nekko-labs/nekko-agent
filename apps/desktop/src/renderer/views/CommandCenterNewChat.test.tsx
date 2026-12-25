import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../tests/browserGlobals.js';
import { liveStore } from '../tests/liveStore.js';
import { loadCommandCenter, stubProps } from '../tests/renderCommandCenter.js';

vi.mock('../store.js', (original) => liveStore(original as never));

type Create = (kind: 'chat' | 'image' | 'video' | 'terminal', projectId?: string) => Promise<void>;

// The daemon as it is: an unknown folder is refused.
const known = ['a', 'repo'];
const createSession = vi.fn(async (id?: string) => {
  if (id && !known.includes(id)) throw new Error('Workspace not found');
  return { id: 'new', title: 'New chat', messages: [], workspaceId: id, chatType: 'multimodal' };
});
const setSessionSupportingWorkspaces = vi.fn(async (id: string, ids: string[]) => ({ id, title: 'New chat', messages: [], supportingWorkspaceIds: ids }));
const setSessionOptions = vi.fn(async (id: string) => ({ id, title: 'New chat', messages: [] }));
const createTerminal = vi.fn(async (_: { workspaceId?: string }) => ({ id: 'term' }));

/** The Agents page's own create, as its Agents panel calls it. */
async function create(state: { starred?: string[]; last?: string | null }): Promise<Create> {
  const page = await loadCommandCenter();
  page.useStore.setState({ settingsLoaded: true, activeProjectId: state.last ?? null });
  page.render({ workspaces: known.map((id) => ({ id, name: id, path: `/${id}` })), defaultWorkspaceIds: state.starred, commandWall: { agentPanel: { show: true } } } as never);
  return stubProps.sidebar!.onCreate as Create;
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(window, { nekko: { createSession, setSessionSupportingWorkspaces, setSessionOptions, createTerminal } });
});

describe('New chat on the Agents page (#5848)', () => {
  it('opens with no folder when the last one is not on this computer', async () => {
    await (await create({ last: 'from-another-computer' }))('chat');
    expect(createSession).toHaveBeenCalledExactlyOnceWith(undefined);
    await (await create({ last: 'from-another-computer' }))('terminal');
    expect(createTerminal.mock.calls[0][0].workspaceId).toBeUndefined();
  });

  it.each(['chat', 'image', 'video'] as const)('connects the starred folders and repositories to a new %s', async (kind) => {
    await (await create({ starred: ['repo', 'a'], last: 'a' }))(kind);
    expect(createSession).toHaveBeenCalledExactlyOnceWith('repo');
    expect(setSessionSupportingWorkspaces).toHaveBeenCalledWith('new', ['a']);
  });

  it("uses only a repository heading's own folder", async () => {
    await (await create({ starred: ['repo', 'a'] }))('chat', 'a');
    expect(createSession).toHaveBeenCalledExactlyOnceWith('a');
    expect(setSessionSupportingWorkspaces).not.toHaveBeenCalled();
  });
});
