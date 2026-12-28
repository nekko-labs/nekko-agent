import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import type { SessionSummary } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { chatFiles, keepChatFiles, libraryMemory, untilNextLook } from '../libraryIndex.js';
import { hasAppChrome } from '../chrome.js';
import { prefersReducedMotion } from '../displays.js';
import { FilePane } from '../components/FilePane.js';
import { HairlineSkeleton } from '../components/HairlineSkeleton.js';
import { LibraryArtwork, LibraryIntro, libraryIntroSeen, dismissLibraryIntro } from '../components/LibraryIntro.js';
import { SlideToggle, type SlideOption } from '../components/library/SlideToggle.js';
import { LibraryFileThumbnail } from '../components/library/LibraryFileThumbnail.js';
import { DesignCanvas } from '../components/library/DesignCanvas.js';
import { ShareViewers, useViewing } from '../components/ShareViewers.js';
import { ArtifactMenu, CopyLinkButton, ShareButton } from '../components/ArtifactLinkMenu.js';
import { TilePreview } from '../components/library/TilePreview.js';
import { LibrarySyncGlyph, LibrarySyncSummary, useLibrarySync } from '../components/library/LibrarySync.js';
import { fileComputer, fileSync, groupByComputer, remoteEntries } from '../components/library/librarySyncState.js';
import {
  LIBRARY_LAYOUTS, PREVIEW_LIMIT, loadCollapsedKinds, loadLibraryGroupBy, loadLibraryLayout, loadLibraryShowComputer, orderForProfile,
  saveCollapsedKinds, saveLibraryGroupBy, saveLibraryLayout, saveLibraryShowComputer,
  type LibraryGroupBy, type LibraryLayout,
} from '../components/library/libraryPrefs.js';
import { thisComputerName } from '../components/ComputerChip.js';
import { SharedFileLoader } from '../components/library/SharedFileLoader.js';
import { LOOK_EVERY_MS, SHARED_WITH_YOU, checkSharedCopy, copyNote, recordSharedCheck, sharedEntries } from '../components/library/sharedCopies.js';
import { canEditCopy, keepSharedEdit, onSharedEditSent, sendSharedEditSoon, syncSharedEdit } from '../sharedEdit.js';
import type { CopyCheck } from '../sharedLinkOpen.js';
import { shareArrived, shareLink } from '../shareService.js';
import { ChevronDownIcon, ChevronIcon, ExternalIcon, PanelLeftIcon } from '../icons.js';
import {
  artifactCandidates, folderDesigns, groupArtifacts, groupDesignVersions, helperCandidates, libraryEntryFor, mergeArtifacts, movedPaths, presentPaths, readProjectDesignFolders, relocate, withFolderDesigns,
  type ArtifactEntry, type ArtifactKind,
} from '../artifactsIndex.js';
import { tx, useTexts, msg } from '../texts.js';

const when = (at: number) => {
  const d = new Date(at);
  return at <= 0 || Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
/**
 * Where a file came from: its chat, the project for a design found in its designs folder, or
 * another computer. With its computer named already (on the line, or as the group's heading),
 * another computer's file names the chat it came from there instead.
 */
const cameFrom = (e: ArtifactEntry, computerNamed = false) => (e.source === 'shared' ? tx(SHARED_WITH_YOU) : e.source === 'cloud'
  ? computerNamed ? e.sessionTitle || tx('Synced file') : tx('From {device}', { device: `${e.device}` })
  : e.sessionId ? e.sessionTitle : tx('{name} designs folder', { name: e.sessionTitle }));
/** The file's computer, when files from more than one are listed and the line names it (#3144). */
const computerName = (e: ArtifactEntry) => fileComputer(e) ?? thisComputerName();
const fromAndWhen = (e: ArtifactEntry, computer: boolean, computerNamed: boolean) =>
  [computer && computerName(e), cameFrom(e, computerNamed), when(e.at), e.versions && tx('{n} versions', { n: e.versions.length })].filter(Boolean).join(' · ');
/** A design the canvas can show: an HTML page. Images and the rest open in the file pane. */
const isHtml = (path: string) => /\.html?$/i.test(path);
const extOf = (filename: string) => (filename.includes('.') ? filename.split('.').pop() ?? '' : '');

/** A group on screen: one kind, or one computer's files when Library groups by computer (#3144). */
type ViewGroup = { id: string; label: string; items: ArtifactEntry[]; kind?: ArtifactKind };
const SIDEBAR_PAGE = 12;
type Show = 'all' | ArtifactKind;

/**
 * Run a Library change as a view transition: tiles glide from their old place
 * and size to the new one, and the list widens or narrows. `listChanges` says
 * whether the list's own picture changes (its width or its rows), which plays
 * it as a panel sweeping to its new width rather than a crossfade. Instant when
 * the OS asks for less motion or the browser has no view transitions.
 */
let transitions = 0;
function transition(update: () => void, listChanges: boolean) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (!doc.startViewTransition || prefersReducedMotion()) { update(); return; }
  const root = document.documentElement;
  const done = () => { if (--transitions === 0) { delete root.dataset.libraryTransition; nameMovers(false); } };
  transitions++;
  root.dataset.libraryTransition = listChanges ? 'list' : 'grid';
  nameMovers(true);
  try {
    doc.startViewTransition(() => { flushSync(update); nameMovers(true); }).finished.finally(done);
  } catch {
    done();
    update();
  }
}

/**
 * Give the canvas's on-screen previews, labels and group headings their
 * transition names, so each glides as its own layer. Off-screen ones stay
 * unnamed: every name costs a snapshot. Cleared once the transition ends.
 */
function nameMovers(on: boolean) {
  const view = document.querySelector('[data-library-canvas]')?.getBoundingClientRect();
  for (const el of document.querySelectorAll<HTMLElement>('[data-library-mover]')) {
    const r = el.getBoundingClientRect();
    const named = on && !!view && r.width > 0 && r.bottom > view.top - 80 && r.top < view.bottom + 80;
    el.style.setProperty('view-transition-name', named ? el.dataset.libraryMover! : '');
    el.style.setProperty('view-transition-class', named ? el.dataset.libraryMoverClass! : '');
  }
}

