import { create } from 'zustand';
import type { GitHygiene, GitMergeMethod, GitMergeRequest, GitPr, GitPrList, GitThreads } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { readScope, writeScope, type GitScope } from './gitScope.js';

/**
 * One store for the Git monitor and the Git page, so opening the page after
 * glancing at the dock shows the same list without reading it again, and an
 * action in one shows in the other.
 */

/** A PR list read is reused this long by the dock's poll and the page's mount. */
export const PRS_REFRESH_MS = 60_000;
/** While the cleanup check runs, its snapshot is read this often. */
export const HYGIENE_POLL_MS = 1500;

export type ThreadState = GitThreads | 'loading' | { error: string };

export const isThreads = (t: ThreadState | undefined): t is GitThreads => typeof t === 'object' && t !== null && 'threads' in t;

export interface GitPanelState {
  list: GitPrList | null;
  loading: boolean;
  /** Why the last read failed, when it did (the engine was unreachable). */
  error: string | null;
  hygiene: GitHygiene | null;
  scope: GitScope;
  threads: Record<string, ThreadState>;
  /** PR url to the action in flight on it ("Merging", "Replying"). */
  busy: Record<string, string>;
  load: (force?: boolean) => Promise<void>;
  checkHygiene: (force?: boolean) => Promise<void>;
  setScope: (scope: GitScope) => void;
  loadThreads: (url: string) => Promise<void>;
  merge: (pr: GitPr, method: GitMergeMethod, mode: GitMergeRequest['mode']) => Promise<boolean>;
  comment: (url: string, body: string, threadId?: string) => Promise<boolean>;
  resolve: (url: string, threadId: string, resolved: boolean) => Promise<boolean>;
  cleanup: (ids: string[]) => Promise<void>;
}

const MERGE_WORDS: Record<GitMergeRequest['mode'], string> = { now: 'Merging', auto: 'Turning on auto-merge', admin: 'Merging as admin' };

let hygieneTimer: ReturnType<typeof setTimeout> | undefined;
let loadInFlight: Promise<void> | null = null;

