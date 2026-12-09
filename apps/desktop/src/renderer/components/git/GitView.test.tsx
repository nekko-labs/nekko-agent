// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { GitHygiene, GitPr, GitPrList } from '@nekko-agent/shared';
import { GitView } from '../../views/GitView.js';
import { GitMonitor } from './GitMonitor.js';
import { hostRequestUrl } from './GitConnect.js';
import { resetGitPanel } from './gitPanelStore.js';
import { useStore } from '../../store.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(SVGElement.prototype as unknown as Record<string, unknown>).pauseAnimations ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).unpauseAnimations ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).setCurrentTime ??= () => {};
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;

function pr(over: Partial<GitPr> = {}): GitPr {
  const out: GitPr = {
    id: '', provider: 'github', url: 'https://github.com/nekko-labs/hypergate/pull/312', org: 'nekko-labs', repo: 'nekko-labs/hypergate', number: 312,
    title: 'Vault: per-profile credential rotation', head: 'vault/rotate', base: 'main', draft: false, ci: 'passing',
    checks: { passed: 12, failed: 0, running: 0, total: 12 }, review: 'approved', comments: 3, unresolved: 0, mergeable: 'clean',
    canAdminMerge: false, canMerge: true, canAutoMerge: true, autoMerge: false, methods: ['squash', 'merge'], defaultMethod: 'squash', updatedAt: 1, ...over,
  };
  return { ...out, id: `${out.provider}:${out.url}` };
}

const CONNECTED = [{ kind: 'github' as const, connected: true, via: 'gh' as const }, { kind: 'gitlab' as const, connected: false }];
const HYGIENE: GitHygiene = { running: false, checkedAt: Date.now() - 120_000, repos: [{
  repo: 'nekko-labs/nekko-agent', path: '/c/nekko-agent', provider: 'github', state: 'done', branches: { local: 31, remote: 212 }, worktrees: { local: 14, remote: [] },
  candidates: [{ id: 'remoteBranch:/c/nekko-agent:old', kind: 'remoteBranch', repoPath: '/c/nekko-agent', name: 'old', reason: 'merged', sha: 'abc', safe: true }],
  kept: [],
}] };

let api: Record<string, ReturnType<typeof vi.fn>>;
let host: HTMLDivElement;
let root: Root;

function mount(list: GitPrList, ui: React.ReactElement) {
  api = {
    gitPanelPrs: vi.fn(async () => list),
    gitPanelHygiene: vi.fn(async () => HYGIENE),
    gitPanelThreads: vi.fn(async (url: string) => ({ url, threads: [
      { id: 't1', kind: 'review', path: 'crates/nekkod/src/tool.rs', line: 214, diffHunk: '- a\n+ b', resolved: false, canResolve: true, comments: [{ id: 'c1', author: 'mika', body: 'Chunks can split a UTF-8 char.', createdAt: Date.now(), mine: false }] },
      { id: 'conv', kind: 'conversation', resolved: false, canResolve: false, comments: [] },
    ] })),
    gitPanelMerge: vi.fn(async () => ({ ok: true, message: 'Merged.' })),
    gitPanelComment: vi.fn(async () => ({ ok: true, message: 'Sent.' })),
    listConnectors: vi.fn(async () => []),
    openPath: vi.fn(),
  };
  (window as unknown as { nekko: unknown }).nekko = api;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(ui));
}

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => host.textContent ?? '';
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === name || b.getAttribute('aria-label') === name);