const LAYOUT_ICONS: Record<LibraryLayout, React.ReactNode> = {
  list: <path d="M3 4h10M3 8h10M3 12h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  small: <g fill="currentColor">{[2, 6.4, 10.8].flatMap((y) => [2, 6.4, 10.8].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="3.2" height="3.2" rx=".8" />))}</g>,
  large: <g fill="currentColor">{[2, 8.6].flatMap((y) => [2, 8.6].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="5.4" height="5.4" rx="1.2" />))}</g>,
  cards: <><rect x="2" y="2.5" width="12" height="11" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M2 9h12M4.5 11.2h5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></>,
};
const GROUP_BY_OPTIONS: ReadonlyArray<SlideOption<LibraryGroupBy>> = [
  { id: 'kind', label: msg('Group by kind'), content: msg('Kind') },
  { id: 'computer', label: msg('Group by computer'), content: msg('Computer') },
];
/** A design shows on its canvas or as the file itself (source, viewport sizes). */
const VIEW_AS_OPTIONS: ReadonlyArray<SlideOption<'canvas' | 'source'>> = [
  { id: 'canvas', label: msg('Canvas'), content: msg('Canvas') },
  { id: 'source', label: msg('Source'), content: msg('Source') },
];
const LAYOUT_OPTIONS: ReadonlyArray<SlideOption<LibraryLayout>> = LIBRARY_LAYOUTS.map((l) => ({
  id: l.id,
  label: l.label,
  content: <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>{LAYOUT_ICONS[l.id]}</svg>,
}));

/** A group's heading: folds the group under All, names the kind and its count otherwise. */
function GroupHeading({ group, collapsible, collapsed, onToggle, more, large = false, mover }: {
  group: ViewGroup;
  collapsible: boolean;
  collapsed: boolean;
  onToggle: () => void;
  more?: React.ReactNode;
  large?: boolean;
  /** The heading's transition name in the canvas. */
  mover?: string;
}) {
  const inner = <>
    {collapsible && <ChevronDownIcon className="library-chevron h-3.5 w-3.5 text-ink-faint" />}
    <span>{group.label}</span>
    <span className="rounded-full bg-surface-2 px-2 text-2xs font-normal tabular-nums text-ink-faint">{group.items.length}</span>
  </>;
  const cls = `flex min-w-0 items-center gap-2 font-semibold text-ink ${large ? 'text-sm' : 'text-xs'}`;
  return (
    <h2 className={`flex items-center gap-2 px-2 pb-1 ${large ? 'pt-4' : 'pt-2'}`} data-library-mover={mover} data-library-mover-class={mover ? 'library-head' : undefined}>
      {collapsible
        ? <button type="button" className={`${cls} rounded-md hover:text-accent`} aria-expanded={!collapsed} onClick={onToggle}>{inner}</button>
        : <span className={cls}>{inner}</span>}
      {more}
    </h2>
  );
}

/** A group's body, folding away with a height animation. Folded content leaves the tab order. */
function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return <div className="library-fold" data-open={open || undefined}><div inert={!open}>{children}</div></div>;
}

/**
 * Everything the agents have made, in one place: docs, web pages, designs,
 * diagrams, data and office files, grouped by kind. A slider at the top picks
 * All or one kind; another picks the layout. Each item names the chat it came
 * from.
 */
