import React, { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computerIdOf, uniqueFolders, type RemoteRepo, type SandboxRepo, type Session, type SessionMeta, type WorkspaceFolder } from '@nekko-agent/shared';
import { CheckIcon, ChevronIcon, CloseIcon, FolderIcon, PlugIcon, PlusIcon, StarIcon, TrashIcon } from '../icons.js';
import { ConnectorIcon } from '../connectorIcons.js';
import { useStore } from '../store.js';
import { toggleDefaultFolder } from '../defaultFolders.js';
import { addFolderToChat, addRemoteFolderToChat, addRepoToChat, applyFolderSelection, hasRepoProvider, withoutPrimary, withPrimary, withExcluded, withIncluded, SANDBOX_REPO_PLACE, type FolderSelection } from '../sessionFolders.js';
import { MiddleTruncate } from './primitives/MiddleTruncate.js';
import { RepoBrowser, savedClone } from './RepoBrowser.js';
import { ChatProfileContext, useChatSettings } from '../chatProfileSettings.js';
import { ADD_REPO_EVENT, OPEN_FOLDER_EVENT } from '../chatOpeners.js';
import { openConnectorAccounts } from './ConnectorAccountsSettings.js';
import { tx, useTexts } from '../texts.js';

type ChatFolders = Pick<SessionMeta, 'workspaceId' | 'supportingWorkspaceIds'>;
type RepoRef = NonNullable<WorkspaceFolder['repo']>;

/** The saved folders wired into the chat, its main one first. */
function connectedFolders(folders: WorkspaceFolder[], chat: ChatFolders | null | undefined): WorkspaceFolder[] {
  const main = folders.find((f) => f.id === chat?.workspaceId);
  return [...(main ? [main] : []), ...folders.filter((f) => f !== main && chat?.supportingWorkspaceIds?.includes(f.id))];
}

const NO_DEFAULTS: string[] = [];

/** What a folder or repository is, in one glyph: its provider's mark, or a folder. */
function FolderMark({ provider }: { provider?: RepoRef['provider'] }) {
  return <span aria-hidden className="grid h-4 w-4 shrink-0 place-items-center">{provider ? <ConnectorIcon kind={provider} size={14} /> : <FolderIcon className="h-4 w-4" />}</span>;
}

/**
 * The Environment menu body (#2404, #5849): what is in the chat first, folders
 * and repositories together with the main one on top; then the folders and the
 * repositories that could join it, each with its add action. Every row toggles
 * in or out of the chat and the menu stays open, so folders and repositories
 * can be mixed in one visit.
 */