const toast = (kind: 'success' | 'error' | 'info', message: string, options?: Parameters<ReturnType<typeof useStore.getState>['pushToast']>[2]) =>
  useStore.getState().pushToast(kind, message, options);

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useGitPanel = create<GitPanelState>((set, get) => {
  const withBusy = async <T,>(url: string, words: string, run: () => Promise<T>): Promise<T> => {
    set((s) => ({ busy: { ...s.busy, [url]: words } }));
    try {
      return await run();
    } finally {
      set((s) => { const busy = { ...s.busy }; delete busy[url]; return { busy }; });
    }
  };

  /** Put a re-read PR in the list in place (or drop it once it merged or closed). */
  const replacePr = (url: string, pr: GitPr | undefined) => set((s) => {
    if (!s.list) return {};
    const prs = pr ? s.list.prs.map((p) => (p.url === url ? pr : p)) : s.list.prs.filter((p) => p.url !== url);
    return { list: { ...s.list, prs } };
  });

  return {
    list: null,
    loading: false,
    error: null,
    hygiene: null,
    scope: readScope(),
    threads: {},
    busy: {},

    load: (force = false) => {
      if (loadInFlight && !force) return loadInFlight;
      const { list } = get();
      if (!force && list && Date.now() - list.checkedAt < PRS_REFRESH_MS / 2) return Promise.resolve();
      set({ loading: true });
      const run = Promise.resolve()
        .then(() => window.nekko.gitPanelPrs(force))
        .then((next) => set({ list: next, error: null }))
        .catch((e) => set({ error: messageOf(e) }))
        .finally(() => { set({ loading: false }); loadInFlight = null; });
      loadInFlight = run;
      return run;
    },

    checkHygiene: async (force = false) => {
      clearTimeout(hygieneTimer);
      try {
        const next = await window.nekko.gitPanelHygiene(force);
        set({ hygiene: next });
        if (next.running) hygieneTimer = setTimeout(() => void get().checkHygiene(false), HYGIENE_POLL_MS);
      } catch (e) {
        set((s) => ({ hygiene: s.hygiene ?? { repos: [], running: false, checkedAt: 0 } }));
        if (force) toast('error', `Could not check branches: ${messageOf(e)}`);
      }
    },

    setScope: (scope) => { writeScope(scope); set({ scope }); },

    loadThreads: async (url) => {
      // A re-read keeps the threads on screen; only a first read shows loading.
      set((s) => ({ threads: { ...s.threads, [url]: isThreads(s.threads[url]) ? s.threads[url] : 'loading' } }));
      try {
        const threads = await window.nekko.gitPanelThreads(url);
        set((s) => ({ threads: { ...s.threads, [url]: threads } }));
      } catch (e) {
        set((s) => ({ threads: { ...s.threads, [url]: { error: messageOf(e) } } }));
      }
    },

    merge: (pr, method, mode) => withBusy(pr.url, MERGE_WORDS[mode], async () => {
      try {
        const r = await window.nekko.gitPanelMerge({ url: pr.url, method, mode });
        toast(r.ok ? 'success' : 'error', r.message);
        // A merge takes the PR off the list; auto-merge keeps it, marked as merging itself.
        if (r.ok) replacePr(pr.url, mode === 'auto' ? (r.pr ?? { ...pr, autoMerge: true }) : undefined);
        return r.ok;
      } catch (e) {
        toast('error', messageOf(e));
        return false;
      }
    }),

    comment: (url, body, threadId) => withBusy(url, threadId ? 'Replying' : 'Commenting', async () => {
      try {
        const r = await window.nekko.gitPanelComment({ url, body, threadId });
        if (!r.ok) { toast('error', r.message); return false; }
        if (r.pr) replacePr(url, r.pr);
        await get().loadThreads(url);
        return true;
      } catch (e) {
        toast('error', messageOf(e));
        return false;
      }
    }),

    resolve: (url, threadId, resolved) => withBusy(url, resolved ? 'Resolving' : 'Reopening', async () => {
      try {
        const r = await window.nekko.gitPanelResolve({ url, threadId, resolved });
        if (!r.ok) { toast('error', r.message); return false; }
        if (r.pr) replacePr(url, r.pr);
        await get().loadThreads(url);
        return true;
      } catch (e) {
        toast('error', messageOf(e));
        return false;
      }
    }),

    cleanup: async (ids) => {
      if (!ids.length) return;
      try {
        const r = await window.nekko.gitPanelCleanup(ids);
        const branches = r.removed.filter((i) => i.kind !== 'worktree').length;
        const worktrees = r.removed.length - branches;
        const parts = [branches && `${branches} branch${branches === 1 ? '' : 'es'}`, worktrees && `${worktrees} worktree${worktrees === 1 ? '' : 's'}`].filter(Boolean);
        if (parts.length) {
          toast('success', `Deleted ${parts.join(' and ')}`, r.undo ? {
            action: {
              label: 'Undo',
              run: () => void window.nekko.gitPanelUndoCleanup(r.undo).then(
                (u) => { toast(u.ok ? 'success' : 'error', u.message); void get().checkHygiene(true); },
                (e) => toast('error', messageOf(e)),
              ),
            },
          } : undefined);
        }
        if (r.failed.length) toast('error', `${r.failed.length} could not go: ${r.failed[0].message}`);
      } catch (e) {
        toast('error', messageOf(e));
      }
      await get().checkHygiene(true);
    },
  };
});

/** Test hook: forget timers and cached reads between tests. */
export function resetGitPanel(): void {
  clearTimeout(hygieneTimer);
  loadInFlight = null;
  useGitPanel.setState({ list: null, loading: false, error: null, hygiene: null, threads: {}, busy: {}, scope: { hiddenOrgs: [], repo: null } });
}
