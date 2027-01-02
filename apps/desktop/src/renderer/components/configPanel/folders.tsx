import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { computerIdOf, uniqueFolders, type RemoteRepo, type SandboxRepo, type Session, type SessionMeta, type WorkspaceFolder } from '@nekko-agent/shared';
import { ConnectorIcon } from '../../connectorIcons.js';
import { ChatProfileContext, useChatSettings } from '../../chatProfileSettings.js';
import { toggleDefaultFolder } from '../../defaultFolders.js';
import { CloseIcon, FolderIcon, PlugIcon, PlusIcon, StarIcon, TrashIcon } from '../../icons.js';
import { SANDBOX_REPO_PLACE, addFolderToChat, addRemoteFolderToChat, addRepoToChat, applyFolderSelection, hasRepoProvider, withExcluded, withIncluded, withPrimary, withoutPrimary, type FolderSelection } from '../../sessionFolders.js';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { openConnectorAccounts } from '../ConnectorAccountsSettings.js';
import { RepoBrowser, savedClone } from '../RepoBrowser.js';
import { Find, GoRow, IconButton, Tiles } from './parts.js';

export type ChatFolders = Pick<SessionMeta, 'workspaceId' | 'supportingWorkspaceIds'>;
type Kind = 'all' | 'folder' | 'repo';

const NO_DEFAULTS: string[] = [];
/** Up to this many other folders are simply listed; more are grouped by where they are. */
const LISTED = 12;
/** Search results shown before Show more, and how many more each press adds. */
const PAGE = 20;
const RECENT = 3;

/** The saved folders wired into the chat, its main one first. */
export function connectedFolders(folders: WorkspaceFolder[], chat: ChatFolders | null | undefined): WorkspaceFolder[] {
  const main = folders.find((f) => f.id === chat?.workspaceId);
  return [...(main ? [main] : []), ...folders.filter((f) => f !== main && chat?.supportingWorkspaceIds?.includes(f.id))];
}

export const folderName = (f: WorkspaceFolder) => f.repo?.fullName ?? f.name;
/** The folder a folder is in, with the home folder as ~. */
export function parentOf(path: string): string {
  const parent = path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '') || '/';
  return parent.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, '~');
}
const byName = (a: WorkspaceFolder, b: WorkspaceFolder) => folderName(a).localeCompare(folderName(b), undefined, { sensitivity: 'base', numeric: true });