export function FolderPickerMenu({ folders, chat, defaults = [], onToggle, onMakeMain, onClear, onAdd, onRemove, onToggleDefault, reposConnected, onAddRepo, onConnectRepos, sandboxRepos = [], onRemoveSandboxRepo, addHint }: {
  folders: WorkspaceFolder[];
  chat: ChatFolders | null;
  /** Starred folders new chats start with. */
  defaults?: string[];
  /** Wire the folder into this chat, or out of it when it is already in. */
  onToggle: (id: string) => void;
  /** Make a folder already in the chat its main folder (the working directory). */
  onMakeMain?: (id: string) => void;
  onClear: () => void;
  /** Without it there is no Add folder (`addHint` says why, if given). */
  onAdd?: () => void;
  /** Without it a folder cannot be revoked from here. */
  onRemove?: (id: string) => void;
  addHint?: string;
  onToggleDefault?: (id: string) => void;
  /** A GitHub or GitLab connector is connected. */
  reposConnected?: boolean;
  /** Browse the connected accounts' repositories. Without it the Repositories section is hidden. */
  onAddRepo?: () => void;
  onConnectRepos?: () => void;
  /** A sandbox chat's repositories that live only in its sandbox (#2561). */
  sandboxRepos?: SandboxRepo[];
  onRemoveSandboxRepo?: (repo: SandboxRepo) => void;
}) {
  const primary = chat?.workspaceId;
  const connected = connectedFolders(folders, chat);
  const count = connected.length + sandboxRepos.length;
  const others = folders.filter((f) => !connected.includes(f));
  const showRepos = !!onAddRepo || !!onConnectRepos;
  const action = 'folder-menu-row text-xs text-accent';

  const folderRow = (f: WorkspaceFolder) => {
    const starred = defaults.includes(f.id);
    const on = connected.includes(f);
    return (
      <div key={f.id} className="folder-menu-row group" data-connected={on || undefined}>
        <button role="menuitemcheckbox" aria-checked={on} title={on ? `${f.path}\n${tx('Click to remove from this chat')}` : `${f.path}\n${tx('Click to add to this chat')}`}
          className="folder-menu-main" onClick={() => onToggle(f.id)}>
          <FolderMark provider={f.repo?.provider} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2 text-xs font-medium">
              <span className={`min-w-0 truncate ${on ? 'text-accent' : 'text-ink'}`} dir="auto">{f.repo?.fullName ?? f.name}</span>
              {count > 1 && primary === f.id && <span className="shrink-0 text-2xs font-normal text-ink-faint">{tx('main')}</span>}
              {!primary && on && <span className="shrink-0 text-2xs font-normal text-ink-faint">{tx('supporting')}</span>}
            </span>
            <span className="flex min-w-0 text-2xs text-ink-faint"><MiddleTruncate text={f.path} tail={24} /></span>
          </span>
          {/* A check at rest; pointed at, the cross says what a click does. */}
          {on && <span aria-hidden className="folder-menu-state"><CheckIcon className="h-3 w-3" /><CloseIcon className="h-3 w-3" /></span>}
        </button>
        {onMakeMain && on && primary !== f.id && <button type="button" aria-label={tx('Make {folder} the main folder', { folder: f.name })} title={tx("Make this the agent's working directory; the others stay in the chat")}
          className="folder-menu-act folder-menu-quiet px-1 text-2xs" onClick={() => onMakeMain(f.id)}>
          {tx('Make main')}
        </button>}
        {onRemove && !on && <button type="button" aria-label={tx('Revoke access to {folder}', { folder: f.name })} title={tx('Revoke saved folder access, not delete files')} className="folder-menu-act folder-menu-quiet" onClick={() => onRemove(f.id)}>
          <TrashIcon className="h-3.5 w-3.5" />
        </button>}
        {onToggleDefault && (
          <button type="button" aria-pressed={starred} aria-label={starred ? tx('Stop starting new chats in {folder}', { folder: f.name }) : tx('Start new chats in {folder}', { folder: f.name })}
            title={starred ? tx('Default for new chats (click to unset)') : tx('Set as default for new chats')}
            className={`folder-menu-act ${starred ? 'text-accent' : ''}`} onClick={() => onToggleDefault(f.id)}>
            <StarIcon className="h-3.5 w-3.5" filled={starred} />
          </button>
        )}
      </div>
    );
  };
  // Clearing the primary keeps every folder as supporting (#2403), so with
  // folders in the chat the row says that instead of "No folder".
  const none = (
    <button role="menuitemradio" aria-checked={!primary} className="folder-menu-row flex-col !items-start !justify-center !gap-0 px-2" onClick={onClear}>
      <span className={`text-xs font-medium ${!primary ? 'text-accent' : 'text-ink'}`}>{connected.length ? tx('No main folder') : tx('No folder')}</span>
      <span className="text-2xs text-ink-faint">{connected.length ? tx('Keep the folders as supporting only') : tx('No working directory')}</span>
    </button>
  );

  return <div className="folder-menu">
    <div role="group" aria-label={tx('In this chat')}>
      <p className="quiet-group-label-dense" role="presentation">{tx('In this chat')}{count > 0 && <span className="font-normal text-ink-faint"> {count}</span>}</p>
      {connected.map(folderRow)}
      {sandboxRepos.map((r) => (
        <div key={`${r.provider}:${r.fullName}`} className="folder-menu-row" data-sandbox-repo data-connected>
          <span className="folder-menu-main" title={tx("{repo} is cloned into this chat's sandbox, not onto this computer", { repo: r.fullName })}>
            <FolderMark provider={r.provider} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-accent" dir="auto">{r.fullName}</span>
              <span className="block text-2xs text-ink-faint">{tx('In the sandbox')}</span>
            </span>
          </span>
          {onRemoveSandboxRepo && <button type="button" aria-label={tx('Remove {repo} from this chat', { repo: r.fullName })} title={tx('Remove from this chat')} className="folder-menu-act" onClick={() => onRemoveSandboxRepo(r)}>
            <CloseIcon className="h-3 w-3" />
          </button>}
        </div>
      ))}
      {!connected.length && none}
    </div>

    <div role="group" aria-label={tx('Folders')}>
      <p className="quiet-group-label-dense" role="presentation">{tx('Folders')}</p>
      {others.filter((f) => !showRepos || !f.repo).map(folderRow)}
      {onAdd
        ? <button role="menuitem" className={`${action} px-2`} onClick={onAdd}>
            <PlusIcon className="h-3.5 w-3.5" /> {tx('Add folder…')}
          </button>
        : addHint && <p className="px-2 py-1 text-2xs text-ink-faint" data-folder-add-hint>{addHint}</p>}
    </div>

    {showRepos && <div role="group" aria-label={tx('Repositories')}>
      <p className="quiet-group-label-dense" role="presentation">{tx('Repositories')}</p>
      {others.filter((f) => f.repo).map(folderRow)}
      {reposConnected && onAddRepo
        ? <button role="menuitem" className={`${action} px-2`} onClick={onAddRepo}><PlusIcon className="h-3.5 w-3.5" /> {tx('Add repository…')}</button>
        : <button role="menuitem" className={`${action} px-2`} onClick={onConnectRepos} title={tx('Connect GitHub or GitLab in Connectors')}><PlugIcon className="h-3.5 w-3.5" /> {tx('Connect repositories')}</button>}
    </div>}

    {onToggleDefault && folders.length > 0 && <p className="px-2 text-2xs text-ink-faint">{tx('Starred ones are connected in every new chat.')}</p>}
    {connected.length > 0 && <div className="border-t border-line pt-1">{none}</div>}
  </div>;
}