beforeEach(() => { resetGitPanel(); localStorage.clear(); useStore.setState({ toasts: [] } as never); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('the Git page', () => {
  it('shows the connect step, with every host and a way to ask for one not listed, when nothing is connected', async () => {
    mount({ providers: [{ kind: 'github', connected: false }, { kind: 'gitlab', connected: false }], prs: [], errors: [], checkedAt: 1 }, <GitView />);
    await flush();
    expect(text()).toContain('Connect a Git host');
    for (const host of ['GitHub', 'GitLab', 'Bitbucket', 'Gitea', 'Forgejo', 'Another host']) expect(text()).toContain(host);
    expect(host.querySelector('.git-art')).not.toBeNull();
    act(() => button('Add')!.click());
    const name = host.querySelector<HTMLInputElement>('input[aria-label="Host name"]')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Azure DevOps'); name.dispatchEvent(new Event('input', { bubbles: true })); });
    act(() => host.querySelector<HTMLFormElement>('.git-host__form')!.requestSubmit());
    expect(api.openPath).toHaveBeenCalledWith(hostRequestUrl('Azure DevOps'));
  });

  it('says why GitHub is unreadable when Hypergate is paired, with Hypergate one click away', async () => {
    const openHypergatePane = vi.fn();
    const before = useStore.getState();
    useStore.setState({ settings: { mcpServers: [{ id: 'hypergate', name: 'Hypergate', command: '', args: [], enabled: true }] }, openHypergatePane } as never);
    const message = 'Hypergate has not allowed Nekko Agent a GitHub credential. In Hypergate, open Agents, choose Nekko Agent and allow a GitHub credential.';
    mount({ providers: [{ kind: 'github', connected: false }, { kind: 'gitlab', connected: false }], prs: [], errors: [{ provider: 'github', message }], checkedAt: 1 }, <GitView />);
    await flush();
    expect(text()).toContain('Connect a Git host');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(`GitHub: ${message}`);
    act(() => button('Open Hypergate')!.click());
    expect(openHypergatePane).toHaveBeenCalled();
    useStore.setState({ settings: before.settings, openHypergatePane: before.openHypergatePane });
  });

  it('lays PRs out by what they need, with the cleanup table beside them', async () => {
    mount({ providers: CONNECTED, errors: [], checkedAt: Date.now(), prs: [
      pr(),
      pr({ url: 'u/4181', repo: 'nekko-labs/nekko-agent', number: 4181, title: 'Daemon: stream tool output', ci: 'failing', checks: { passed: 11, failed: 1, running: 0, total: 12 }, review: 'changesRequested' }),
      pr({ url: 'u/4188', repo: 'nekko-labs/nekko-agent', number: 4188, title: 'Git panel', ci: 'running', review: 'none' }),
    ] }, <GitView />);
    await flush();
    const columns = [...host.querySelectorAll('.git-column')].map((c) => c.getAttribute('aria-label'));
    expect(columns).toEqual(['Needs you', 'Ready to merge', 'Waiting', 'Cleanup']);
    expect(host.querySelector('[aria-label="Needs you"]')!.textContent).toContain('1 check failing · changes requested');
    expect(host.querySelector('[aria-label="Cleanup"]')!.textContent).toContain('212 / 31');
    expect(host.querySelector('[aria-label="Cleanup"]')!.textContent).toContain('1 can go');
  });

  it('merges every picked ready PR with its default method', async () => {
    mount({ providers: CONNECTED, errors: [], checkedAt: Date.now(), prs: [pr(), pr({ url: 'u/2', number: 2, title: 'Second' })] }, <GitView />);
    await flush();
    for (const box of host.querySelectorAll<HTMLInputElement>('.git-pick')) act(() => box.click());
    await act(async () => { button('Merge 2')!.click(); });
    await flush();
    expect(api.gitPanelMerge.mock.calls.map((c) => c[0])).toEqual([
      { url: 'https://github.com/nekko-labs/hypergate/pull/312', method: 'squash', mode: 'now' },
      { url: 'u/2', method: 'squash', mode: 'now' },
    ]);
  });
});

describe('merging one PR', () => {
  it('offers the host link and keeps green-check PRs without permission out of bulk merge', async () => {
    mount({ providers: CONNECTED, errors: [], checkedAt: Date.now(), prs: [pr({ canMerge: false, methods: ['squash'] }), pr({ provider: 'gitlab', url: 'https://gitlab.com/team/repo/-/merge_requests/2', title: 'GitLab change', canMerge: false })] }, <GitView />);
    await flush();
    expect(host.querySelector('[aria-label="Open in GitHub"]')?.getAttribute('target')).toBe('_blank');
    expect(host.querySelector('[aria-label="Open in GitLab"]')?.getAttribute('href')).toBe('https://gitlab.com/team/repo/-/merge_requests/2');
    expect(host.querySelector('.git-pick')).toBeNull();
    const rows = host.querySelectorAll('.git-pr');
    const github = [...rows].find((r) => r.querySelector('[aria-label="Open in GitHub"]'))!;
    act(() => github.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    const method = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(method.textContent).toContain('Squash and merge');
    expect(method.getAttribute('aria-disabled')).toBe('true');
    expect(method.title).toContain('don’t have merge permission');
    expect(document.querySelector('[role="menu"]')!.textContent).not.toContain('Merge with a commit');
    act(() => method.click());
    expect(api.gitPanelMerge).not.toHaveBeenCalled();
  });

  it('offers Merge as admin only where the account may bypass the rules, and asks once, saying what it skips', async () => {
    const blocked = pr({ url: 'u/88', repo: 'nekko-labs/vaizer', number: 88, title: 'Skills catalog', review: 'required', canAdminMerge: true });
    mount({ providers: CONNECTED, errors: [], checkedAt: Date.now(), prs: [blocked, pr({ url: 'u/9', number: 9, title: 'Other', review: 'required' })] }, <GitView />);
    await flush();
    const menus = [...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')];
    act(() => menus[1].click());
    expect(document.querySelector('[role="menu"]')!.textContent).not.toContain('Merge as admin');
    act(() => menus[1].click());
    act(() => menus[0].click());
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain('Squash and merge');
    expect(menu.textContent).toContain('An approving review is required');
    act(() => [...menu.querySelectorAll('button')].find((b) => b.textContent?.includes('Merge as admin'))!.click());
    const confirm = document.querySelector('[role="alertdialog"]')!;
    expect(confirm.textContent).toContain('Merge vaizer #88 as admin?');
    expect(confirm.textContent).toContain('Skips the branch rules on main: An approving review is required.');
    expect(api.gitPanelMerge).not.toHaveBeenCalled();
    await act(async () => { [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Merge as admin')!.click(); });
    expect(api.gitPanelMerge).toHaveBeenCalledWith({ url: 'u/88', method: 'squash', mode: 'admin' });
  });

  it('opens a PR in place to read its threads, reply and add a comment', async () => {
    mount({ providers: CONNECTED, errors: [], checkedAt: Date.now(), prs: [pr({ unresolved: 1 })] }, <GitView />);
    await flush();
    act(() => host.querySelector<HTMLButtonElement>('.git-pr__main')!.click());
    await flush();
    expect(text()).toContain('crates/nekkod/src/tool.rs:214');
    expect(text()).toContain('Chunks can split a UTF-8 char.');
    act(() => button('Resolve open comments')!.click());
    expect(document.activeElement?.textContent).toBe('Resolve');
    act(() => button('Add a comment')!.click());
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Add a comment to #312');
    const reply = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to mika"]')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reply, 'Fixed in a3f9c1e'); reply.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { reply.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(api.gitPanelComment).toHaveBeenCalledWith({ url: pr().url, body: 'Fixed in a3f9c1e', threadId: 't1' });
    expect(host.querySelector('textarea[aria-label="Add a comment to #312"]')).not.toBeNull();
  });
});

describe('the Git monitor', () => {
  it('is one line pointing at the Git page when nothing is connected', async () => {
    mount({ providers: [{ kind: 'github', connected: false }, { kind: 'gitlab', connected: false }], prs: [], errors: [], checkedAt: 1 }, <GitMonitor />);
    await flush();
    expect(text()).toContain('Connect a Git host to see your open pull requests here.');
    act(() => button('Connect')!.click());
    expect(useStore.getState().view).toBe('git');
  });

  it('shows the groups and the two cleanup lines', async () => {
    mount({ providers: CONNECTED, errors: [], checkedAt: Date.now(), prs: [pr()] }, <GitMonitor />);
    await flush();
    expect(text()).toContain('Ready to merge');
    expect(text()).toContain('Branches');
    expect(text()).toContain('1 can go');
    expect(text()).toContain('Worktrees');
    expect(button('Review cleanup')).toBeDefined();
  });
});
