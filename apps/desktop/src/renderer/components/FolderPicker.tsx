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
import { OPEN_FOLDER_EVENT } from '../chatOpeners.js';
import { openConnectorAccounts } from './ConnectorAccountsSettings.js';
import { tx, useTexts } from '../texts.js';

type ChatFolders = Pick<SessionMeta, 'workspaceId' | 'supportingWorkspaceIds'>;
const NO_DEFAULTS: string[] = [];

/** The menu's section headings. */
function Heading({ children }: { children: React.ReactNode }) {
  return <div role="presentation" className="px-3 pb-0.5 pt-1.5 text-2xs font-medium uppercase tracking-wide text-ink-faint">{children}</div>;
}

/**
 * The Environment menu body (#2404): the chat's local folders, then its
 * repositories from a git provider, each with an add action (or "Connect
 * repositories" when no provider is connected), then "No folder". Every row
 * toggles in or out of the chat and the menu stays open, so folders and
 * repositories can be mixed in one visit.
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
  const supporting = new Set(chat?.supportingWorkspaceIds ?? []);
  const hasFolders = !!primary || folders.some((f) => supporting.has(f.id));
  const inChat = (id: string) => primary === id || supporting.has(id);
  const several = folders.filter((f) => inChat(f.id)).length > 1;
  // min-w-0 flex-1: a long name or path shrinks the row instead of pushing
  // the revoke button out of the menu.
  const row = 'flex min-w-0 flex-1 flex-col rounded-lg px-3 py-1 text-left hover:bg-surface-2';
  const action = 'flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs text-accent hover:bg-surface-2';
  const local = folders.filter((f) => !f.repo);
  const repos = folders.filter((f) => f.repo);
  const showRepos = !!onAddRepo || !!onConnectRepos;

  const folderRow = (f: WorkspaceFolder) => {
      const starred = defaults.includes(f.id);
      return (
      <div key={f.id} className="group flex items-center">
        {onToggleDefault && (
          <button type="button" aria-pressed={starred} aria-label={starred ? tx('Stop starting new chats in {folder}', { folder: f.name }) : tx('Start new chats in {folder}', { folder: f.name })}
            title={starred ? tx('Default for new chats (click to unset)') : tx('Set as default for new chats')}
            className={`shrink-0 rounded p-2 hover:bg-surface-2 ${starred ? 'text-accent' : 'text-ink-faint hover:text-ink'}`} onClick={() => onToggleDefault(f.id)}>
            <StarIcon className="h-3.5 w-3.5" filled={starred} />
          </button>
        )}
        <button role="menuitemcheckbox" aria-checked={inChat(f.id)} title={inChat(f.id) ? `${f.path}\n${tx('Click to remove from this chat')}` : `${f.path}\n${tx('Click to add to this chat')}`}
          className={`${row} ${inChat(f.id) ? 'text-accent' : ''}`} onClick={() => onToggle(f.id)}>
          <span className="flex min-w-0 items-center gap-2 text-xs font-medium">
            <span aria-hidden className={`shrink-0 ${inChat(f.id) ? '' : 'invisible'}`}><CheckIcon className="block h-3 w-3" /></span>
            {f.repo && <span className="shrink-0"><ConnectorIcon kind={f.repo.provider} size={12} /></span>}
            <span className="min-w-0 truncate" dir="auto">{f.repo?.fullName ?? f.name}</span>
            {several && primary === f.id && <span className="shrink-0 text-2xs font-normal text-ink-faint">{tx('main')}</span>}
            {!primary && supporting.has(f.id) && <span className="shrink-0 text-2xs font-normal text-ink-faint">{tx('supporting')}</span>}
          </span>
          <MiddleTruncate text={f.path} tail={24} className="pl-5 text-2xs text-ink-faint" />
        </button>
        {onMakeMain && supporting.has(f.id) && primary !== f.id && <button type="button" aria-label={tx('Make {folder} the main folder', { folder: f.name })} title={tx("Make this the agent's working directory; the others stay in the chat")}
          className="hidden shrink-0 rounded px-2 py-1 text-2xs text-ink-faint hover:bg-surface-2 hover:text-ink group-focus-within:inline-flex group-hover:inline-flex" onClick={() => onMakeMain(f.id)}>
          {tx('Make main')}
        </button>}
        {onRemove && <button type="button" aria-label={tx('Revoke access to {folder}', { folder: f.name })} title={tx('Revoke saved folder access, not delete files')} className="shrink-0 rounded p-2 text-ink-faint hover:bg-surface-2 hover:text-ink" onClick={() => onRemove(f.id)}>
          <TrashIcon className="h-3.5 w-3.5" />
        </button>}
      </div>
      );
  };

  return <>
    {showRepos && <Heading>{tx('Folders')}</Heading>}
    {(showRepos ? local : folders).map(folderRow)}
    {onAdd
      ? <button role="menuitem" className={action} onClick={onAdd}>
          <PlusIcon className="h-3.5 w-3.5" /> {tx('Add folder…')}
        </button>
      : addHint && <p className="px-3 py-1 text-2xs text-ink-faint" data-folder-add-hint>{addHint}</p>}

    {showRepos && <>
      <div className="mt-1 border-t border-line pt-1" role="presentation" />
      <Heading>{tx('Repositories')}</Heading>
      {repos.map(folderRow)}
      {sandboxRepos.map((r) => (
        <div key={`${r.provider}:${r.fullName}`} className="flex items-center" data-sandbox-repo>
          {/* Lines up with the folders' star column; a sandbox repository is never a default. */}
          {onToggleDefault && <span aria-hidden className="shrink-0 p-2"><span className="block h-3.5 w-3.5" /></span>}
          <span className={`${row} hover:bg-transparent`} title={tx("{repo} is cloned into this chat's sandbox, not onto this computer", { repo: r.fullName })}>
            <span className="flex min-w-0 items-center gap-2 text-xs font-medium">
              <span className="shrink-0"><ConnectorIcon kind={r.provider} size={12} /></span>
              <span className="min-w-0 truncate" dir="auto">{r.fullName}</span>
            </span>
            <span className="text-2xs text-ink-faint">{tx('In the sandbox')}</span>
          </span>
          {onRemoveSandboxRepo && <button type="button" aria-label={tx('Remove {repo} from this chat', { repo: r.fullName })} title={tx('Remove from this chat')} className="shrink-0 rounded p-2 text-ink-faint hover:bg-surface-2 hover:text-ink" onClick={() => onRemoveSandboxRepo(r)}>
            <CloseIcon className="h-3.5 w-3.5" />
          </button>}
        </div>
      ))}
      {reposConnected && onAddRepo
        ? <button role="menuitem" className={action} onClick={onAddRepo}><PlusIcon className="h-3.5 w-3.5" /> {tx('Add repository…')}</button>
        : <button role="menuitem" className={action} onClick={onConnectRepos} title={tx('Connect GitHub or GitLab in Connectors')}><PlugIcon className="h-3.5 w-3.5" /> {tx('Connect repositories')}</button>}
    </>}

    <div className="mt-1 border-t border-line pt-1">
      {/* Clearing the primary keeps every folder as supporting (#2403), so with
          folders in the chat the row says that instead of "No folder". */}
      <button role="menuitemradio" aria-checked={!primary} className={`${row} ${!primary ? 'text-accent' : ''}`} onClick={onClear}>
        <span className="text-xs font-medium">{hasFolders ? tx('No main folder') : tx('No folder')}</span>
        <span className="text-2xs text-ink-faint">{hasFolders ? tx('Keep the folders as supporting only') : tx('No working directory')}</span>
      </button>
    </div>
  </>;
}

