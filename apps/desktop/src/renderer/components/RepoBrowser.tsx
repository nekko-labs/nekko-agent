import React, { useEffect, useMemo, useRef, useState } from 'react';
import { type RemoteRepo, type RemoteRepoList, type WorkspaceFolder } from '@nekko-agent/shared';
import { ConnectorIcon } from '../connectorIcons.js';
import { CheckIcon, FolderIcon, PlugIcon, SearchIcon } from '../icons.js';
import { useStore } from '../store.js';
import { computerLabel, hasRepoProvider, readComputer, RepoFolderNeeded } from '../sessionFolders.js';

const PROVIDER_LABEL = { github: 'GitHub', gitlab: 'GitLab' } as const;
const NO_FOLDERS: WorkspaceFolder[] = [];

/** The repositories matching `query`, newest first within each provider as listed. */
export function filterRepos(repos: RemoteRepo[], query: string): RemoteRepo[] {
  const q = query.trim().toLowerCase();
  if (!q) return repos;
  return repos.filter((r) => r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
}

/** The saved folder already holding a clone of `repo`, if any. */
export function savedClone(folders: WorkspaceFolder[], repo: Pick<RemoteRepo, 'provider' | 'fullName'>): WorkspaceFolder | undefined {
  return folders.find((f) => f.repo?.provider === repo.provider && f.repo.fullName.toLowerCase() === repo.fullName.toLowerCase());
}

/**
 * Asked once, the first time a repository is not already on this computer:
 * where repositories sync. The answer is `settings.repoCloneDir`.
 */
export function RepoFolderStep({ repo, suggested, onChosen, onCancel }: {
  repo: string;
  suggested: string;
  onChosen: (dir: string) => void;
  onCancel: () => void;
}) {
  const choose = async () => {
    const dir = await window.nekko.pickFolder();
    if (dir) onChosen(dir);
  };
  return (
    <div className="px-3 py-2" role="group" aria-label="Where repositories sync">
      <p className="text-xs font-medium">Where should repositories sync?</p>
      <p className="mt-1 text-2xs text-ink-faint">{repo} isn&apos;t on this computer yet. Pick a folder for it and the repositories you add later. Settings can change it.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary flex min-w-0 items-center gap-2 text-xs" onClick={() => onChosen(suggested)} title={suggested}>
          <FolderIcon className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 truncate">Use {suggested}</span>
        </button>
        <button type="button" className="btn btn-ghost text-xs" onClick={() => void choose()}>Choose…</button>
        <button type="button" className="btn btn-ghost text-xs" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Shown in place of the list when no git provider is connected. */
export function ConnectRepos({ onConnect }: { onConnect: () => void }) {
  return (
    <div className="px-3 py-2">
      <p className="text-2xs text-ink-faint">Connect GitHub or GitLab to add your repositories to this chat.</p>
      <button type="button" className="btn mt-2 flex items-center gap-2 text-xs" onClick={onConnect}>
        <PlugIcon className="h-3.5 w-3.5" /> Connect repositories
      </button>
    </div>
  );
}

/** How long an opened list is reused before the next open reads it again. */
const LIST_FRESH_MS = 60_000;
/** The last unfiltered list, per set of connected providers, so reopening the browser is instant. */
let lastList: { key: string; at: number; list: RemoteRepoList } | null = null;
/** Forget the cached list (tests, or after the connectors change). */
export function resetRepoListCache() { lastList = null; }

/**
 * Whether typing `query` needs a server read. GitHub's list ignores the query
 * (it is one page filtered here), so only GitLab, which searches its own side,
 * is asked again.
 */
export function needsServerSearch(providers: string, query: string): boolean {
  return !!query.trim() && providers.split(',').includes('gitlab');
}

/**
 * Search the connected accounts' repositories and pick one. `onPick` clones
 * and wires it in (or, with `isAdded`, takes an added one back out); the row
 * shows progress and any failure inline, since a clone can take a while.
 */
export function RepoBrowser({ onPick, onConnect, autoFocus = true, isAdded, computerId }: {
  onPick: (repo: RemoteRepo) => Promise<void>;
  onConnect: () => void;
  autoFocus?: boolean;
  /** Marks repositories already in the chat; tapping one then removes it. */
  isAdded?: (repo: RemoteRepo) => boolean;
  /** The chat's other computer: its connected accounts and its folders, not this one's. */
  computerId?: string;
}) {
  // A string, so the selector's answer is stable between renders.
  const here = useStore((s) => (s.settings?.connectors ?? []).filter((c) => hasRepoProvider([c])).map((c) => c.kind).sort().join(','));
  // Another computer's accounts are known only from its answer, so its list is always asked for.
  const providers = computerId ? `@${computerId}` : here;
  const connected = !!providers;
  const saved = useStore((s) => (computerId ? s.computerCatalogs[computerId]?.workspaces : s.settings?.workspaces)) ?? NO_FOLDERS;
  const [query, setQuery] = useState('');
  const [list, setList] = useState<RemoteRepoList | null>(() => (lastList?.key === providers ? lastList.list : null));
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsFolder, setNeedsFolder] = useState<{ repo: RemoteRepo; suggested: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const searched = computerId ? (list?.providers ?? []).map((p) => p.kind).join(',') : providers;
  const serverQuery = needsServerSearch(searched, query) ? query.trim() : '';

  // One read on open (skipped while the last one is fresh), then a server
  // search only for GitLab, a moment after typing stops. Everything else
  // filters here. The last list stays on screen meanwhile.
  useEffect(() => {
    if (!connected) return;
    if (!serverQuery && lastList?.key === providers && Date.now() - lastList.at < LIST_FRESH_MS) {
      setList(lastList.list);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      setLoading(true);
      (computerId ? readComputer(computerId, 'repos:list', [serverQuery]) as Promise<RemoteRepoList> : window.nekko.listRepos(serverQuery))
        .then((l) => {
          // No account there yet: ask again next time, it may be connected by then.
          if (!serverQuery && l.providers.length) lastList = { key: providers, at: Date.now(), list: l };
          if (live) setList(l);
        })
        .catch((e) => { if (live) { setError(String(e).replace(/^Error:\s*/, '')); setList((l) => l ?? { repos: [], providers: [] }); } })
        .finally(() => { if (live) setLoading(false); });
    }, serverQuery ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [connected, providers, serverQuery, computerId]);

  useEffect(() => { if (autoFocus && connected) input.current?.focus({ preventScroll: true }); }, [autoFocus, connected]);

  const shown = useMemo(() => filterRepos(list?.repos ?? [], query).slice(0, 50), [list, query]);
  if (!connected) return <ConnectRepos onConnect={onConnect} />;

  const pick = (repo: RemoteRepo) => {
    if (busy) return;
    const key = `${repo.provider}:${repo.fullName}`;
    setBusy(key);
    setError(null);
    onPick(repo)
      .catch((e) => {
        if (e instanceof RepoFolderNeeded) setNeedsFolder({ repo, suggested: e.suggested });
        else setError(String(e).replace(/^Error:\s*/, ''));
      })
      .finally(() => setBusy(null));
  };

  const saveFolder = async (dir: string) => {
    const repo = needsFolder?.repo;
    setNeedsFolder(null);
    try {
      await window.nekko.updateSettings({ repoCloneDir: dir });
      await useStore.getState().refreshSettings();
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ''));
      return;
    }
    if (repo) pick(repo);
  };

  if (needsFolder) {
    return <RepoFolderStep repo={needsFolder.repo.fullName} suggested={needsFolder.suggested}
      onChosen={(dir) => void saveFolder(dir)} onCancel={() => setNeedsFolder(null)} />;
  }

  if (computerId && list && !list.providers.length) {
    return <p role={error ? 'alert' : 'status'} className={`px-3 py-2 text-2xs ${error ? 'text-danger' : 'text-ink-faint'}`}>{error ?? `Connect GitHub or GitLab on ${computerLabel(computerId)}, in Settings > Connectors, to add its repositories here.`}</p>;
  }

  const failures = (list?.providers ?? []).filter((p) => p.error);
  const place = computerId ? computerLabel(computerId) : 'this computer';
  return (
    <div className="flex min-h-0 flex-col" aria-busy={loading || !!busy}>
      <label className="mx-1 mb-1 flex items-center gap-2 rounded-lg border border-line px-2 py-1">
        <SearchIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
        <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search repositories"
          aria-label="Search repositories" className="min-w-0 flex-1 bg-transparent text-xs outline-none" />
        {loading && list && <span className="chat-finder-spinner shrink-0" aria-hidden />}
      </label>
      {failures.map((p) => <p key={p.kind} role="alert" className="px-3 py-1 text-2xs text-danger">{p.error}</p>)}
      {error && <p role="alert" className="px-3 py-1 text-2xs text-danger">{error}</p>}
      <div className="min-h-0 overflow-y-auto" role="listbox" aria-label="Repositories" aria-multiselectable={isAdded ? true : undefined}>
        {shown.map((r) => {
          const key = `${r.provider}:${r.fullName}`;
          const added = savedClone(saved, r);
          const inChat = !!isAdded?.(r);
          return (
            <button key={key} type="button" role="option" aria-selected={inChat} disabled={!!busy && busy !== key}
              title={inChat ? `In this chat. Click to remove ${r.fullName} from it` : added ? `Already on ${place}: ${added.path}` : `Add ${r.fullName} from ${PROVIDER_LABEL[r.provider]}: a copy already on ${place} is used, otherwise it is cloned`}
              className={`flex w-full min-w-0 items-start gap-2 rounded-lg px-3 py-1 text-left hover:bg-surface-2 disabled:opacity-50 ${inChat ? 'text-accent' : ''}`}
              onClick={() => pick(r)}>
              {isAdded && <span aria-hidden className={`mt-0.5 shrink-0 ${inChat ? '' : 'invisible'}`}><CheckIcon className="block h-3 w-3" /></span>}
              <span className="mt-0.5 shrink-0"><ConnectorIcon kind={r.provider} size={14} /></span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2 text-xs font-medium">
                  <span className="min-w-0 truncate">{r.fullName}</span>
                  {r.private && <span className="shrink-0 text-2xs font-normal text-ink-faint">private</span>}
                </span>
                {r.description && <span className="truncate text-2xs text-ink-faint">{r.description}</span>}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-faint">
                {busy === key ? <><span className="chat-finder-spinner" aria-hidden />{inChat ? 'Removing…' : 'Adding…'}</> : !inChat && added ? `On ${place}` : ''}
              </span>
            </button>
          );
        })}
        {!shown.length && (loading || !list
          ? <p role="status" className="flex items-center gap-2 px-3 py-2 text-2xs text-ink-faint"><span className="chat-finder-spinner" aria-hidden />Loading repositories…</p>
          : <p className="px-3 py-2 text-2xs text-ink-faint">{query ? `No repositories match "${query}".` : 'No repositories found.'}</p>)}
      </div>
    </div>
  );
}