/** Most connected folders the Configurations panel names before it says how many more. */
const SHOWN = 4;

/** The chat's folders and repositories by name, each with a way out of the chat (#5849). */
export function ConnectedFolders({ folders, main, onRemove }: { folders: WorkspaceFolder[]; main?: string; onRemove?: (id: string) => void }) {
  return <ul className="connected-folders" aria-label={tx('Folders and repositories in this chat')}>
    {folders.slice(0, SHOWN).map((f) => (
      <li key={f.id} title={f.path}>
        <FolderMark provider={f.repo?.provider} />
        <span className="min-w-0 truncate text-ink" dir="auto">{f.repo?.fullName ?? f.name}</span>
        {folders.length > 1 && f.id === main && <span className="shrink-0 text-2xs text-ink-faint">{tx('main')}</span>}
        {onRemove && <button type="button" aria-label={tx('Remove {repo} from this chat', { repo: f.repo?.fullName ?? f.name })} title={tx('Remove from this chat')} onClick={() => onRemove(f.id)}><CloseIcon className="h-3 w-3" /></button>}
      </li>
    ))}
    {folders.length > SHOWN && <li className="text-2xs text-ink-faint">{tx('and {n} more', { n: folders.length - SHOWN })}</li>}
  </ul>;
}

/**
 * The chat's primary folder, picked from the composer's bottom strip. Picking
 * another folder keeps the old primary as supporting, as the Context
 * Inspector's Folders section does.
 */