/** Ask the composer's Environment menu to open on its repository list. */
export const ADD_REPO_EVENT = 'nekko:environment-add-repo';
export function openRepoBrowser(sessionId: string) {
  window.dispatchEvent(new CustomEvent(ADD_REPO_EVENT, { detail: { sessionId } }));
}

/**
 * The chat's primary folder, picked from the composer's bottom strip. Picking
 * another folder keeps the old primary as supporting, as the Context
 * Inspector's Folders section does.
 */
export function FolderPicker({ sessionId, session, disabled, onChange, selectedSummary = false, inModePanel = false, initiallyOpen = false }: {
  initiallyOpen?: boolean;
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
  const selected = [primary, ...folders.filter((f) => f.id !== primary?.id && chat?.supportingWorkspaceIds?.includes(f.id))].filter((f): f is WorkspaceFolder => !!f);
  const names = selected.map((f) => f.name).join(', ');
  // With no primary the chat may still have supporting folders: name them as such,
  // so clearing the primary visibly changes the button (#2403). First, since the label truncates.
  const environment = primary ? names : names && `Supporting: ${names}`;
  const label = primary && !selectedSummary ? primary.name : environment || tx('No folder');

  const reposConnected = hasRepoProvider(useChatSettings((s) => s?.connectors));
  // A chat of a profile that is not the active one: folders are added and
  // removed in its own profile, so from here it only picks among them.
  const otherProfile = useContext(ChatProfileContext);
  const otherProfileName = useStore((s) => (otherProfile ? s.settings?.profiles?.find((p) => p.id === otherProfile)?.name : undefined));
  const [open, setOpen] = useState(initiallyOpen && !disabled);
  // 'repos': the menu shows the connected accounts' repositories to clone.
  const [mode, setMode] = useState<'list' | 'repos' | 'path'>('list');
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
      if (e && menu.current?.contains(e.target as Node)) return;
      const anchor = button.current?.getBoundingClientRect();
      if (!anchor) return;
      const above = Math.max(0, anchor.top - 16);
      const below = Math.max(0, window.innerHeight - anchor.bottom - 16);
      const width = Math.min(300, window.innerWidth - 16);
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
    const clone = savedClone(useStore.getState().settings?.workspaces ?? [], repo);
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
        <FolderIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="folder-summary-label truncate">{label}</span>
        <span className="ctl-caret">▾</span>
      </button>
      {open && createPortal(
        mode === 'repos'
          ? <div ref={menu} {...panelMark} style={position} className="card fixed z-[101] flex flex-col overflow-hidden p-2 shadow-(--shadow-float)" role="dialog" aria-label={tx('Add a repository')}>
              <button type="button" className="mb-1 flex items-center gap-1 self-start rounded-lg px-2 py-1 text-left text-xs text-ink-faint hover:bg-surface-2 hover:text-ink" onClick={() => setMode('list')}>
                <ChevronIcon className="h-3.5 w-3.5 rotate-180" /> {tx('Environment')}
              </button>
              <RepoBrowser onPick={toggleRepo} onConnect={connectRepos} isAdded={repoAdded} />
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
                  ? { onAdd: () => setMode('path') }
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