export function ArtifactsView() {
  useTexts();
  const { sessions, workspaces, refreshSessions, profile, activeProfileId, sharedCopies, loadSharedCopies } = useStore(useShallow((s) => ({
    sessions: s.sessions,
    workspaces: s.settings?.workspaces ?? [],
    refreshSessions: s.refreshSessions,
    profile: s.settings?.workProfile,
    activeProfileId: s.settings?.activeProfileId,
    sharedCopies: s.sharedCopies,
    loadSharedCopies: s.loadSharedCopies,
  })));
  // A chat's "Open in Library" goes straight to its file: the first-visit guide waits for a visit of its own.
  const [showIntro, setShowIntro] = useState(() => !libraryIntroSeen() && !useStore.getState().libraryRequest && !useStore.getState().sharedOpening);
  // One right-click menu for every tile and row: Copy link, Share, Open file and Download for the file under the pointer.
  const [linkMenu, setLinkMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const menuFor = (path: string) => (ev: React.MouseEvent) => { ev.preventDefault(); setLinkMenu({ path, x: ev.clientX, y: ev.clientY }); };
  // Someone else's shared file has no link of this computer's to copy or share, and no file of its own to open.
  const menuOf = (e: ArtifactEntry) => (e.source === 'shared' ? undefined : menuFor(e.path));
  const closeIntro = () => { dismissLibraryIntro(); setShowIntro(false); };
  const folders = workspaces.map((w) => `${w.id}:${w.path}`).join('|');
  // What the last visit worked out, while the app has been running: shown at once and kept while it still holds.
  const memory = libraryMemory(JSON.stringify([activeProfileId, folders]));
  // The list from the previous visit: shown immediately for a zero-layout-shift
  // repeat visit, then kept as the floor while new batches arrive (#3043).
  const [storedIndex] = useState<ArtifactEntry[] | null>(() => {
    if (memory.chats) return memory.chats.entries;
    try {
      const raw = localStorage.getItem('library:index:v1');
      return raw ? (JSON.parse(raw) as ArtifactEntry[]) : null;
    } catch { return null; }
  });
  // Accumulates the full live scan; starts null and grows batch by batch.
  const [fromChats, setFromChats] = useState<ArtifactEntry[] | null>(memory.chats?.entries ?? null);
  // The designs sitting in each project's designs folder, whoever put them there.
  const [fromFolders, setFromFolders] = useState<ArtifactEntry[] | null>(memory.folders?.entries ?? null);
  // Every candidate chat has been read, so an empty index really means no files yet.
  const [chatsRead, setChatsRead] = useState(false);
  // Every chat has been read at least once this visit; a later re-read (a chat changed) keeps showing the list.
  const [readOnce, setReadOnce] = useState(false);
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState<Record<string, number>>({});
  const [searchPages, setSearchPages] = useState<Record<string, number>>({});
  const searching = !!query.trim();
  const [selected, setSelected] = useState<ArtifactEntry | null>(null);
  // Which version of the picked design is open (its newest when null), and whether its file is shown instead of the canvas.
  const [version, setVersion] = useState<string | null>(null);
  const [asFile, setAsFile] = useState(false);
  // The open file fills Library, with the list and the sliders put away.
  const [full, setFull] = useState(false);
  // A file a chat opened here that Library had not listed yet: swapped for its listed entry once it is.
  const unlisted = useRef<{ path: string; origin?: { id: string; title: string } } | null>(null);
  const [includeArchived, setIncludeArchived] = useState(true);
  const [show, setShow] = useState<Show>('all');
  const [layout, setLayout] = useState<LibraryLayout>(loadLibraryLayout);
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsedKinds);
  const [groupBy, setGroupBy] = useState<LibraryGroupBy>(loadLibraryGroupBy);
  const [showComputer, setShowComputer] = useState(loadLibraryShowComputer);

  useEffect(() => { void refreshSessions(); }, [refreshSessions]);
  // Files shared with you (#4728): the copies kept when their links opened.
  useEffect(() => { void loadSharedCopies(); }, [loadSharedCopies]);
  const shared = useMemo(() => sharedEntries(sharedCopies), [sharedCopies]);

  // Transcripts are read a few at a time from the newest chat back; cached
  // ones paint at once. Only paths are kept, never file contents.
  const candidates = useMemo(
    () => artifactCandidates(sessions.filter((s: SessionSummary) => includeArchived || !s.archivedAt)),
    [sessions, includeArchived],
  );
  // A helper agent a chat started (a design agent, say) wrote files that are the chat's.
  const helpers = useMemo(() => helperCandidates(sessions, candidates), [sessions, candidates]);
  const key = [...candidates, ...helpers].map((s) => `${s.id}:${s.updatedAt}`).join('|');
  useEffect(() => {
    // Nothing changed since the last whole read: its list stands.
    if (memory.chats?.key === key) { setFromChats(memory.chats.entries); setChatsRead(true); setReadOnce(true); return; }
    let live = true;
    setChatsRead(false);
    (async () => {
      const lists: Array<ArtifactEntry[] | null> = [];
      const reads = [
        ...candidates.map((summary) => () => chatFiles(summary, workspaces)),
        ...helpers.map((summary) => () => chatFiles(summary, workspaces, { id: summary.parent.id, title: summary.parent.title })),
      ];
      for (let i = 0; i < reads.length; i += 6) {
        lists.push(...await Promise.all(reads.slice(i, i + 6).map((read) => read())));
        if (!live) return;
      }
      keepChatFiles(new Set(sessions.map((s) => s.id)));
      // The list changes once, when every chat has been read: the one already shown stays until then, so nothing drops out mid-read.
      const entries = mergeArtifacts(lists.map((files) => files ?? []));
      // A list with a chat missing is shown, but read again next time.
      if (!lists.includes(null)) memory.chats = { key, entries };
      setFromChats(entries); setChatsRead(true); setReadOnce(true);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, memory]);

  // Persist the most recent full index so the next visit paints at once (#3043).
  useEffect(() => {
    if (!chatsRead || fromChats === null) return;
    try { localStorage.setItem('library:index:v1', JSON.stringify(fromChats)); } catch { /* storage unavailable */ }
  }, [chatsRead, fromChats]);

  // Only the folders' listings are read (names, no contents), again when a chat changes, but
  // not more often than DISK_LOOK_MS: with many worktrees one look is thousands of listings.
  // What an agent writes is listed from its chat, so it never waits for this.
  useEffect(() => {
    let live = true;
    const last = memory.folders;
    if (last) setFromFolders(last.entries);
    const timer = setTimeout(() => {
      // Each folder's own designs folder, those of the repos one level inside it, and what their live git worktrees add.
      void Promise.all(workspaces.map((w) => readProjectDesignFolders((path) => window.nekko.listDir(path), w, { worktrees: true })))
        .then((lists) => {
          const entries = lists.flat().flatMap((f) => folderDesigns(f.project, f.files));
          memory.folders = { at: Date.now(), entries };
          if (live) setFromFolders(entries);
        });
    }, untilNextLook(last?.at));
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, memory]);

  // What to display: the last complete read of every chat, or before the first one finishes, the index stored last visit.
  const displayedFromChats = fromChats ?? storedIndex;

  const merged = useMemo(
    () => (displayedFromChats || fromFolders ? withFolderDesigns(displayedFromChats ?? [], fromFolders ?? []) : null),
    [displayedFromChats, fromFolders],
  );
  // Which of those files are still on disk: a chat can name a file it never wrote, or one deleted since.
  // A file shows until its folder has been listed.
  // A file gone from a removed git worktree is followed to the repo's main checkout.
  const [presence, setPresence] = useState<{ checked: Set<string>; present: Set<string>; moved: Map<string, string> } | null>(memory.presence?.value ?? null);
  const paths = merged?.filter((e) => e.source !== 'folder').map((e) => e.path).join('\n') ?? '';
  useEffect(() => {
    if (!paths || !window.nekko?.listDir) return;
    let live = true;
    const list = paths.split('\n');
    const listDir = (path: string) => window.nekko.listDir(path);
    // The same files, looked for a moment ago: that answer stands for now.
    const last = memory.presence?.paths === paths ? memory.presence : undefined;
    const timer = setTimeout(() => {
      void presentPaths(listDir, list).then(async (present) => {
        const moved = await movedPaths(listDir, list);
        const value = { checked: new Set(list.map((p) => p.toLowerCase())), present, moved };
        memory.presence = { paths, at: Date.now(), value };
        if (live) setPresence(value);
      });
    }, untilNextLook(last?.at));
    return () => { live = false; clearTimeout(timer); };
  }, [paths, memory]);
  const entries = useMemo(() => {
    if (!merged) return null;
    const gone = (e: ArtifactEntry) => !!presence && presence.checked.has(e.path.toLowerCase()) && !presence.present.has(e.path.toLowerCase()) && !presence.moved.has(e.path.toLowerCase());
    return groupDesignVersions(relocate(merged.filter((e) => !gone(e)), presence?.moved ?? new Map()));
  }, [merged, presence]);
  const indexed = chatsRead && fromFolders !== null;

  // Library on Nekko Cloud (#2748): the engine is told this computer's files and backs them up;
  // other computers' files join the list as read-only copies. Nothing shows unless it is open to the account.
  // `getRevision` gives each entry the same revision token that LibraryFileThumbnail uses, so the
  // engine receives the correct cached thumbnail for every file (#3044).
  // We use e.at (the message timestamp that produced/linked the file) so that sending a new message
  // in a chat does not invalidate all its files' thumbnails.
  const getRevision = (e: ArtifactEntry) => e.at;
  const library = useLibrarySync(entries, getRevision);
  const remote = useMemo(() => groupDesignVersions(remoteEntries(library?.remote ?? [])), [library?.remote]);
  // Map of path -> thumbnail data URL for remote files that sent a thumbnail from their computer (#3044).
  const remoteThumbs = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of (library?.remote ?? [])) {
      if (r.thumbnailData) m.set(r.path.replaceAll('\\', '/'), r.thumbnailData);
    }
    return m;
  }, [library?.remote]);
  const everything = useMemo(() => (entries && (remote.length || shared.length) ? [...entries, ...remote, ...shared] : entries), [entries, remote, shared]);

  // The kinds that have files lead the slider; the setup answer's kind comes first.
  const kinds = useMemo(() => orderForProfile(groupArtifacts(everything ?? []), profile), [everything, profile]);
  const groups = useMemo(() => orderForProfile(groupArtifacts(everything ?? [], query), profile), [everything, query, profile]);
  const total = everything?.length ?? 0;
  // A kind whose last file left (a chat was archived away) falls back to All.
  const current: Show = show === 'all' || kinds.some((g) => g.kind.id === show) ? show : 'all';
  const all = current === 'all';
  const ofKind = all ? groups : groups.filter((g) => g.kind.id === current);
  // Files from another computer (#3144): each file can name its computer, and Library can group by computer.
  const manyComputers = remote.length > 0;
  const byComputer = manyComputers && groupBy === 'computer';
  const lineNamesComputer = manyComputers && showComputer && !byComputer;
  const computerNamed = lineNamesComputer || byComputer;
  const shown: ViewGroup[] = byComputer
    ? groupByComputer(ofKind.flatMap((g) => g.items), thisComputerName())
    : ofKind.map((g) => ({ id: g.kind.id, label: g.kind.label, items: g.items, kind: g.kind.id }));
  // Computer groups fold under one kind too: there is no "See all" to stand in for them.
  const foldable = all || byComputer;
  const canFold = foldable && !searching;
  const isFolded = (id: string) => canFold && collapsed.has(id);
  const meta = (e: ArtifactEntry) => fromAndWhen(e, lineNamesComputer, computerNamed);
  const listWide = layout === 'list' && !selected;
  const browsing = !selected && layout !== 'list' && shown.length > 0;

  // The sliders' words are made again when the language changes.
  const allWord = tx('All');
  const groupByOptions = useMemo(() => GROUP_BY_OPTIONS.map((o) => ({ ...o, label: tx(o.label), content: tx(o.content as string) })), [allWord]);
  const viewAsOptions = useMemo(() => VIEW_AS_OPTIONS.map((o) => ({ ...o, label: tx(o.label), content: tx(o.content as string) })), [allWord]);
  const layoutOptions = useMemo(() => LAYOUT_OPTIONS.map((o) => ({ ...o, label: tx(o.label) })), [allWord]);
  const typeOptions = useMemo<ReadonlyArray<SlideOption<Show>>>(() => [
    { id: 'all', label: tx('All, {n}', { n: total }), content: <>{allWord} <span className="slide-toggle-count">{total}</span></> },
    ...kinds.map((g) => ({ id: g.kind.id, label: `${g.kind.label}, ${g.items.length}`, content: <>{g.kind.label} <span className="slide-toggle-count">{g.items.length}</span></> })),
  ], [kinds, total, allWord]);

  // A stable number per file for its transition names, so a tile morphs into its own new place.
  const ids = useRef(new Map<string, number>());
  const idOf = (path: string) => {
    let n = ids.current.get(path);
    if (n === undefined) { n = ids.current.size; ids.current.set(path, n); }
    return n;
  };

  // Moving between the preview layouts leaves the list alone; anything touching List, or the kind shown, changes it.
  const pickLayout = (next: LibraryLayout) => { if (next !== layout) transition(() => { setLayout(next); saveLibraryLayout(next); }, next === 'list' || layout === 'list'); };
  const pickShow = (next: Show) => { if (next !== current) transition(() => setShow(next), true); };
  const toggle = (id: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    saveCollapsedKinds(next);
    return next;
  });
  // In List the list gives way to the preview, so the change is animated; elsewhere it is a swap.
  const pick = (e: ArtifactEntry | null) => { unlisted.current = null; setSelected(e); setVersion(null); setAsFile(false); setFull(false); };

  // "Open in Library" from a chat: that file, full screen. It opens at once, from
  // the path alone if Library has not listed it yet, and becomes its listed entry
  // (with its other versions) once the list has it.
  const libraryRequest = useStore((s) => s.libraryRequest);
  useEffect(() => {
    if (!libraryRequest) return;
    useStore.setState({ libraryRequest: null });
    const chat = libraryRequest.sessionId ? sessions.find((s) => s.id === libraryRequest.sessionId) : undefined;
    const origin = libraryRequest.sessionId ? { id: libraryRequest.sessionId, title: chat?.title ?? tx('Chat') } : undefined;
    const found = libraryEntryFor(everything, libraryRequest.path, origin);
    unlisted.current = found.listed ? null : { path: found.entry.path, origin };
    setShowIntro(false);
    setSelected(found.entry);
    setVersion(found.version);
    setAsFile(false);
    setFull(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryRequest]);
  useEffect(() => {
    // Picking another file (or going back) clears it, so while it is set the chat's file is still the one open.
    const want = unlisted.current;
    if (!want) return;
    const found = libraryEntryFor(everything, want.path, want.origin);
    if (!found.listed) return;
    unlisted.current = null;
    setSelected(found.entry);
    // The list stands for a design by its newest version: keep the one the chat named open.
    setVersion(found.version ?? (found.entry.path === want.path ? null : want.path));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everything]);
  const select = (e: ArtifactEntry | null) => (layout === 'list' ? transition(() => pick(e), true) : pick(e));
  // Back to Library from a file: Escape outside a field, or the mouse's back button.
  const back = useRef(() => {});
  back.current = () => { if (selected && !showIntro) select(null); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== 'Escape' || e.defaultPrevented || !t || t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      // A dialog over the page (the palette, a menu) takes its own Escape.
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      back.current();
    };
    const mouse = (e: MouseEvent) => { if (e.button === 3) { e.preventDefault(); back.current(); } };
    window.addEventListener('keydown', key);
    window.addEventListener('mouseup', mouse);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('mouseup', mouse); };
  }, []);
  const openPath = selected ? version ?? selected.path : '';
  const onCanvas = !!selected && selected.kind === 'design' && isHtml(openPath);

  // A file shared with you (#4728): its kept copy, found by its share or, opened before the list had it, by its path.
  const sharedEntry = selected
    ? shared.find((e) => (!!selected.shareId && e.shareId === selected.shareId) || e.path.toLowerCase() === selected.path.toLowerCase())
    : undefined;
  const sharedCopy = sharedEntry ? sharedCopies.find((c) => c.id === sharedEntry.shareId) ?? null : null;
  // What asking Nekko Cloud for a newer version found, each time one is opened.
  const [copyCheck, setCopyCheck] = useState<CopyCheck | null>(null);
  const sharedId = sharedCopy?.id;
  useViewing(sharedId);
  useEffect(() => {
    const copy = sharedId ? useStore.getState().sharedCopies.find((c) => c.id === sharedId) : undefined;
    if (!copy) return;
    let live = true;
    setCopyCheck(null);
    void checkSharedCopy(copy).then(async (result) => {
      if (!live) return;
      if (result.state === 'updated') await loadSharedCopies();
      if (live) setCopyCheck(result);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedId]);
  // Can edit (#4678): what you type is kept here, then sent once you pause; others' edits arrive while the file is open.
  const canEdit = !!sharedCopy && canEditCopy(sharedCopy);
  const [unsent, setUnsent] = useState(false);
  // An edit that is only on this computer so far, and why, said on a line of its own.
  const held = !!sharedCopy && (copyCheck?.state === 'conflict' || copyCheck?.state === 'refused' || (unsent && copyCheck?.state === 'unchecked'));
  const settled = useCallback(async (result: CopyCheck) => {
    await loadSharedCopies();
    if (result.state === 'saved' || result.state === 'current' || result.state === 'updated') setUnsent(false);
    if (sharedId) recordSharedCheck(sharedId, result);
    setCopyCheck(result);
  }, [loadSharedCopies, sharedId]);
  useEffect(() => { setUnsent(false); }, [sharedId]);
  useEffect(() => {
    if (!sharedId) return;
    const off = onSharedEditSent((id, result) => { if (id === sharedId) void settled(result); });
    const look = !canEdit ? undefined : setInterval(() => {
      if (!document.hidden) void syncSharedEdit(sharedId).then((r) => (r.state === 'current' ? undefined : settled(r))).catch(() => {});
    }, LOOK_EVERY_MS);
    return () => { off(); clearInterval(look); };
  }, [sharedId, canEdit, settled]);
  const saveShared = useCallback(async (text: string, kind: 'auto' | 'manual' | 'leaving') => {
    if (!sharedId) return;
    await keepSharedEdit(sharedId, text);
    if (kind !== 'leaving') { setUnsent(true); setCopyCheck({ state: 'sending' }); }
    sendSharedEditSoon(sharedId, kind === 'auto' ? 10_000 : 0);
  }, [sharedId]);
  const choose = async (which: 'mine' | 'theirs') => {
    if (!sharedCopy) return;
    const { id, path } = sharedCopy;
    const mine = (await window.nekko.readFile(path)).content;
    setCopyCheck({ state: 'sending' });
    const result = await syncSharedEdit(id, which);
    await settled(result);
    if (which !== 'theirs' || result.state !== 'current') return;
    useStore.getState().pushToast('info', tx('You have their version now.'), { action: { label: tx('Undo'), run: () => void (async () => {
      const theirs = (await window.nekko.readFile(path)).content;
      await keepSharedEdit(id, mine);
      shareArrived({ path, read: theirs, written: mine }, true);
      sendSharedEditSoon(id, 0);
    })().catch(() => useStore.getState().pushToast('error', tx('Could not bring your version back.'))) } });
  };
  // A newer version replaced the copy (perhaps under a new name): the open file follows it.
  useEffect(() => {
    if (!selected || !sharedEntry || selected.source !== 'shared') return;
    if (sharedEntry.path !== selected.path || sharedEntry.at !== selected.at) { setSelected(sharedEntry); setVersion(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared]);
  const removeShared = async (id: string) => {
    await window.nekko.removeSharedCopy?.(id).catch(() => {});
    await loadSharedCopies();
    select(null);
  };

  // A cloud path must never borrow a preview from a local file with the same name.
  const thumbOf = (e: ArtifactEntry) => e.source === 'cloud' ? remoteThumbs.get(e.path) ?? null : undefined;
  const row = (e: ArtifactEntry, thumbnails: boolean) => {
    const active = selected?.path === e.path;
    // Use the file's own message timestamp as the revision key (#3043).
    // The chat's updatedAt would invalidate all thumbnails on every new message;
    // e.at is the timestamp of the message that produced/linked this specific file.
    const revision = e.at;
    return (
      <div key={e.path} role="listitem" className={`group rounded-lg ${active ? 'bg-accent-soft' : 'hover:bg-surface-2'}`} onContextMenu={menuOf(e)} data-library-shared={e.source === 'shared' || undefined}>
        <button type="button" data-artifact-row className="flex w-full min-w-0 items-center gap-3 px-2 py-1 text-left" onClick={() => select(e)} title={e.path}>
          <LibraryFileThumbnail kind={e.kind} path={e.path} revision={revision} thumbnailData={thumbOf(e)} enabled={thumbnails} className="h-7 w-7 shrink-0 rounded-md" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium text-ink">{e.title}</span>
            {!listWide && <span className="block truncate text-2xs text-ink-faint">{meta(e)}</span>}
          </span>
          {sync(e)}
          {listWide && <>
            <span className="hidden w-48 truncate font-mono text-2xs text-ink-faint lg:block">{e.filename}</span>
            {lineNamesComputer && <span className="hidden w-32 truncate text-2xs text-ink-faint sm:block" data-library-computer>{computerName(e)}</span>}
            <span className="hidden w-56 truncate text-2xs text-ink-faint sm:block">{cameFrom(e, computerNamed)}</span>
            <span className="w-16 shrink-0 text-right text-2xs tabular-nums text-ink-faint">{when(e.at)}</span>
          </>}
        </button>
      </div>
    );
  };

  // A file's cloud: at the end of its row, and in its preview's top-right corner.
  function sync(e: ArtifactEntry) {
    const state = fileSync(library, e);
    return state ? <LibrarySyncGlyph state={state} device={e.device} /> : null;
  }
  const tile = (e: ArtifactEntry, thumbnails: boolean) => {
    const n = idOf(e.path);
    return (
    <div key={e.path} role="listitem" className="library-tile" data-library-tile onContextMenu={menuOf(e)} data-library-shared={e.source === 'shared' || undefined}>
      <button type="button" className="library-tile-main" onClick={() => select(e)} title={e.path}>
        <TilePreview enabled={thumbnails} thumbnailData={thumbOf(e)} revision={e.at} kind={e.kind} path={e.path} ext={extOf(e.filename)} className="library-tile-preview" mover={`library-preview-${n}`} badge={sync(e)} />
        <span className="library-tile-label" data-library-mover={`library-label-${n}`} data-library-mover-class="library-label">
          <span className="library-tile-title">{e.title}</span>
          <span className="library-tile-meta">{meta(e)}</span>
        </span>
      </button>
      {layout === 'cards' && e.source !== 'shared' && (
        <div className="library-tile-actions">
          <button type="button" className="btn btn-ghost gap-1.5 px-2 py-0.5 text-2xs text-ink-soft" onClick={() => window.nekko.openPath(e.path)} title={tx("Open with the system's default app")}>
            <ExternalIcon className="h-3 w-3" /> {tx('Open file')}
          </button>
          <CopyLinkButton path={e.path} className="btn btn-ghost gap-1.5 px-2 py-0.5 text-2xs text-ink-soft" />
        </div>
      )}
    </div>
    );
  };

  // The skeleton holds until there is a whole list to show: on a first visit
  // (nothing stored) until every chat has been read, so the list never grows
  // batch by batch under the pointer; on a repeat visit the stored index
  // fills it at once, so it never shows.
  const loading = storedIndex === null ? !readOnce : displayedFromChats === null;
  // No files at all yet: the illustrated placeholder fills the page in every layout.
  const noFiles = indexed && total === 0;
  const empty = query && entries && shown.length === 0 ? tx('Nothing matches.') : null;

  /** Placeholder rows and tiles shown before the first list is known (#3043), typing in like every other skeleton. */
  const listSkeleton = (
    <div className="px-2 pb-3 pt-1" aria-hidden="true">
      <HairlineSkeleton className="mb-2 h-4 w-20 rounded-md" />
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="mb-1 flex items-center gap-3 rounded-lg px-2 py-1">
          <HairlineSkeleton className="h-7 w-7 shrink-0 rounded-md" index={i + 1} />
          <div className="min-w-0 flex-1 space-y-1">
            <HairlineSkeleton className="h-3 w-3/4 rounded-sm" index={i + 1} />
            <HairlineSkeleton className="h-2.5 w-1/2 rounded-sm" index={i + 2} />
          </div>
        </div>
      ))}
    </div>
  );

  const tileSkeleton = (
    <div className="px-5 pb-8 pt-2" aria-hidden="true">
      <HairlineSkeleton className="mb-3 h-4 w-24 rounded-md" />
      <div className="library-tiles">
        {Array.from({ length: 12 }, (_, i) => (
          <div key={i} className="library-tile">
            <HairlineSkeleton image className="library-tile-preview" index={i + 1} />
            <div className="mt-2 space-y-1 px-1">
              <HairlineSkeleton className="h-3 w-4/5 rounded-sm" index={i + 2} />
              <HairlineSkeleton className="h-2.5 w-3/5 rounded-sm" index={i + 3} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const placeholder = (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center" data-library-empty>
      <div className="w-full max-w-xs"><LibraryArtwork /></div>
      <h2 className="text-xl font-semibold">{tx('What your agents made')}</h2>
      <p className="max-w-sm text-sm text-ink-faint">
        {tx('Nothing here yet. Reports, pages, designs and diagrams your agents write or link to in a chat show up here, grouped by kind.')}
      </p>
      <p className="mt-2 max-w-sm rounded-xl border border-line bg-surface-2 px-3 py-2 text-xs text-ink-soft">
        {tx('Try asking an agent: “Create a one-page report and link the file in your reply.”')}
      </p>
      {!includeArchived && (
        <button type="button" className="btn btn-ghost mt-1 text-xs" onClick={() => setIncludeArchived(true)}>{tx('Include archived chats')}</button>
      )}
    </div>
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col" data-artifacts-view data-library-layout={layout}>
      {showIntro && <LibraryIntro onClose={closeIntro} />}
      <SharedFileLoader />
      <header className={`${full ? 'hidden' : selected ? 'hidden md:flex' : 'flex'} min-w-0 items-center gap-3 border-b border-line px-4 py-2`}>
        {!hasAppChrome && <h1 className="view-title shrink-0">{tx('Library')}</h1>}
        {!noFiles && (
          <div className="library-types min-w-0 overflow-x-auto">
            <SlideToggle label={tx('Show')} options={typeOptions} value={current} onChange={pickShow} transitionName="library-show" />
          </div>
        )}
        <span className="ml-auto" />
        {everything && <LibrarySyncSummary library={library} entries={everything} />}
        <span className="shrink-0 text-2xs tabular-nums text-ink-faint">{entries ? total === 1 ? tx('1 item') : tx('{n} items', { n: total }) : loading ? '' : tx('Reading chats…')}</span>
        <button type="button" className="btn btn-ghost shrink-0 px-3 py-1 text-xs" onClick={() => setShowIntro(true)}>{tx('Library guide')}</button>
        {!noFiles && <SlideToggle label={tx('Layout')} options={layoutOptions} value={layout} onChange={pickLayout} iconOnly className="hidden shrink-0 md:inline-flex" transitionName="library-layout" />}
      </header>

      {noFiles && !selected ? placeholder : <div className="flex min-h-0 flex-1">
        <aside className={`library-list ${full ? 'hidden' : selected ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col ${listWide ? '' : 'md:w-[340px] md:border-r md:border-line'}`}>
          <div className={`space-y-2 px-3 pb-2 pt-3 ${listWide ? 'md:px-5' : ''}`}>
            <input className="input rounded-lg px-3 py-1 text-xs" placeholder={tx('Filter by name, file or chat…')} aria-label={tx('Filter Library')} value={query} onChange={(e) => { setQuery(e.target.value); setSearchPages({}); }} />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <label className="flex items-center gap-2 text-2xs text-ink-faint">
                <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} /> {tx('Include archived chats')}
              </label>
              {/* Only once Library holds another computer's files (#3144). */}
              {manyComputers && <>
                <label className="flex items-center gap-2 text-2xs text-ink-faint" data-library-show-computer>
                  <input type="checkbox" checked={showComputer && !byComputer} disabled={byComputer}
                    onChange={(e) => { setShowComputer(e.target.checked); saveLibraryShowComputer(e.target.checked); }} /> {tx('Show computer')}
                </label>
                <SlideToggle label={tx('Group by')} options={groupByOptions} value={groupBy} className="library-group-by ms-auto"
                  onChange={(next) => transition(() => { setGroupBy(next); saveLibraryGroupBy(next); }, true)} />
              </>}
            </div>
          </div>
          <div className={`min-h-0 flex-1 overflow-y-auto px-2 pb-3 ${listWide ? 'md:px-4' : ''}`} role="list" aria-label={tx('Library files')}>
            {loading ? listSkeleton : <>
              {empty && <p className="px-3 py-2 text-xs text-ink-faint">{empty}</p>}
              {shown.map((g) => {
                const scope = JSON.stringify([byComputer, current, g.id]);
                const limit = (searching ? searchPages : pages)[scope] ?? SIDEBAR_PAGE;
                const visible = g.items.slice(0, limit);
                const picked = selected && g.items.find((e) => e.path === selected.path);
                // Keep the open file represented without expanding the group around it.
                if (picked && !visible.includes(picked)) visible[visible.length - 1] = picked;
                const open = !isFolded(g.id);
                return (
                  <section key={g.id} className="mb-1" data-artifact-kind={g.kind} data-library-computer-group={g.kind ? undefined : g.id} aria-label={g.label}>
                    <GroupHeading group={g} collapsible={canFold} collapsed={!open} onToggle={() => toggle(g.id)} />
                    <Fold open={open}>
                      {visible.map((e) => row(e, open && !full))}
                      {g.items.length > limit && <button type="button" data-library-show-more aria-label={tx('Show more {group}', { group: g.label })} className="btn btn-ghost mt-1 px-2 text-xs text-ink-soft" onClick={(ev) => {
                        const group = ev.currentTarget.parentElement;
                        (searching ? setSearchPages : setPages)((prev) => ({ ...prev, [scope]: limit + SIDEBAR_PAGE }));
                        requestAnimationFrame(() => group?.querySelectorAll<HTMLElement>('[data-artifact-row]')[limit]?.focus());
                      }}>{tx('Show more')}</button>}
                    </Fold>
                  </section>
                );
              })}
            </>}
          </div>
        </aside>

        <section className={`${listWide ? 'hidden' : selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col`}>
          {selected ? (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2" onContextMenu={sharedCopy ? undefined : menuFor(openPath)}>
                <button type="button" className="btn btn-ghost shrink-0 gap-1 px-2 py-1 text-xs" data-library-back aria-label={tx('Back to Library')} title={tx('Back to Library (Esc)')} onClick={() => select(null)}>
                  <ChevronIcon className="h-3.5 w-3.5 rotate-180" /> {tx('Library')}
                </button>
                {/* At least 10rem for the name: on a narrow window the actions wrap below instead. */}
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-sm font-semibold">{selected.title}</p>
                  {sharedCopy
                    ? <p className="flex min-w-0 items-center gap-1.5 text-2xs text-ink-faint" data-library-shared-note>
                      <span className="shrink-0 rounded-full bg-accent-soft px-1.5 font-medium text-accent">{tx(SHARED_WITH_YOU)}</span>
                      {canEdit && <span className="shrink-0" data-library-can-edit>{tx('Can edit')}</span>}
                      <span className="truncate" aria-live="polite">{held ? tx('Not sent') : copyNote(copyCheck)}</span>
                    </p>
                    : <p className="truncate font-mono text-2xs text-ink-faint" title={openPath}>{openPath}</p>}
                </div>
                {/* Narrow windows already give the file the whole width. */}
                <button type="button" className="btn btn-ghost hidden shrink-0 px-2 py-1 text-xs md:inline-flex" data-library-full aria-pressed={full}
                  aria-label={full ? tx('Show list') : tx('Full screen')} onClick={() => setFull((on) => !on)} title={full ? tx('Show the Library list beside the file') : tx('Give the file the whole of Library')}>
                  <PanelLeftIcon className="h-3.5 w-3.5" />
                </button>
                {onCanvas && <SlideToggle label={tx('Show the design as')} options={viewAsOptions} value={asFile ? 'source' : 'canvas'} onChange={(v) => setAsFile(v === 'source')} className="shrink-0" />}
                {sharedCopy ? <>
                  {/* Someone else's file: it opens and changes through its share, never as a file of this computer. */}
                  <button type="button" className="btn btn-ghost shrink-0 py-1 text-xs" data-library-remove-shared onClick={() => void removeShared(sharedCopy.id)} title="Remove this copy. The link opens it again.">
                    {tx('Remove from Library')}
                  </button>
                  <a className="btn shrink-0 gap-2 py-1 text-xs" data-library-view-web href={shareLink(sharedCopy)} target="_blank" rel="noopener noreferrer" title={tx('Open the shared link in your browser')}>
                    <ExternalIcon className="h-3.5 w-3.5" /> {tx('View on the web')}
                  </a>
                </> : <>
                  <button type="button" className="btn shrink-0 gap-2 py-1 text-xs" onClick={() => window.nekko.openPath(openPath)} title={tx("Open with the system's default app")}>
                    <ExternalIcon className="h-3.5 w-3.5" /> {tx('Open file')}
                  </button>
                  <ShareViewers key={openPath} path={openPath} />
                  <ShareButton path={openPath} title={selected.title} />
                </>}
              </div>
              {held && <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs" role="status" data-library-held>
                <p className="min-w-0 flex-1 basis-60 text-warning-text">{copyNote(copyCheck, true)}</p>
                {copyCheck?.state === 'conflict' && <button type="button" className="btn btn-primary shrink-0" data-library-keep-mine title="Your version becomes the newest. Theirs is kept for 30 days." onClick={() => void choose('mine')}>{tx('Keep mine')}</button>}
                {copyCheck?.state !== 'unchecked' && <button type="button" className="btn shrink-0" data-library-use-theirs onClick={() => void choose('theirs')}>{tx('Use theirs')}</button>}
              </div>}
              <div className="min-h-0 flex-1 overflow-hidden" key={`${onCanvas && !asFile ? `canvas:${selected.path}` : `file:${openPath}`}:${canEdit ? 'edit' : sharedCopy?.revision ?? ''}`}>
                {onCanvas && !asFile
                  ? <DesignCanvas path={openPath} title={selected.title} versions={selected.versions} onVersion={setVersion} />
                  // A design changes by a new version beside it, never in place, so it opens view-only.
                  // Another computer's file is a copy: it changes there, never here. So is a file shared with you, unless you may edit it.
                  : <FilePane path={openPath} framed readOnly={selected.kind === 'design' || selected.source === 'cloud' || (!!sharedCopy && !canEdit)} saveTo={canEdit ? saveShared : undefined}
                    live={sharedCopy && selected.kind !== 'design' ? { id: sharedCopy.id, key: sharedCopy.key, own: false, writes: canEdit } : undefined} />}
              </div>
            </>
          ) : loading ? (
            <div className="min-h-0 flex-1 overflow-y-auto" aria-busy="true">{tileSkeleton}</div>
          ) : browsing ? (
            <div className="library-canvas min-h-0 flex-1 overflow-y-auto px-5 pb-8" data-library-canvas>
              {shown.map((g) => {
                // A kind's previews stop at a limit under All, with "See all" opening that kind; a computer's show every file.
                const kind = g.kind;
                const limit = all && kind ? PREVIEW_LIMIT[layout as keyof typeof PREVIEW_LIMIT] : Infinity;
                const more = kind && all && g.items.length > limit
                  ? <button type="button" className="ml-auto shrink-0 rounded-md px-1 text-2xs font-medium text-accent hover:underline" onClick={() => pickShow(kind)}>{tx('See all {n}', { n: g.items.length })}</button>
                  : undefined;
                const key = g.id.replace(/[^a-z0-9-]/gi, '-');
                return (
                  <section key={g.id} data-library-group={g.kind ?? g.id} aria-label={g.label}>
                    <GroupHeading group={g} collapsible={canFold} collapsed={isFolded(g.id)} onToggle={() => toggle(g.id)} more={more} large mover={`library-head-${key}`} />
                    <Fold open={!isFolded(g.id)}>
                      <div className="library-tiles" role="list" aria-label={tx('{group} previews', { group: g.label })}>{g.items.slice(0, limit).map((e) => tile(e, !isFolded(g.id)))}</div>
                    </Fold>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
              <div className="w-full max-w-xs"><LibraryArtwork /></div>
              <h2 className="text-xl font-semibold">{tx('What your agents made')}</h2>
              <p className="max-w-sm text-sm text-ink-faint">
                {tx('Reports, pages, designs and diagrams from every chat, grouped by kind. Pick one to preview it, or open the chat it came from in Single agent view.')}
              </p>
            </div>
          )}
        </section>
      </div>}
      {linkMenu && <ArtifactMenu path={linkMenu.path} x={linkMenu.x} y={linkMenu.y} onClose={() => setLinkMenu(null)} />}
    </div>
  );
}