export function FolderPicker({ sessionId, session, disabled, onChange, selectedSummary = false, inModePanel = false, initiallyOpen = false }: {
  /** Opened from outside: on the folder list, or straight on the repositories. */
  initiallyOpen?: boolean | 'repos';
  sessionId: string;
  selectedSummary?: boolean;
  /** Shown inside the Mode panel: its menu counts as part of the panel, so a click there keeps the panel open. */
  inModePanel?: boolean;
  session: Session | null;
  disabled?: boolean;
  onChange: (session: Session) => void;
}) {
  useTexts();
  // Older profiles can still hold one folder under two ids; show it once.
  // The chat's own profile's folders, on a wall that mixes profiles.
  const savedHere = useChatSettings((s) => s?.workspaces);
  // A chat on another computer picks among that computer's folders, not this one's.
  const computerId = computerIdOf(sessionId);
  const theirs = useStore((s) => (computerId ? s.computerCatalogs[computerId]?.workspaces : undefined));
  const saved = computerId ? theirs : savedHere;
  const folders = useMemo(() => uniqueFolders(saved ?? []).folders, [saved]);
  const defaults = useChatSettings((s) => s?.defaultWorkspaceIds) ?? NO_DEFAULTS;
  // The store's summary sees Context Inspector edits the pane's own copy misses.
  const summary = useStore((s) => s.sessions.find((x) => x.id === sessionId));
  // A toggle shows at once; the daemon's answer replaces it when it lands.
  const [pending, setPending] = useState<ChatFolders | null>(null);
  const chat: ChatFolders | null = pending ?? summary ?? session;
  const latest = useRef(chat);
  latest.current = chat;
  useEffect(() => { setPending(null); }, [sessionId]);
  const primary = folders.find((f) => f.id === chat?.workspaceId);
  const selected = connectedFolders(folders, chat);
  const names = selected.map((f) => f.name).join(', ');
  // With no primary the chat may still have supporting folders: name them as such,
  // so clearing the primary visibly changes the button (#2403). First, since the label truncates.
  const environment = primary ? names : names && `Supporting: ${names}`;
  // In Configurations the folders are listed above the button, which then only changes them.
  const listed = inModePanel && selected.length > 0;
  const label = listed ? tx('Add or change') : primary && !selectedSummary ? primary.name : environment || tx('No folder');

  const reposConnected = hasRepoProvider(useChatSettings((s) => s?.connectors));
  // A chat of a profile that is not the active one: folders are added and
  // removed in its own profile, so from here it only picks among them.
  const otherProfile = useContext(ChatProfileContext);
  const otherProfileName = useStore((s) => (otherProfile ? s.settings?.profiles?.find((p) => p.id === otherProfile)?.name : undefined));
  const [open, setOpen] = useState(!!initiallyOpen && !disabled);
  // 'repos': the menu shows the connected accounts' repositories to clone.
  const [mode, setMode] = useState<'list' | 'repos' | 'path'>(initiallyOpen === 'repos' && !otherProfile ? 'repos' : 'list');
  const [typed, setTyped] = useState('');
  const [position, setPosition] = useState<React.CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // The Mode panel closes on a click outside anything marked as its own.
  const panelMark = inModePanel ? { 'data-mode-panel': '' } : {};

  // Portalled and placed like the Mode menu, to escape the composer's clipping.
  // One layer above the panel (z 100): opened together, the panel would be painted over it.
  useLayoutEffect(() => {
    if (!open) return;
    let last = '';
    const place = (e?: Event) => {
      // Scrolling the menu's own list never moves its anchor: skip the
      // re-render every scroll frame would otherwise cost.
      if (e?.target instanceof Node && menu.current?.contains(e.target)) return;
      const anchor = button.current?.getBoundingClientRect();
      if (!anchor) return;
      const above = Math.max(0, anchor.top - 16);
      const below = Math.max(0, window.innerHeight - anchor.bottom - 16);
      const width = Math.min(320, window.innerWidth - 16);
      const next: React.CSSProperties = {
        width, left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)),
        maxHeight: Math.max(above, below),
        ...(above >= below ? { bottom: window.innerHeight - anchor.top + 8 } : { top: anchor.bottom + 8 }),
      };
      const key = JSON.stringify(next);
      if (key !== last) { last = key; setPosition(next); }
    };
    place();
    // Opened together with the panel it sits in, the button has no place yet: follow it until it settles.
    let frames = 0;
    let frame = requestAnimationFrame(function settle() {
      place();
      if (++frames < 20) frame = requestAnimationFrame(settle);
    });
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!button.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus({ preventScroll: true }); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { if (!open) setMode('list'); }, [open]);

  // The composer's + menu (and anything else) can open the repository list.
  useEffect(() => {
    const show = (e: Event) => {
      if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sessionId || disabled || otherProfile) return;
      setMode('repos');
      setOpen(true);
    };
    // The status bar's folder item opens the folder list itself.
    const showList = (e: Event) => {
      if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sessionId || disabled) return;
      setMode('list');
      setOpen(true);
    };
    window.addEventListener(ADD_REPO_EVENT, show);
    window.addEventListener(OPEN_FOLDER_EVENT, showList);
    return () => { window.removeEventListener(ADD_REPO_EVENT, show); window.removeEventListener(OPEN_FOLDER_EVENT, showList); };
  }, [sessionId, disabled, otherProfile]);
  // Every change keeps the menu open so folders and repositories can be
  // toggled in one visit. Changes run in order, each from the one before it.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const turn = useRef(0);
  const report = (e: unknown) => useStore.getState().pushToast('error', String(e));
  const enqueue = (work: () => Promise<Session | null>) => {
    const mine = ++turn.current;
    queue.current = queue.current
      .then(work)
      .then((s) => { if (s) onChange(s); })
      .catch(report)
      .finally(() => { if (turn.current === mine) setPending(null); });
    return queue.current;
  };
  const apply = (next: (c: ChatFolders | null) => FolderSelection) => {
    const sel = next(latest.current);
    const shown: ChatFolders = { workspaceId: sel.primary, supportingWorkspaceIds: sel.supporting };
    latest.current = shown;
    setPending(shown);
    void enqueue(() => applyFolderSelection(sessionId, sel));
  };
  const inChat = (id: string, c = latest.current) => c?.workspaceId === id || !!c?.supportingWorkspaceIds?.includes(id);
  const toggle = (id: string) => apply((c) => inChat(id, c) ? withExcluded(c, id) : withIncluded(c, id));
  // Starring in a chat that has not started connects the folder to it too: it is a new chat.
  const star = (id: string) => {
    const starring = !defaults.includes(id);
    toggleDefaultFolder(id);
    if (starring && session && !session.messages.length && !inChat(id)) toggle(id);
  };
  const makeMain = (id: string) => apply((c) => withPrimary(c, id));
  const clear = () => { if (latest.current?.workspaceId) apply(withoutPrimary); else useStore.getState().setActiveProject(null); };
  const add = () => { void enqueue(() => addFolderToChat(sessionId, latest.current, 'include')); };
  const addTyped = () => {
    const path = typed.trim();
    if (!path || !computerId) return;
    setTyped('');
    setMode('list');
    void enqueue(() => addRemoteFolderToChat(sessionId, latest.current, computerId, path));
  };
  const connectRepos = () => { setOpen(false); openConnectorAccounts(); };

  const sandboxRepos = session?.sandboxRepos ?? session?.sandbox?.sourceRepos ?? [];
  const repoAdded = (repo: RemoteRepo) => {
    const clone = savedClone(folders, repo);
    return (!!clone && inChat(clone.id, chat)) || sandboxRepos.some((r) => r.provider === repo.provider && r.fullName.toLowerCase() === repo.fullName.toLowerCase());
  };
  // Tapping a repository adds it (the row shows the clone's progress), or
  // takes it back out when it is already in the chat. The menu stays open.
  const toggleRepo = async (repo: RemoteRepo) => {
    const clone = savedClone(computerId ? folders : useStore.getState().settings?.workspaces ?? [], repo);
    if (clone && inChat(clone.id)) { toggle(clone.id); return; }
    const inSandbox = sandboxRepos.find((r) => r.provider === repo.provider && r.fullName.toLowerCase() === repo.fullName.toLowerCase());
    if (inSandbox && session && !session.sandbox) {
      await enqueue(() => window.nekko.setSandboxRepos(sessionId, (session.sandboxRepos ?? []).filter((x) => x !== inSandbox)));
      return;
    }
    await queue.current;
    const { session: s, path } = await addRepoToChat(sessionId, latest.current, repo);
    if (s) onChange(s);
    // A sandbox clone is invisible from here until the sandbox is made: say where it went.
    if (path === SANDBOX_REPO_PLACE) useStore.getState().pushToast('success', tx('Added {repo} to {place}', { repo: repo.fullName, place: path }));
  };

  // Revoking one folder is housekeeping inside the list, not a choice that
  // ends the menu: it stays open so several can be cleared in a row.
  const remove = (id: string) => {
    void (async () => {
      await window.nekko.removeWorkspace(id);
      if (useStore.getState().activeProjectId === id) useStore.getState().setActiveProject(null);
      await useStore.getState().refreshSettings();
      await useStore.getState().refreshSessions();
      const s = await window.nekko.getSession(sessionId);
      if (s) onChange(s);
    })().catch((e) => useStore.getState().pushToast('error', String(e)));
  };

  return (
    <div className="relative min-w-0 shrink">
      {listed && <ConnectedFolders folders={selected} main={primary?.id} onRemove={disabled ? undefined : toggle} />}
      <button
        ref={button}
        type="button"
        className="ctl-menu lifted-chip max-w-[220px]"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={selectedSummary ? `${tx('Environment')}: ${environment || tx('none')}` : `${tx('Primary folder')}: ${primary?.name ?? tx('none')}`}
        title={selectedSummary && selected.length ? `${selected.map((f) => f.path).join('\n')}${disabled ? '\nThe environment can change once the reply finishes' : ''}` : disabled ? tx('The environment can change once the reply finishes') : primary?.path ?? tx('Choose the folders and repositories this agent works in')}
      >
        {!listed && <FolderIcon className="h-3.5 w-3.5 shrink-0" />}
        <span className="folder-summary-label truncate">{label}</span>
        <span className="ctl-caret">▾</span>
      </button>
      {open && createPortal(
        mode === 'repos'
          ? <div ref={menu} {...panelMark} style={position} className="card fixed z-[101] flex flex-col overflow-hidden p-2 shadow-(--shadow-float)" role="dialog" aria-label={tx('Add a repository')}>
              <button type="button" className="mb-1 flex items-center gap-1 self-start rounded-lg px-2 py-1 text-left text-xs text-ink-faint hover:bg-surface-2 hover:text-ink" onClick={() => setMode('list')}>
                <ChevronIcon className="h-3.5 w-3.5 rotate-180" /> {tx('Environment')}
              </button>
              <RepoBrowser computerId={computerId ?? undefined} onPick={toggleRepo} onConnect={connectRepos} isAdded={repoAdded} />
            </div>
          : mode === 'path'
          ? <div ref={menu} {...panelMark} style={position} className="card fixed z-[101] flex flex-col gap-2 p-2 shadow-(--shadow-float)" role="dialog" aria-label={tx('Add a folder on that computer')}>
              <button type="button" className="flex items-center gap-1 self-start rounded-lg px-2 py-1 text-left text-xs text-ink-faint hover:bg-surface-2 hover:text-ink" onClick={() => setMode('list')}>
                <ChevronIcon className="h-3.5 w-3.5 rotate-180" /> {tx('Environment')}
              </button>
              <form className="flex flex-col gap-2 px-2 pb-1" onSubmit={(e) => { e.preventDefault(); addTyped(); }}>
                <label className="text-2xs text-ink-faint" htmlFor="remote-folder-path">{tx('Folder path on that computer')}</label>
                <input id="remote-folder-path" data-remote-folder-path autoFocus className="quiet-field text-xs" value={typed} placeholder={'/Users/me/project'} onChange={(e) => setTyped(e.target.value)} />
                <button type="submit" className="self-start rounded-lg px-2 py-1 text-xs text-accent hover:bg-surface-2 disabled:opacity-45" disabled={!typed.trim()}>{tx('Add folder')}</button>
              </form>
            </div>
          : <div ref={menu} {...panelMark} style={position} className="card fixed z-[101] overflow-y-auto p-2 shadow-(--shadow-float)" role="menu" aria-label={tx('Environment')}>
              <FolderPickerMenu folders={folders} chat={chat} defaults={computerId ? NO_DEFAULTS : defaults} onToggle={toggle} onMakeMain={makeMain} onClear={clear}
                {...(computerId
                  ? { onAdd: () => setMode('path'), reposConnected: true, onAddRepo: () => setMode('repos') }
                  : otherProfile
                  ? { addHint: tx('To add a folder, switch to {profile}. Folders are kept per profile.', { profile: otherProfileName ?? '' }) }
                  : { onAdd: add, onRemove: remove, onToggleDefault: star, reposConnected, onAddRepo: () => setMode('repos'), onConnectRepos: connectRepos })}
                sandboxRepos={sandboxRepos}
                onRemoveSandboxRepo={session && !session.sandbox && !computerId ? (r) => { void enqueue(() => window.nekko.setSandboxRepos(sessionId, (session.sandboxRepos ?? []).filter((x) => x !== r))); } : undefined} />
            </div>, document.body,
      )}
    </div>
  );
}
