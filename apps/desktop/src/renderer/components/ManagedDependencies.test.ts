import type { DependencyProject, Session } from '@nekko-agent/shared';
import { expect, it, vi } from 'vitest';

vi.mock('../texts.js', () => ({ tx: (text: string) => text }));
import { managedDependencyCheckouts } from './ManagedDependencies.js';

const worktree = { sourceRoot: '/source', root: '/worktree', path: '/worktree', branch: 'chat/work', notice: '', managedProjectId: 'dp_trusted' };
const project: DependencyProject = { id: 'dp_trusted', name: 'Sample', boundary: 'group', reuse: 'project', workspaceIds: ['one'] };
function chat(opts: Partial<Session> = {}): Session {
  return { id: 's_sample', title: 'Sample', workspaceId: 'one', createdAt: 1, updatedAt: 1, messages: [],
    executionMode: 'worktree', gitWorktrees: { one: worktree }, ...opts };
}

it('scopes setup to daemon-managed worktree roots among the chat’s saved folders, in chat order', () => {
  const session = chat({ supportingWorkspaceIds: ['nested', 'two'], gitWorktrees: {
    one: worktree, nested: { ...worktree, path: '/worktree/nested' },
    two: { ...worktree, root: '/another', path: '/another' }, unrelated: { ...worktree, root: '/unrelated' },
  } });
  expect(managedDependencyCheckouts(session, [project])).toEqual([
    { id: 'one', root: '/worktree', projectReuse: true }, { id: 'two', root: '/another', projectReuse: false },
  ]);
});

it('treats missing, private, or mismatched reuse preferences as private', () => {
  for (const projects of [[], [{ ...project, reuse: 'private' as const }], [{ ...project, workspaceIds: ['other'] }]]) {
    expect(managedDependencyCheckouts(chat(), projects)).toMatchObject([{ projectReuse: false }]);
  }
});

it('does not offer setup for remote, incognito, offline, legacy or unmaterialized checkouts', () => {
  const unsupported: Partial<Session>[] = [
    { id: '@machine:s_sample' }, { incognito: true }, { offline: true }, { executionMode: 'sandbox' as const },
    { executionMode: 'unified' as const }, { gitWorktrees: {} },
    { gitWorktrees: { one: { ...worktree, managedProjectId: undefined } } },
    { gitWorktrees: { one: { ...worktree, followUpFrom: { path: '/ancestor' } } } },
  ];
  for (const props of unsupported) expect(managedDependencyCheckouts(chat(props))).toEqual([]);
});
