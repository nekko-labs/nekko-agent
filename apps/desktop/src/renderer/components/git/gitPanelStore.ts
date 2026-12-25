import { create } from 'zustand';
import type { GitCheckItem, GitChecks, GitHygiene, GitMergeMethod, GitMergeRequest, GitPr, GitPrList, GitThread, GitThreads } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { createChat } from '../../newChatFolders.js';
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
export type ChecksState = GitChecks | 'loading' | { error: string };

export const isThreads = (t: ThreadState | undefined): t is GitThreads => typeof t === 'object' && t !== null && 'threads' in t;
export const isChecks = (c: ChecksState | undefined): c is GitChecks => typeof c === 'object' && c !== null && 'items' in c;

/** Where Send to agent goes: the chat that owns the PR's branch, a new chat in the repository's folder, or nowhere. */
export type SendTarget =
  | { kind: 'chat'; sessionId: string; title: string }
  | { kind: 'new'; workspaceId: string }
  | { kind: 'none' };

type SessionLike = { id: string; title?: string; prUrls?: string[]; gitWorktrees?: Record<string, { branch?: string } | undefined> };
type WorkspaceLike = { id: string; repo?: { fullName?: string } | null };

/**
 * The owner is the chat that opened the PR, else the chat whose worktree is on the PR's head
 * branch; without one, a new chat in the project folder whose repository is the PR's. Never
 * another repository's folder.
 */
export function sendTarget(pr: Pick<GitPr, 'url' | 'head' | 'repo'>, sessions: readonly SessionLike[], workspaces: readonly WorkspaceLike[]): SendTarget {
  const owner = sessions.find((x) => x.prUrls?.includes(pr.url))
    ?? sessions.find((x) => Object.values(x.gitWorktrees ?? {}).some((w) => w?.branch === pr.head));
  if (owner) return { kind: 'chat', sessionId: owner.id, title: owner.title || 'its chat' };
  const folder = workspaces.find((w) => w.repo?.fullName?.toLowerCase() === pr.repo.toLowerCase());
  return folder ? { kind: 'new', workspaceId: folder.id } : { kind: 'none' };
}

/** The button's words for a target. */
export function sendLabel(target: SendTarget): string {
  return target.kind === 'chat' ? `Send to ${target.title}` : target.kind === 'new' ? 'Start a chat' : 'Send to agent';
}

export interface GitPanelState {
  list: GitPrList | null;
  loading: boolean;
  /** Why the last read failed, when it did (the engine was unreachable). */
  error: string | null;
  hygiene: GitHygiene | null;
  scope: GitScope;
  threads: Record<string, ThreadState>;
  /** Checks per PR URL, loaded on demand when the row opens and the PR has failing checks. */
  checks: Record<string, ChecksState>;
  /** Keys for items already sent: `${prUrl}:check:${name}` or `${prUrl}:thread:${id}`. */
  sent: Set<string>;
  /** PR url to the action in flight on it ("Merging", "Replying"). */
  busy: Record<string, string>;
  load: (force?: boolean) => Promise<void>;
  checkHygiene: (force?: boolean) => Promise<void>;
  setScope: (scope: GitScope) => void;
  loadThreads: (url: string) => Promise<void>;
  loadChecks: (url: string) => Promise<void>;
  /**
   * Send a failing check or unresolved thread to the chat that owns the PR's
   * branch, or seed a new chat in the repository's project folder. Running
   * chats get the message queued; idle chats and new chats get the composer
   * seeded and are brought into view.
   */
  sendToAgent: (pr: GitPr, item: { kind: 'check'; check: GitCheckItem } | { kind: 'thread'; thread: GitThread } | { kind: 'conflicts' }) => Promise<void>;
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
    checks: {},
    sent: new Set(),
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

    loadChecks: async (url) => {
      set((s) => ({ checks: { ...s.checks, [url]: isChecks(s.checks[url]) ? s.checks[url] : 'loading' } }));
      try {
        const result = await window.nekko.getPrChecks(url);
        // Normalize to GitChecks shape: `getPrChecks` may return { checks, items, source, url }.
        const checks: GitChecks = {
          url: result?.url ?? url,
          checks: result?.checks ?? 'none',
          // Map PrCheck (nullable fields) -> GitCheckItem (optional fields).
          items: (result?.items ?? []).map((c) => ({
            name: c.name,
            state: c.state,
            workflow: c.workflow ?? undefined,
            link: c.link ?? undefined,
            description: c.description ?? undefined,
          })),
          source: result?.source ?? 'api',
        };
        set((s) => ({ checks: { ...s.checks, [url]: checks } }));
      } catch (e) {
        set((s) => ({ checks: { ...s.checks, [url]: { error: messageOf(e) } } }));
      }
    },

