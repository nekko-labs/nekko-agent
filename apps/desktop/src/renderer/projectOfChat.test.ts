import { describe, expect, it } from 'vitest';
import type { WorkspaceFolder } from '@nekko-agent/shared';
import { projectIconPrompt, projectInitial, projectOfChat, projectOfTerminal, FIRST_ICON_FILES } from './projectOfChat.js';

const app: WorkspaceFolder = { id: 'w1', name: 'nekko-agent', path: '/code/nekko-agent', addedAt: 0, repo: { provider: 'github', fullName: 'nekko-labs/nekko-agent' } };
const site: WorkspaceFolder = { id: 'w2', name: 'website', path: 'C:\\code\\website', addedAt: 0 };
const projects = [app, site];

describe('which project a chat belongs to', () => {
  it('takes the chat\'s own folder first', () => {
    expect(projectOfChat({ id: 'c', workspaceId: 'w2', supportingWorkspaceIds: ['w1'] }, projects)?.project.id).toBe('w2');
  });
  it('falls back to a supporting folder, then a stacked PR\'s folder', () => {
    expect(projectOfChat({ id: 'c', workspaceId: 'gone', supportingWorkspaceIds: ['w1'] }, projects)?.how).toMatch(/supporting/);
    expect(projectOfChat({ id: 'c', gitStackParent: { workspaceId: 'w2', url: '', branch: 'b', sha: 's' } }, projects)?.project.id).toBe('w2');
  });
  it('matches a sandbox\'s repo to a saved clone of it, whatever the case', () => {
    const m = projectOfChat({ id: 'c', sandboxRepos: [{ provider: 'github', fullName: 'Nekko-Labs/Nekko-Agent', cloneUrl: '', webUrl: '' }] }, projects);
    expect(m?.project.id).toBe('w1');
    expect(m?.how).toContain('Nekko-Labs/Nekko-Agent');
  });
  it('matches a worktree by the checkout it came from', () => {
    const m = projectOfChat({ id: 'c', gitWorktrees: { old: { sourceRoot: 'c:/code/website/', root: '', path: '/tmp/wt', branch: 'feat', notice: '' } } }, projects);
    expect(m?.project.id).toBe('w2');
  });
  it('inherits from the parent chat, and never loops', () => {
    const parent = { id: 'p', workspaceId: 'w1' };
    expect(projectOfChat({ id: 'k', parentSessionId: 'p' }, projects, [parent])?.how).toMatch(/parent/);
    const a = { id: 'a', parentSessionId: 'b' }, b = { id: 'b', parentSessionId: 'a' };
    expect(projectOfChat(a, projects, [a, b])).toBeNull();
  });
  it('uses the kept project key for remote chats and does not borrow a matching local folder ID', () => {
    const home = { deviceId: 'other', device: 'Other Mac' };
    const remote = { id: 'r', home, workspaceId: 'w1' };
    expect(projectOfChat(remote, projects)).toBeNull();
    const match = projectOfChat({ ...remote, chatProject: {
      name: app.name, workspaceId: app.id, icon: null, projectKey: 'local:source', nested: false,
    } }, projects);
    expect(match?.project.projectKey).toBe('local:source');
    expect(match?.project.id).not.toBe(app.id);
    expect(match?.canStart).toBe(false);
  });
  it('is null with nothing to go on', () => {
    expect(projectOfChat({ id: 'c' }, projects)).toBeNull();
    expect(projectOfChat({ id: 'c', workspaceId: 'w1' }, [])).toBeNull();
  });
  it('places a terminal by the folder it opened in', () => {
    expect(projectOfTerminal({ workspaceId: 'w1' }, projects)?.project.id).toBe('w1');
    expect(projectOfTerminal({ workspaceId: undefined }, projects)).toBeNull();
  });
});

describe('the avatar with no icon', () => {
  it('uses the first letter or digit', () => {
    expect(projectInitial('nekko-agent')).toBe('N');
    expect(projectInitial('_3d-lab')).toBe('3');
    expect(projectInitial('—')).toBe('?');
  });
  it('builds a prompt naming the project and where the icon is read from', () => {
    const text = projectIconPrompt(app, FIRST_ICON_FILES);
    expect(text).toContain('nekko-agent');
    expect(text).toContain('- icon.svg');
    expect(text).toContain('.github/icon.png');
  });
});