/** Folders whose name or place has the words, those whose name does first and earliest. */
export function findFolders(folders: readonly WorkspaceFolder[], query: string): WorkspaceFolder[] {
  const q = query.trim().toLowerCase();
  const rank = (f: WorkspaceFolder) => { const at = folderName(f).toLowerCase().indexOf(q); return at < 0 ? 1e6 : at; };
  return folders.filter((f) => folderName(f).toLowerCase().includes(q) || f.path.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

/** The folders the latest chats worked in, newest first. */
export function recentFolders(folders: readonly WorkspaceFolder[], sessions: readonly Pick<SessionMeta, 'id' | 'updatedAt' | 'workspaceId'>[], computerId: string | null): WorkspaceFolder[] {
  const ids = [...sessions].filter((s) => s.workspaceId && computerIdOf(s.id) === computerId).sort((a, b) => b.updatedAt - a.updatedAt).map((s) => s.workspaceId);
  return [...new Set(ids)].flatMap((id) => folders.find((f) => f.id === id) ?? []);
}

/** How many folders are in each place, the fullest first. */
export function folderPlaces(folders: readonly WorkspaceFolder[]): { path: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const f of folders) counts.set(parentOf(f.path), (counts.get(parentOf(f.path)) ?? 0) + 1);
  return [...counts].map(([path, count]) => ({ path, count })).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
}

/**
 * The chat's folders and every way to change them. Each change shows at once
 * and is written in order, each from the one before it, so several can be made
 * in one visit.
 */
export function useChatFolders(session: Session, { onChange, onSaved }: { onChange: (s: Session | null) => void; onSaved?: (ok: boolean) => void }) {
  const sessionId = session.id;
  // The chat's own profile's folders, on a wall that mixes profiles; on another computer, that computer's.
  const savedHere = useChatSettings((s) => s?.workspaces);
  const computerId = computerIdOf(sessionId);
  const theirs = useStore((s) => (computerId ? s.computerCatalogs?.[computerId]?.workspaces : undefined));
  const saved = computerId ? theirs : savedHere;
  // Older profiles can still hold one folder under two ids; show it once.
  const folders = useMemo(() => uniqueFolders(saved ?? []).folders, [saved]);
  const starred = useChatSettings((s) => s?.defaultWorkspaceIds) ?? NO_DEFAULTS;
  // The store's summary sees edits made elsewhere (the Context Inspector) that the pane's own copy misses.
  const summary = useStore((s) => s.sessions?.find((x) => x.id === sessionId));
  const [pending, setPending] = useState<ChatFolders | null>(null);
  const chat: ChatFolders = pending ?? summary ?? session;
  const latest = useRef(chat);
  latest.current = chat;
  useEffect(() => { setPending(null); }, [sessionId]);
  const reposConnected = hasRepoProvider(useChatSettings((s) => s?.connectors));
  // A chat of a profile that is not the active one only picks among that profile's folders.
  const otherProfile = useContext(ChatProfileContext);
  const otherProfileName = useStore((s) => (otherProfile ? s.settings?.profiles?.find((p) => p.id === otherProfile)?.name : undefined));
  const own = !computerId && !otherProfile;

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const turn = useRef(0);
  const enqueue = (work: () => Promise<Session | null>) => {
    const mine = ++turn.current;
    queue.current = queue.current.then(work)
      .then((s) => { if (s) { onChange(s); onSaved?.(true); } })
      .catch((e) => { useStore.getState().pushToast('error', String(e)); onSaved?.(false); })
      .finally(() => { if (turn.current === mine) setPending(null); });
    return queue.current;
  };
  const apply = (next: (c: ChatFolders) => FolderSelection) => {
    const sel = next(latest.current);
    const shown: ChatFolders = { workspaceId: sel.primary, supportingWorkspaceIds: sel.supporting };
    latest.current = shown;
    setPending(shown);
    void enqueue(() => applyFolderSelection(sessionId, sel));
  };
  const has = (id: string, c: ChatFolders = latest.current) => c.workspaceId === id || !!c.supportingWorkspaceIds?.includes(id);
  const toggle = (id: string) => apply((c) => (has(id, c) ? withExcluded(c, id) : withIncluded(c, id)));
  const sandboxRepos = session.sandboxRepos ?? session.sandbox?.sourceRepos ?? [];
  const sameRepo = (a: Pick<SandboxRepo, 'provider' | 'fullName'>, b: RemoteRepo) => a.provider === b.provider && a.fullName.toLowerCase() === b.fullName.toLowerCase();
  const dropSandboxRepo = (repo: SandboxRepo) => enqueue(() => window.nekko.setSandboxRepos(sessionId, (session.sandboxRepos ?? []).filter((x) => x !== repo)));

  return {
    folders, chat, connected: connectedFolders(folders, chat), starred: own ? starred : NO_DEFAULTS, sandboxRepos, computerId,
    has: (id: string) => has(id, chat),
    toggle,
    makeMain: (id: string) => apply((c) => withPrimary(c, id)),
    noMain: () => apply(withoutPrimary),
    /** Starring in a chat that has not started connects the folder to it too: it is a new chat. */
    star: own ? (id: string) => {
      const starring = !starred.includes(id);
      toggleDefaultFolder(id);
      if (starring && !session.messages.length && !has(id)) toggle(id);
    } : undefined,
    /** Take back the saved access to a folder. Its files stay. */
    revoke: own ? async (id: string) => {
      try {
        await window.nekko.removeWorkspace(id);
        const store = useStore.getState();
        if (store.activeProjectId === id) store.setActiveProject(null);
        await store.refreshSettings();
        await store.refreshSessions();
        const s = await window.nekko.getSession(sessionId);
        if (s) onChange(s);
      } catch (e) { useStore.getState().pushToast('error', String(e)); }
    } : undefined,
    /** `path`: typed, for a folder on another computer. */
    add: otherProfile ? undefined : computerId ? 'path' as const : () => void enqueue(() => addFolderToChat(sessionId, latest.current, 'include')),
    addPath: (path: string) => { if (computerId) void enqueue(() => addRemoteFolderToChat(sessionId, latest.current, computerId, path)); },
    addHint: otherProfile ? tx('To add a folder, switch to {profile}. Folders are kept per profile.', { profile: otherProfileName ?? '' }) : undefined,
    repos: otherProfile ? undefined : computerId || reposConnected ? 'browse' as const : 'connect' as const,
    repoAdded: (repo: RemoteRepo) => {
      const clone = savedClone(folders, repo);
      return (!!clone && has(clone.id, chat)) || sandboxRepos.some((r) => sameRepo(r, repo));
    },
    /** Adds a repository (its row shows the clone's progress), or takes it back out when it is in the chat. */
    toggleRepo: async (repo: RemoteRepo) => {
      const clone = savedClone(computerId ? folders : useStore.getState().settings?.workspaces ?? [], repo);
      if (clone && has(clone.id)) { toggle(clone.id); return; }
      const inSandbox = sandboxRepos.find((r) => sameRepo(r, repo));
      if (inSandbox && !session.sandbox) { await dropSandboxRepo(inSandbox); return; }
      await queue.current;
      const { session: s, path } = await addRepoToChat(sessionId, latest.current, repo);
      if (s) { onChange(s); onSaved?.(true); }
      // A sandbox clone is invisible from here until the sandbox is made: say where it went.
      if (path === SANDBOX_REPO_PLACE) useStore.getState().pushToast('success', tx('Added {repo} to {place}', { repo: repo.fullName, place: path }));
    },
    dropSandboxRepo: !session.sandbox && !computerId ? dropSandboxRepo : undefined,
  };
}
export type Folders = ReturnType<typeof useChatFolders>;

/** What the Folders row of the panel says: the main folder, and how many more. */
export function foldersSummary(f: Pick<Folders, 'connected' | 'chat' | 'sandboxRepos'>): { name: string; more: number } {
  const names = [...f.connected.map(folderName), ...f.sandboxRepos.map((r) => r.fullName)];
  return { name: names[0] ?? tx('None|folders'), more: Math.max(0, names.length - 1) };
}

/** The words of `text`, with the part that was searched for marked. */
function Marked({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  return at < 0 ? <>{text}</> : <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
}

function FolderRow({ f, folder, query = '', place = true, disabled }: { f: Folders; folder: WorkspaceFolder; query?: string; place?: boolean; disabled: boolean }) {
  const name = folderName(folder);
  const on = f.has(folder.id);
  const main = f.chat.workspaceId === folder.id;
  const starred = f.starred.includes(folder.id);
  return <div className="cfg-row cfg-folder" data-folder={folder.id} data-connected={on || undefined}>
    <button type="button" className="cfg-hit" aria-pressed={on} disabled={disabled} title={`${folder.path}\n${on ? tx('Click to remove from this chat') : tx('Click to add to this chat')}`} onClick={() => f.toggle(folder.id)}>
      <span className="cfg-ic">{folder.repo ? <ConnectorIcon kind={folder.repo.provider} size={14} /> : <FolderIcon />}</span>
      <span className="cfg-t" dir="auto"><Marked text={name} query={query} /></span>
      {place && <span className="cfg-s">{parentOf(folder.path)}</span>}
    </button>
    {on && main && f.connected.length > 1 && <span className="cfg-meta text-accent">{tx('main')}</span>}
    {on && !main && <button type="button" className="cfg-b is-quiet" disabled={disabled} aria-label={tx('Make {folder} the main folder', { folder: folder.name })} title={tx("Make this the agent's working directory; the others stay in the chat")} onClick={() => f.makeMain(folder.id)}>{tx('Make main')}</button>}
    {f.revoke && !on && <IconButton className="is-quiet" label={tx('Revoke access to {folder}', { folder: folder.name })} title={tx('Revoke saved folder access, not delete files')} onClick={() => void f.revoke!(folder.id)}><TrashIcon aria-hidden="true" /></IconButton>}
    {f.star && <IconButton className={starred ? 'is-on' : 'is-quiet'} aria-pressed={starred} label={starred ? tx('Stop starting new chats in {folder}', { folder: folder.name }) : tx('Start new chats in {folder}', { folder: folder.name })}
      title={starred ? tx('Default for new chats (click to unset)') : tx('Connect in every new chat')} onClick={() => f.star!(folder.id)}><StarIcon filled={starred} aria-hidden="true" /></IconButton>}
    {on && <IconButton disabled={disabled} label={tx('Remove {repo} from this chat', { repo: name })} title={tx('Remove from this chat')} onClick={() => f.toggle(folder.id)}><CloseIcon aria-hidden="true" /></IconButton>}
  </div>;
}

/** What is in the chat, what was used lately, then everything by where it is; a search looks through all of it. */
export function FoldersPanel({ f, disabled, openDir, onDir, onRepos, onPath }: { f: Folders; disabled: boolean; openDir?: string; onDir: (path: string) => void; onRepos: () => void; onPath: () => void }) {
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [kind, setKind] = useState<Kind>('all');
  const sessions = useStore((s) => s.sessions);
  const mixed = f.folders.some((x) => x.repo) && f.folders.some((x) => !x.repo);
  const ok = (x: WorkspaceFolder) => !mixed || kind === 'all' || (kind === 'repo') === !!x.repo;
  const others = f.folders.filter((x) => ok(x) && !f.has(x.id)).sort(byName);
  const recent = recentFolders(others, sessions ?? [], f.computerId).slice(0, RECENT);
  const q = query.trim();
  const hits = q ? findFolders(f.folders.filter(ok), q) : [];
  const row = (x: WorkspaceFolder) => <FolderRow key={x.id} f={f} folder={x} query={q} disabled={disabled} />;
  return <>
    {f.folders.length > 7 && <Find label={tx('Search {n} folders and repositories', { n: f.folders.length })} value={query} onChange={(v) => { setQuery(v); setShown(PAGE); }} />}
    {mixed && f.folders.length > 7 && <Tiles<Kind> label={tx('Show')} value={kind} onPick={setKind} options={[{ id: 'all', label: tx('All') }, { id: 'folder', label: tx('Folders') }, { id: 'repo', label: tx('Repositories') }]} />}
    {disabled && <p className="cfg-note">{tx('The environment can change once the reply finishes')}</p>}
    {q ? <>
      <p className="cfg-lab is-gap" aria-live="polite">{tx('{n} found', { n: hits.length })}</p>
      {hits.slice(0, shown).map(row)}
      {!hits.length && <p className="cfg-note">{tx('Nothing by that name. Add it below.')}</p>}
      {hits.length > shown && <button type="button" className="cfg-b cfg-more" onClick={() => setShown((n) => n + PAGE)}>{tx('Show {n} more', { n: Math.min(PAGE, hits.length - shown) })}</button>}
    </> : <>
      <p className="cfg-lab is-gap">{tx('In this chat')}</p>
      {f.connected.filter(ok).map(row)}
      {f.sandboxRepos.map((r) => <div key={`${r.provider}:${r.fullName}`} className="cfg-row cfg-folder" data-sandbox-repo data-connected title={tx("{repo} is cloned into this chat's sandbox, not onto this computer", { repo: r.fullName })}>
        <span className="cfg-hit"><span className="cfg-ic"><ConnectorIcon kind={r.provider} size={14} /></span><span className="cfg-t" dir="auto">{r.fullName}</span><span className="cfg-s">{tx('In the sandbox')}</span></span>
        {f.dropSandboxRepo && <IconButton label={tx('Remove {repo} from this chat', { repo: r.fullName })} title={tx('Remove from this chat')} onClick={() => void f.dropSandboxRepo!(r)}><CloseIcon aria-hidden="true" /></IconButton>}
      </div>)}
      {!f.connected.length && !f.sandboxRepos.length && <p className="cfg-note">{tx('None. The chat works without a folder.')}</p>}
      {f.connected.length > 0 && (f.chat.workspaceId
        ? <button type="button" className="cfg-b cfg-more" disabled={disabled} title={tx('Keep the folders as supporting only')} onClick={f.noMain}>{tx('No main folder')}</button>
        : <p className="cfg-note">{tx('No main folder: these are supporting only.')}</p>)}
      {others.length > 0 && others.length <= LISTED && <><p className="cfg-lab is-gap">{tx('Other folders')}</p>{others.map(row)}</>}
      {others.length > LISTED && <>
        {recent.length > 0 && <><p className="cfg-lab is-gap">{tx('Recent')}</p>{recent.map(row)}</>}
        <p className="cfg-lab is-gap">{tx('Everything|folders')}</p>
        {folderPlaces(f.folders.filter(ok)).map(({ path, count }) => <GoRow key={path} icon={<FolderIcon />} label={path} meta={count} open={openDir === path} onOpen={() => onDir(path)} data-folder-place={path} />)}
      </>}
    </>}
    {f.addHint && <p className="cfg-note" data-folder-add-hint>{f.addHint}</p>}
    {(f.add || f.repos) && <div className="cfg-foot">
      {f.add && <button type="button" className="cfg-b" disabled={disabled} onClick={f.add === 'path' ? onPath : f.add} data-add-folder><PlusIcon aria-hidden="true" />{tx('Add folder')}</button>}
      {f.repos && <button type="button" className="cfg-b" disabled={disabled} onClick={f.repos === 'browse' ? onRepos : openConnectorAccounts} data-add-repo={f.repos}>{f.repos === 'browse' ? <PlusIcon aria-hidden="true" /> : <PlugIcon aria-hidden="true" />}{f.repos === 'browse' ? tx('Add repository') : tx('Connect repositories')}</button>}
    </div>}
  </>;
}

/** The folders in one place, by letter. */
export function FolderPlacePanel({ f, path, disabled }: { f: Folders; path: string; disabled: boolean }) {
  const [query, setQuery] = useState('');
  const all = f.folders.filter((x) => parentOf(x.path) === path).sort(byName);
  const q = query.trim();
  const list = q ? all.filter((x) => folderName(x).toLowerCase().includes(q.toLowerCase())) : all;
  const letter = (x?: WorkspaceFolder) => (x ? folderName(x).charAt(0).toUpperCase() : '');
  return <>
    {all.length > 7 && <Find label={tx('Filter {n} in {place}', { n: all.length, place: path })} value={query} onChange={setQuery} />}
    {list.map((x, i) => <React.Fragment key={x.id}>
      {!q && all.length > LISTED && letter(x) !== letter(list[i - 1]) && <p className="cfg-abc">{letter(x)}</p>}
      <FolderRow f={f} folder={x} query={q} place={false} disabled={disabled} />
    </React.Fragment>)}
    {!list.length && <p className="cfg-note">{tx('Nothing by that name.')}</p>}
  </>;
}

/** The connected accounts' repositories, to clone one into the chat. */
export function ReposPanel({ f }: { f: Folders }) {
  return <div className="cfg-repos"><RepoBrowser computerId={f.computerId ?? undefined} onPick={f.toggleRepo} onConnect={openConnectorAccounts} isAdded={f.repoAdded} /></div>;
}

/** A folder on another computer is typed: this one cannot browse it. */
export function FolderPathPanel({ f, onDone }: { f: Folders; onDone: () => void }) {
  const [typed, setTyped] = useState('');
  return <form className="cfg-form" onSubmit={(e) => { e.preventDefault(); if (!typed.trim()) return; f.addPath(typed.trim()); onDone(); }}>
    <label htmlFor="remote-folder-path">{tx('Folder path on that computer')}</label>
    <input id="remote-folder-path" data-remote-folder-path autoFocus className="quiet-field" value={typed} placeholder="/Users/me/project" onChange={(e) => setTyped(e.target.value)} />
    <button type="submit" className="cfg-b" disabled={!typed.trim()}>{tx('Add folder')}</button>
  </form>;
}