    sendToAgent: async (pr, item) => {
      const store = useStore.getState();
      const sessions = store.sessions;
      const settings = store.settings;
      const workspaces = settings?.workspaces ?? [];

      const target = sendTarget(pr, store.sessions, store.settings?.workspaces ?? []);
      if (target.kind === 'none') {
        toast('error', `No project folder for ${pr.repo}. Add it in Folders, then send again.`);
        return;
      }

      // --- Message text ---
      let text: string;
      let sentKey: string;
      if (item.kind === 'conflicts') {
        text = `Resolve the merge conflicts on ${pr.url}. Work on its head branch ${pr.head} against ${pr.base}; inspect the conflicts, preserve both sides’ intended changes, and report what you resolved. Do not merge the pull request.`;
        sentKey = `${pr.url}:conflicts`;
      } else if (item.kind === 'check') {
        const c = item.check;
        const parts = [`Failing check: **${c.name}**`];
        if (c.workflow) parts.push(`Workflow: ${c.workflow}`);
        if (c.description) parts.push(`Result: ${c.description}`);
        if (c.link) parts.push(`Log: ${c.link}`);
        parts.push(`\nPR: ${pr.url}\nBranch: \`${pr.head}\``);
        text = parts.join('\n');
        sentKey = `${pr.url}:check:${c.name}`;
      } else {
        const t = item.thread;
        const where = t.path ? `${t.path}${t.line ? `:${t.line}` : ''}` : 'PR conversation';
        const parts = [`Open review thread on ${where}`];
        if (t.diffHunk) parts.push(`\`\`\`diff\n${t.diffHunk.split('\n').slice(-6).join('\n')}\n\`\`\``);
        for (const c of t.comments) parts.push(`**${c.mine ? 'You' : c.author}**: ${c.body}`);
        parts.push(`\nPR: ${pr.url}\nBranch: \`${pr.head}\``);
        text = parts.join('\n\n');
        sentKey = `${pr.url}:thread:${t.id}`;
      }

      // --- Route ---
      // A running chat gets it queued for its next step; an idle chat, or a new one in the
      // repository's folder, gets it sent now (the composer inbox with `run`).
      try {
        if (target.kind === 'chat') {
          const running = await window.nekko.runningSessions().catch(() => [] as string[]);
          if (running.includes(target.sessionId)) {
            await window.nekko.queuePrompt(target.sessionId, text);
            toast('success', `Queued in ${target.title}`, { action: { label: 'Open chat', run: () => useStore.getState().showNewChat(target.sessionId) } });
          } else {
            useStore.setState({ composerInbox: { sessionId: target.sessionId, text, run: true } });
            store.showNewChat(target.sessionId);
            toast('success', `Sent to ${target.title}`);
          }
        } else {
          const created = await createChat(store, target.workspaceId);
          void store.refreshSessions();
          const branchNote = `Work on the PR's branch \`${pr.head}\`.\n\n`;
          useStore.setState({ composerInbox: { sessionId: created.id, text: branchNote + text, run: true } });
          store.showNewChat(created.id);
          toast('success', 'Started a chat on it');
        }
      } catch (e) {
        toast('error', `Could not send it: ${messageOf(e)}`);
        return;
      }
      set((st) => { const sent = new Set(st.sent); sent.add(sentKey); return { sent }; });
    },

    merge: (pr, method, mode) => withBusy(pr.url, MERGE_WORDS[mode], async () => {
      try {
        const r = await window.nekko.gitPanelMerge({ url: pr.url, method, mode });
        toast(r.ok ? 'success' : 'error', r.message);
        // A merge takes the PR off the list; auto-merge keeps it, marked as merging itself.
        if (r.ok) {
          replacePr(pr.url, mode === 'auto' ? { ...pr, autoMerge: true } : undefined);
          if (mode === 'auto') void get().load(true);
        }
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
  useGitPanel.setState({ list: null, loading: false, error: null, hygiene: null, threads: {}, checks: {}, sent: new Set(), busy: {}, scope: { hiddenOrgs: [], repo: null } });
}
