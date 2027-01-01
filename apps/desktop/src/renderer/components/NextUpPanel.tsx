import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ConnectorConfig, ConnectorKind, ConnectorResource, MonitorsSide, PendingInput, SessionSummary } from '@nekko-agent/shared';
import { CONNECTOR_CATALOG, connectorOnPlatform, isTaskConnector, personalConnectors } from '@nekko-agent/shared';
import { hostPlatform } from '../hostPlatform.js';
import { useStore } from '../store.js';
import { usePanelPresence } from '../usePanelPresence.js';
import { ConnectorIcon } from '../connectorIcons.js';
import { connectedTaskSources, taskPrompt } from './MonitorProject.js';
import { StatusIcon } from './WorkspaceCard.js';
import { HoverTip } from './HoverTip.js';
import { QuietTabs } from './primitives/Quiet.js';
import { Toggle } from './primitives/Toggle.js';
import { BellIcon, CheckIcon, CompassIcon, DocTextIcon, DotsIcon, GripIcon, PencilIcon, RepeatIcon, SunIcon } from '../icons.js';
import { createTodoSync, type TodoBackend, type TodoSync } from '../todoSync.js';
import { WhatIDidTab } from './WhatIDidTab.js';
import { FeatureFeedback } from './FeatureFeedback.js';
import { track, type Feature } from '../usage.js';
import { decideApproval } from './agent-console/approval-decision.js';
import { GfCloseIcon, GfRefreshIcon } from '../gentleface-icons.js';
import {
  MAX_TODO_DEPTH, NEXT_UP_SECTION_LABEL, NEXT_UP_TAB_LABEL, NEXT_UP_TABS, NOTEBOOK_KEY, WRITABLE_SOURCES, briefFacts, canMoveTodo, composeBrief, dayInput, descendants, dueWords, indentTodo, momentInput,
  type ReviewChat, moveNote, moveTodo, needsYou, newId, outdentTodo, readNotebook, reminderWords, repeatWords, shiftTodo, sortAssigned, sortTodos, sourceLabel, todoRows, unfinishedWork, waited, when, writeNotebook,
  type AssignedItem, type BriefPart, type BriefTarget, type DropWhere, type NeedsItem, type NextUpPrefs, type NextUpSection, type NextUpTab, type Notebook, type Todo, type TodoEvery, type TodoRow,
} from '../nextUp.js';
import './nextUpPanel.css';
import { openConnectorAccounts } from './ConnectorAccountsSettings.js';

/** Each tab as usage reports and "Like this feature?" name it. */
const TAB_FEATURE: Record<NextUpTab, Feature> = { brief: 'next_up_brief', next: 'next_up_list', did: 'what_i_did', todos: 'todos', notes: 'notes' };

const TAB_ICON: Record<NextUpTab, (p: { className?: string }) => React.ReactElement> = { brief: SunIcon, next: CompassIcon, did: DocTextIcon, todos: CheckIcon, notes: PencilIcon };

export interface NextUpPanelProps {
  prefs: NextUpPrefs;
  setPrefs: (update: (p: NextUpPrefs) => NextUpPrefs) => void;
  pending: Record<string, PendingInput>;
  sessions: SessionSummary[];
  running: ReadonlySet<string>;
  onRefresh?: () => Promise<void>;
  onOpenChat: (id: string) => void;
  /** Start a chat on a ticket: a new agent with the ticket in its message box, nothing sent yet. */
  onHandToAgent: (prompt: string) => void;
  /** Start a chat that reviews the unfinished chats (`/unfinished`), nothing sent yet. */
  onReviewUnfinished: () => void;
}

const DEFAULT_WIDTH = 320, MIN_WIDTH = 260, MAX_WIDTH = 560;
const DEFAULT_HEIGHT = 300, MIN_HEIGHT = 180, MAX_HEIGHT = 560;

/* ---------- to-dos and notes, kept by the daemon ---------- */

const listeners = new Set<(b: Notebook) => void>();
const storage = () => (typeof localStorage === 'undefined' ? undefined : localStorage);
let sync: TodoSync | null = null;

/**
 * The daemon's book (todos.rs), shared by every panel in this window. An app
 * without the `todos:*` channels (an older engine) keeps them in browser
 * storage as before.
 */
function notebookSync(): TodoSync {
  if (sync) return sync;
  const api = typeof window === 'undefined' ? undefined : window.nekko;
  const daemon = typeof api?.todos === 'function' && typeof api.saveTodos === 'function';
  const backend: TodoBackend = daemon
    ? { load: () => api!.todos(), save: (b) => api!.saveTodos(b), importOld: (old) => api!.importTodos(old) }
    : {
        load: async () => ({ ...readNotebook(storage()), imported: true }),
        save: async (b) => { const book = { ...b, rev: b.rev + 1 }; writeNotebook(storage(), book); return { book }; },
      };
  const s = createTodoSync(backend, (b) => { for (const l of listeners) l(b); }, (message) => useStore.getState().pushToast('error', message));
  sync = s;
  if (daemon) api!.onTodosUpdated?.((b) => s.receive(b));
  void s.start(() => {
    const store = storage();
    return store?.getItem(NOTEBOOK_KEY) ? readNotebook(store, true) : null;
  }, () => storage()?.removeItem(NOTEBOOK_KEY));
  return s;
}

export function useNotebook(): [Notebook, (update: (b: Notebook) => Notebook) => void] {
  const [value, setValue] = useState(() => notebookSync().get());
  useEffect(() => {
    listeners.add(setValue);
    setValue(notebookSync().get());
    return () => { listeners.delete(setValue); };
  }, []);
  return [value, useCallback((update) => notebookSync().update(update), [])];
}

/* ---------- tickets from connected task tools ---------- */

type Loaded = { at: number; items: ConnectorResource[]; me: string[] } | { at: number; error: string };
const ticketCache = new Map<ConnectorKind, Loaded>();
/** A source read this recently is not read again when the panel opens. */
const TICKET_TTL_MS = 5 * 60_000;

function useAssigned(sources: ConnectorKind[], active: boolean) {
  const [, bump] = useState(0);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (force: boolean) => {
    const due = sources.filter((k) => force || !ticketCache.has(k) || Date.now() - ticketCache.get(k)!.at > TICKET_TTL_MS);
    if (!due.length) return;
    setBusy(true);
    await Promise.all(due.map(async (kind) => {
      try { ticketCache.set(kind, { at: Date.now(), ...await window.nekko.assignedTasks(kind) }); }
      catch (e) { ticketCache.set(kind, { at: Date.now(), error: (e as Error).message || 'Could not load tickets.' }); }
    }));
    setBusy(false);
    bump((n) => n + 1);
  }, [sources]);
  useEffect(() => { if (active) void load(false); }, [active, load]);
  const unsorted: AssignedItem[] = [];
  const errors: Array<{ source: ConnectorKind; error: string }> = [];
  const me: Partial<Record<ConnectorKind, string[]>> = {};
  for (const source of sources) {
    const got = ticketCache.get(source);
    if (got && 'items' in got) { unsorted.push(...got.items.map((task) => ({ source, task }))); me[source] = got.me; }
    else if (got) errors.push({ source, error: got.error });
  }
  const items = sortAssigned(unsorted);
  /** A ticket marked done from here leaves the list at once; the next read agrees. */
  const drop = (source: ConnectorKind, id: string) => {
    const got = ticketCache.get(source);
    if (got && 'items' in got) { ticketCache.set(source, { ...got, items: got.items.filter((t) => t.id !== id) }); bump((n) => n + 1); }
  };
  return { items, errors, me, busy, drop, refresh: () => load(true) };
}

/**
 * Every connected connector, key-based or through a signed-in account
 * (`connectors:list`), read when the panel opens and when settings change;
 * the saved key-based ones until that answers.
 */
function useConnected(active: boolean): ConnectorConfig[] | undefined {
  const saved = useStore((s) => s.settings?.connectors);
  const [listed, setListed] = useState<ConnectorConfig[]>();
  useEffect(() => {
    if (!active) return;
    let live = true;
    Promise.resolve().then(() => window.nekko.listConnectors()).then((l) => { if (live && Array.isArray(l)) setListed(l); }).catch(() => {});
    return () => { live = false; };
  }, [active, saved]);
  return listed ?? saved;
}

/** Connected kinds among `kinds`, in the catalog's order. */
function connectedAmong(connectors: ConnectorConfig[] | undefined, kinds: ConnectorKind[]): ConnectorKind[] {
  const on = new Set((connectors ?? []).filter((c) => c.connected).map((c) => c.kind));
  return kinds.filter((k) => on.has(k));
}

// Mac-only apps (Apple Notes, Reminders) are left out on other systems.
const here = (k: ConnectorKind) => connectorOnPlatform(k, hostPlatform);
const TODO_APPS = personalConnectors('todos').filter(here);
const NOTE_APPS = personalConnectors('notes').filter(here);
const PERSONAL = new Set<ConnectorKind>([...personalConnectors('todos'), ...personalConnectors('notes')]);

/* ---------- the panel ---------- */

/**
 * Next up: an optional panel beside the Agents wall, on any side, opened from
 * the Panels toggles next to View. Its top bar switches between your brief,
 * the Next up list, your to-dos and your notes; a name or count in the brief
 * shifts to its row in the list.
 */
export function NextUpPanel(props: NextUpPanelProps) {
  const { prefs, setPrefs, pending, sessions, running } = props;
  const present = usePanelPresence(prefs.show);
  const connectors = useConnected(prefs.show);
  const userName = useStore((s) => s.settings?.userName);
  const [notebook, setNotebook] = useNotebook();
  const hidden = useMemo(() => new Set(prefs.hiddenSources ?? []), [prefs.hiddenSources]);
  // Team task tools feed Assigned to you; personal to-do and notes apps feed their own tabs.
  const sources = useMemo(() => connectedTaskSources(connectors).filter((k) => !hidden.has(k) && !PERSONAL.has(k)), [connectors, hidden]);
  const todoApps = useMemo(() => connectedAmong(connectors, TODO_APPS).filter((k) => !hidden.has(k)), [connectors, hidden]);
  const noteApps = useMemo(() => connectedAmong(connectors, NOTE_APPS).filter((k) => !hidden.has(k)), [connectors, hidden]);
  const assigned = useAssigned(sources, prefs.show);
  const todoItems = useAssigned(todoApps, prefs.show && prefs.tab === 'todos');
  const noteItems = useAssigned(noteApps, prefs.show && prefs.tab === 'notes');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!prefs.show) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [prefs.show]);
  const needs = useMemo(() => needsYou(pending, sessions, now), [pending, sessions, now]);
  const review = useMemo(() => unfinishedWork(sessions, running, needs, now), [sessions, running, needs, now]);
  const unfinished = review.filter((c) => c.stopped || c.steps.length);
  const suggestions = review.filter((c) => !c.stopped && !c.steps.length);
  const brief = composeBrief({ needs, unfinished, suggestions, assigned: assigned.items, todos: notebook.todos, now, name: userName });
  // Plan text, reply excerpts and suggested actions are never part of a model request.
  const facts = briefFacts({ needs, unfinished: unfinished.filter((c) => c.stopped), assigned: assigned.items });
  const [reading, setReading] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const model = useModelBrief(!!prefs.modelBrief && prefs.show && prefs.tab === 'brief' && !reading, facts, revision);
  const refresh = async () => {
    setReading(true);
    const results = await Promise.allSettled([
      props.onRefresh?.(), assigned.refresh(),
      window.nekko.todos?.().then((book) => notebookSync().receive(book)),
    ]);
    const at = Date.now();
    setNow(at);
    setRefreshStatus(results.some((r) => r.status === 'rejected') ? 'Some updates failed. Try again.'
      : `Updated at ${new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`);
    setRevision((n) => n + 1);
    setReading(false);
  };

  const [focus, setFocus] = useState<BriefTarget | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const setTab = (tab: NextUpTab) => { if (tab !== prefs.tab) track('next_up', 'viewed', tab); setPrefs((p) => ({ ...p, tab })); };
  const go = (to: BriefTarget) => {
    track('next_up_brief', 'jumped', to.section);
    setFocus({ ...to });
    setTab(to.section === 'todos' && !to.id ? 'todos' : 'next');
  };
  // Shifting to a row: scroll it into view and wash it once.
  useLayoutEffect(() => {
    if (!focus || prefs.tab === 'brief') return;
    const body = bodyRef.current;
    const node = (focus.id && body?.querySelector<HTMLElement>(`[data-next-up-item="${CSS.escape(focus.id)}"]`))
      || body?.querySelector<HTMLElement>(`[data-next-up-section="${focus.section}"]`);
    if (!node) return;
    node.scrollIntoView?.({ block: 'nearest' });
    node.setAttribute('data-flash', '');
    const t = setTimeout(() => node.removeAttribute('data-flash'), 1400);
    return () => { clearTimeout(t); node.removeAttribute('data-flash'); };
  }, [focus, prefs.tab]);

  // Size: width beside the wall, height above or below it; dragged, not saved.
  const side = prefs.side;
  const across = side === 'left' || side === 'right';
  const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ start: number; from: number; last?: number } | null>(null);
  const sign = side === 'left' || side === 'top' ? 1 : -1;
  const clamp = (v: number) => across ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, v)) : Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, v));
  const prop = across ? '--next-up-width' : '--next-up-height';

  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  if (!present) return null;
  const counts: Partial<Record<NextUpTab, number>> = { next: needs.length, todos: notebook.todos.filter((t) => !t.done).length };
  return (
    <aside ref={ref} className="next-up" data-side={side} data-panel-open={prefs.show} inert={!prefs.show} aria-hidden={!prefs.show || undefined} aria-label="Next up"
      style={{ '--next-up-width': `${size.width}px`, '--next-up-height': `${size.height}px` } as React.CSSProperties}>
      <div className="next-up__inner">
        <div className="next-up__resize" role="separator" tabIndex={0} aria-label="Resize Next up" aria-orientation={across ? 'vertical' : 'horizontal'}
          aria-valuemin={across ? MIN_WIDTH : MIN_HEIGHT} aria-valuemax={across ? MAX_WIDTH : MAX_HEIGHT} aria-valuenow={across ? size.width : size.height} title="Drag to resize; double-click to reset"
          onPointerDown={(e) => { drag.current = { start: across ? e.clientX : e.clientY, from: across ? size.width : size.height }; e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            d.last = clamp(d.from + ((across ? e.clientX : e.clientY) - d.start) * sign);
            ref.current?.style.setProperty(prop, `${d.last}px`);
          }}
          onPointerUp={() => { const last = drag.current?.last; drag.current = null; if (last != null) setSize((s) => across ? { ...s, width: last } : { ...s, height: last }); }}
          onPointerCancel={() => { drag.current = null; }}
          onDoubleClick={() => setSize({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT })}
          onKeyDown={(e) => {
            const grow = across ? (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) : (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0);
            if (!grow) return;
            e.preventDefault();
            setSize((s) => across ? { ...s, width: clamp(s.width + grow * sign * 24) } : { ...s, height: clamp(s.height + grow * sign * 24) });
          }}>
          <span aria-hidden className="pane-grip" />
        </div>
        <header className="next-up__nav">
          <div role="tablist" aria-label="Next up" className="next-up__tabs">
            {NEXT_UP_TABS.map((tab) => {
              const Icon = TAB_ICON[tab];
              const count = counts[tab];
              return <HoverTip key={tab} label={NEXT_UP_TAB_LABEL[tab]} side="bottom">
                <button type="button" role="tab" aria-selected={prefs.tab === tab} aria-label={count ? `${NEXT_UP_TAB_LABEL[tab]}, ${count}` : NEXT_UP_TAB_LABEL[tab]} data-next-up-tab={tab} className="next-up__tab" data-icon-hover onClick={() => setTab(tab)}>
                  <Icon className="h-4 w-4" />
                  {!!count && <span className="next-up__count" data-tone={tab === 'next' ? 'attention' : undefined}>{count}</span>}
                </button>
              </HoverTip>;
            })}
          </div>
          {/* A plain title (TitleTips draws it as a tooltip): HoverTip takes the child's ref, and the menu anchors on this one. */}
          <button ref={menuButton} type="button" className="next-up__icon-button" title="Sources and position" aria-label="Sources and position" aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu((v) => !v)}><DotsIcon className="h-4 w-4" /></button>
          <HoverTip label="Hide Next up" side="bottom">
            <button type="button" className="next-up__icon-button" aria-label="Hide Next up" onClick={() => { track('next_up', 'closed', 'panel'); setPrefs((p) => ({ ...p, show: false })); }}><GfCloseIcon className="h-4 w-4" /></button>
          </HoverTip>
        </header>
        {menu && <NextUpMenu anchor={menuButton} prefs={prefs} setPrefs={setPrefs} connectors={connectors} me={{ ...todoItems.me, ...noteItems.me, ...assigned.me }} onClose={() => setMenu(false)} />}
        <div ref={bodyRef} className="next-up__body" role="tabpanel" aria-label={NEXT_UP_TAB_LABEL[prefs.tab]} key={prefs.tab}>
          {prefs.tab === 'brief' && <BriefTab brief={brief} written={model.written} now={now} unfinished={unfinished} suggestions={suggestions}
            refresh={refresh} busy={reading || assigned.busy || model.busy}
            status={reading ? 'Refreshing…' : model.busy ? 'Writing brief…' : assigned.errors.length ? 'Some tickets could not load.' : model.failed ? 'Model unavailable. Showing local brief.' : refreshStatus} needs={needs} onGo={go} onOpenChat={props.onOpenChat} onReview={props.onReviewUnfinished} />}
          {prefs.tab === 'next' && <NextTab needs={needs} unfinished={unfinished} suggestions={suggestions} assigned={assigned} sources={sources} writeBack={prefs.writeBack} notebook={notebook} setNotebook={setNotebook} now={now} focus={focus}
            onOpenChat={props.onOpenChat} onHandToAgent={props.onHandToAgent} onReview={props.onReviewUnfinished} onOpenSources={() => setMenu(true)} />}
          {prefs.tab === 'did' && <WhatIDidTab onOpenChat={props.onOpenChat} />}
          {prefs.tab === 'todos' && <TodosTab notebook={notebook} setNotebook={setNotebook} apps={todoApps} loaded={todoItems} now={now} onOpenSources={() => setMenu(true)} />}
          {prefs.tab === 'notes' && <NotesTab notebook={notebook} setNotebook={setNotebook} now={now} apps={noteApps} loaded={noteItems} onOpenSources={() => setMenu(true)} />}
        </div>
        <FeatureFeedback key={`feedback-${prefs.tab}`} className="next-up__foot" feature={TAB_FEATURE[prefs.tab]} source="next_up" label={NEXT_UP_TAB_LABEL[prefs.tab]} />
      </div>
    </aside>
  );
}

/* ---------- Brief ---------- */

/** Briefs the model wrote, by the facts they were written from, for this run of the app. */
const writtenBriefs = new Map<string, Promise<string>>();

/** A manual refresh bypasses the cache even with identical facts. Share in-flight
 * writes across mounts, but never render a result for old facts or a closed tab. */
function useModelBrief(on: boolean, facts: string, revision: number) {
  const handled = useRef(0);
  const [result, setResult] = useState<{ facts: string; revision: number; text: string }>();
  useEffect(() => {
    if (!on || !facts) return;
    let live = true;
    const timer = setTimeout(() => {
      let request = writtenBriefs.get(facts);
      if (!request || handled.current !== revision) {
        request = window.nekko.writeBrief(facts).then((text) => text || '').catch(() => '');
        writtenBriefs.set(facts, request);
      }
      handled.current = revision;
      void request.then((text) => { if (live) setResult({ facts, revision, text }); });
    }, 800);
    return () => { live = false; clearTimeout(timer); };
  }, [on, facts, revision]);
  const current = on && facts && result?.facts === facts && revision === result.revision ? result : undefined;
  return { written: current?.text, busy: on && !!facts && !current, failed: current?.text === '' };
}

type ReviewGroups = { unfinished: ReviewChat[]; suggestions: ReviewChat[]; onReview: () => void };
function BriefTab({ brief, written, now, needs, unfinished, suggestions, onReview, onGo, onOpenChat, refresh, busy, status }: ReviewGroups & {
  brief: ReturnType<typeof composeBrief>; written?: string; now: number; needs: NeedsItem[];
  onGo: (to: BriefTarget) => void; onOpenChat: (id: string) => void; refresh: () => void; busy: boolean; status: string;
}) {
  const first = needs[0];
  // The model's sentences stand in for the composed ones; the counts above and the way out below stay.
  const paragraphs: BriefPart[][] = written ? [[written]] : brief.paragraphs;
  return <div className="next-up__brief" data-next-up-brief>
    <div className="flex items-center justify-between gap-2">
      <h2 className="next-up__greeting">{brief.greeting}</h2>
      <HoverTip label="Refresh brief" side="bottom">
        <button type="button" className="next-up__icon-button shrink-0" aria-label="Refresh brief" disabled={busy} onClick={refresh}><GfRefreshIcon className="h-4 w-4" /></button>
      </HoverTip>
    </div>
    <p className="next-up__date">{new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
    <div role="status" className="next-up__refresh-status">{status}</div>
    {brief.pills.length > 0 && <div className="next-up__pills">
      {brief.pills.map((pill) => <button key={pill.text} type="button" className="next-up__pill" data-tone={pill.tone} onClick={() => onGo(pill.to)}>{pill.text}</button>)}
    </div>}
    {paragraphs.map((p, i) => <React.Fragment key={i}>
      {/* Links, not buttons: a button is one unbreakable box, so a long name jumped to a line of its own. */}
      <p className="next-up__para">{p.map((part, j) => typeof part === 'string' ? part
        : <a key={j} href={`#${part.to.section}${part.to.id ? `-${part.to.id}` : ''}`} className="next-up__link" onClick={(e) => { e.preventDefault(); onGo(part.to); }}>{part.text}</a>)}</p>
      {/* The longest wait gets its way out right under its sentence. */}
      {i === 0 && first && (first.quick
        ? <div className="next-up__answer next-up__answer--quick">
            <QuickAnswerRow key={first.quick.callId} item={first} onOpenChat={onOpenChat} />
            <button type="button" className="next-up__text-button" onClick={() => onOpenChat(first.sessionId)}>Open chat</button>
          </div>
        : <div className="next-up__answer">
            <button type="button" className="btn btn-primary" onClick={() => onOpenChat(first.sessionId)}>{first.kind === 'approval' ? 'Review in chat' : 'Answer in chat'}</button>
          </div>)}
    </React.Fragment>)}
    {written && <p className="next-up__brief-note" data-model-brief>Written by your model from the lists in Next up.</p>}
    <ReviewSection unfinished={unfinished} suggestions={suggestions} onReview={onReview} quiet={needs.length > 0} now={now} onOpenChat={onOpenChat} onGo={onGo} />
  </div>;
}

/* ---------- Next up ---------- */

function Section({ section, count, children, actions }: { section: NextUpSection; count: number; children: React.ReactNode; actions?: React.ReactNode }) {
  return <section className="next-up__section" data-next-up-section={section} aria-label={NEXT_UP_SECTION_LABEL[section]}>
    <h3 className="next-up__section-head" data-tone={section === 'needs' && count ? 'attention' : undefined}>
      <span>{NEXT_UP_SECTION_LABEL[section]}</span>{count > 0 && <span className="next-up__section-count">{count}</span>}
      {actions && <span className="ml-auto flex items-center gap-1">{actions}</span>}
    </h3>
    {children}
  </section>;
}

function Item({ id, leading, title, detail, meta, onClick, actions, focused, below, expanded }: { id: string; leading: React.ReactNode; title: React.ReactNode; detail?: React.ReactNode; meta?: React.ReactNode; onClick?: () => void; actions?: React.ReactNode; focused?: boolean; below?: React.ReactNode; expanded?: boolean }) {
  return <div className="next-up__item" data-next-up-item={id} data-focused={focused || undefined}>
    <span className="next-up__lead">{leading}</span>
    <button type="button" className="next-up__item-main" onClick={onClick} disabled={!onClick} aria-expanded={expanded}>
      <span className="next-up__item-title">{title}</span>
      {detail && <span className="next-up__item-detail">{detail}</span>}
    </button>
    {meta && <span className="next-up__item-meta">{meta}</span>}
    {actions && <span className="next-up__item-actions">{actions}</span>}
    {below && <div className="next-up__item-below">{below}</div>}
  </div>;
}

/**
 * Answer right here (`quickAnswer`): a plain choice's options, or Approve and
 * Deny for this call only. Once sent it says so until the chat moves on.
 */
function QuickAnswerRow({ item, onOpenChat }: { item: NeedsItem; onOpenChat: (id: string) => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const quick = item.quick;
  if (!quick) return null;
  const send = async (what: string, action: 'answered' | 'approved' | 'denied', run: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await run();
      track('next_up_list', action);
      setSent(what);
    } catch (e) {
      useStore.getState().pushToast('error', `Could not answer ${item.title}: ${e instanceof Error ? e.message : String(e)}`, { action: { label: 'Open chat', run: () => onOpenChat(item.sessionId) } });
    } finally {
      setBusy(false);
    }
  };
  if (sent) return <p className="next-up__sent" role="status">{sent}</p>;
  if (quick.kind === 'choice') return <div className="next-up__choices" role="group" aria-label={`Answer ${item.title}`}>
    {quick.options.map((o) => <button key={o.label} type="button" className="next-up__choice" title={o.description} disabled={busy}
      onClick={() => void send(`Answered: ${o.label}`, 'answered', () => window.nekko.answerQuestion(item.sessionId, quick.callId, [{ questionId: quick.questionId, labels: [o.label] }]))}>{o.label}</button>)}
  </div>;
  return <div className="next-up__choices" role="group" aria-label={`Approve or deny ${item.title}`}>
    <button type="button" className="next-up__choice" data-tone="primary" disabled={busy} onClick={() => void send('Approved once', 'approved', () => decideApproval(window.nekko, item.sessionId, quick.callId, true))}>Approve</button>
    <button type="button" className="next-up__choice" disabled={busy} onClick={() => void send('Denied', 'denied', () => decideApproval(window.nekko, item.sessionId, quick.callId, false))}>Deny</button>
  </div>;
}

/**
 * Unfinished chats as one thing to hand over, not a wall of rows: an agent
 * checks them and answers with a list to pick from. The chats themselves stay
 * a click away, on the Next up tab.
 */
function ReviewSection({ unfinished, suggestions, onReview, now, focus, quiet, onOpenChat, onGo }: ReviewGroups & {
  /** Something above already has the primary button. */
  quiet?: boolean;
  now: number; focus?: BriefTarget | null; onOpenChat: (id: string) => void; onGo?: (to: BriefTarget) => void;
}) {
  // Reached from the brief (its count, or Show chats): open on the chats.
  const [open, setOpen] = useState(focus?.section === 'unfinished');
  const chats = [...unfinished, ...suggestions];
  if (!chats.length) return null;
  return <Section section="unfinished" count={chats.length}>
    <p className="next-up__empty">An agent can check what is really left and give you one list to pick from.</p>
    <div className="next-up__review-actions">
      <button type="button" className={quiet ? 'next-up__text-button' : 'btn btn-primary text-xs'} data-review-unfinished title="Opens a new agent with /unfinished. Nothing is sent until you press Send."
        onClick={() => { track('next_up_list', 'handed_off', 'unfinished'); onReview(); }}>Review with an agent</button>
      <button type="button" className="next-up__text-button" data-show-unfinished aria-expanded={onGo ? undefined : open}
        onClick={() => onGo ? onGo({ section: 'unfinished' }) : setOpen((v) => !v)}>{open ? 'Hide chats' : 'Show chats'}</button>
    </div>
    {open && <div className="next-up__review">{chats.map((chat) => <ReviewRow key={chat.sessionId} chat={chat} now={now} focused={focus?.id === chat.sessionId} onOpenChat={onOpenChat} />)}</div>}
  </Section>;
}

function ReviewRow({ chat, now, focused, onOpenChat }: { chat: ReviewChat; now: number; focused: boolean; onOpenChat: (id: string) => void }) {
  const { sessionId, title, steps, suggestions, stopped } = chat;
  const [saving, setSaving] = useState(false);
  const done = async () => {
    setSaving(true);
    try { await useStore.getState().archiveChat(sessionId, true); }
    finally { setSaving(false); }
  };
  return <Item id={sessionId} focused={focused} title={title} onClick={() => onOpenChat(sessionId)} leading={stopped || steps.length
    ? <StatusIcon status={stopped ? 'error' : 'review'} /> : <CompassIcon className="h-3.5 w-3.5" />}
    detail={<span title={`${chat.why}, ${when(chat.at, now)}`}>{stopped ? chat.why : steps[0] ?? suggestions[0]}</span>}
    actions={<button type="button" className="next-up__text-button" data-done disabled={saving} title="Complete and archive this chat. Restore it from Show archived."
      aria-label={`Mark ${title} done and archive chat`} onClick={() => void done()}>{saving ? 'Saving…' : 'Mark done'}</button>} />;
}

function NextTab(props: ReviewGroups & {
  needs: ReturnType<typeof needsYou>; assigned: ReturnType<typeof useAssigned>; sources: ConnectorKind[]; writeBack?: string[];
  notebook: Notebook; setNotebook: (u: (b: Notebook) => Notebook) => void; now: number; focus: BriefTarget | null;
  onOpenChat: (id: string) => void; onHandToAgent: (prompt: string) => void; onOpenSources: () => void;
}) {
  const { needs, unfinished, assigned, sources, notebook, setNotebook, now, focus } = props;
  const open = sortTodos(notebook.todos).filter((t) => !t.done);
  const focused = (id: string) => focus?.id === id;
  return <div className="next-up__list">
    <Section section="needs" count={needs.length}>
      {needs.length === 0 ? <p className="next-up__empty">No agent is waiting on you.</p>
        : needs.map((n) => <Item key={n.sessionId} id={n.sessionId} focused={focused(n.sessionId)} leading={<StatusIcon status="input" />} title={n.title} detail={n.ask}
          meta={waited(now - n.since)} onClick={() => props.onOpenChat(n.sessionId)} below={n.quick && <QuickAnswerRow key={n.quick.callId} item={n} onOpenChat={props.onOpenChat} />} />)}
    </Section>
    <ReviewSection unfinished={unfinished} suggestions={props.suggestions} onReview={props.onReview} now={now} focus={focus} onOpenChat={props.onOpenChat} />
    <Section section="assigned" count={assigned.items.length} actions={sources.length > 0 && <HoverTip label="Refresh tickets" side="bottom">
      <button type="button" className="next-up__icon-button" aria-label="Refresh tickets" disabled={assigned.busy} onClick={() => void assigned.refresh()}><GfRefreshIcon className="h-3.5 w-3.5" /></button>
    </HoverTip>}>
      {sources.length === 0 ? <p className="next-up__empty">No task tools in Next up. <button type="button" className="next-up__link" onClick={props.onOpenSources}>Add a source</button></p>
        : assigned.items.length === 0 && assigned.busy ? <p className="next-up__empty">Reading your tickets…</p>
        : assigned.items.length === 0 && !assigned.errors.length ? <p className="next-up__empty">No open tickets assigned to you.</p>
        : assigned.items.slice(0, 40).map(({ source, task }) => <TicketRow key={`${source}:${task.id}`} source={source} task={task} now={now} focused={focused(`${source}:${task.id}`)}
          canUpdate={!!props.writeBack?.includes(source)} onDone={() => assigned.drop(source, task.id)} onHandToAgent={props.onHandToAgent} />)}
      {assigned.errors.map((e) => <p key={e.source} className="next-up__empty" role="status">{sourceLabel(e.source)}: {e.error}</p>)}
    </Section>
    <Section section="todos" count={open.length}>
      {open.length === 0 ? <p className="next-up__empty">Nothing on your list. Add to-dos in the To-dos tab.</p>
        : open.slice(0, 8).map((t) => <Item key={t.id} id={t.id} focused={focused(t.id)} leading={<TodoCheck done={false} label={t.text} onChange={() => { track('todos', 'done', 'list'); setNotebook((b) => ({ ...b, todos: b.todos.map((x) => x.id === t.id ? { ...x, done: true, doneAt: Date.now() } : x) })); }} />}
          title={t.text} detail={hasWhen(t) ? <TodoWhen todo={t} now={now} /> : undefined} meta={t.due ? <DueTag due={t.due} now={now} /> : undefined} />)}
    </Section>
  </div>;
}

/** A ticket assigned to you: its due day, Hand off, and Done and Comment once updates are on for its tool. */
function TicketRow({ source, task, now, focused, canUpdate, onDone, onHandToAgent }: {
  source: ConnectorKind; task: ConnectorResource; now: number; focused: boolean; canUpdate: boolean; onDone: () => void; onHandToAgent: (prompt: string) => void;
}) {
  const id = `${source}:${task.id}`;
  const due = task.due ? dueWords(task.due, now) : undefined;
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const label = sourceLabel(source);
  const update = async (action: 'done' | 'comment') => {
    setBusy(true);
    try {
      await window.nekko.updateTicket(source, task.id, action, action === 'comment' ? comment : undefined);
      track('next_up_list', action === 'done' ? 'marked_done' : 'commented', source);
      if (action === 'done') { useStore.getState().pushToast('success', `Marked done in ${label}.`); onDone(); }
      else { useStore.getState().pushToast('success', `Comment added in ${label}.`); setComment(''); setCommenting(false); }
    } catch (e) {
      useStore.getState().pushToast('error', (e as Error).message || `${label} didn't take the change.`);
    } finally { setBusy(false); }
  };
  return <Item id={id} focused={focused} leading={<ConnectorIcon kind={source} size={14} />} title={task.title} detail={task.subtitle ?? label}
    meta={due && <span className="next-up__due" data-tone={due.tone}>{due.words[0].toUpperCase() + due.words.slice(1)}</span>}
    onClick={task.url ? () => { track('next_up_list', 'opened_ticket', source); window.open(task.url, '_blank', 'noopener'); } : undefined}
    actions={<>
      {canUpdate && <HoverTip label={`Mark done in ${label}`} side="left">
        <button type="button" className="next-up__icon-button" aria-label={`Mark ${task.title} done in ${label}`} disabled={busy} onClick={() => void update('done')}><CheckIcon className="h-3.5 w-3.5" /></button>
      </HoverTip>}
      {canUpdate && <HoverTip label={`Comment in ${label}`} side="left">
        <button type="button" className="next-up__icon-button" aria-label={`Comment on ${task.title}`} aria-expanded={commenting} disabled={busy} onClick={() => setCommenting((v) => !v)}><PencilIcon className="h-3.5 w-3.5" /></button>
      </HoverTip>}
      <HoverTip label="Hand to an agent" side="left"><button type="button" className="next-up__text-button" onClick={() => { track('next_up_list', 'handed_off', source); onHandToAgent(taskPrompt(source, task)); }}>Hand off</button></HoverTip>
    </>}
    below={commenting && <div className="next-up__comment">
      <textarea className="quiet-field" rows={2} autoFocus placeholder={`Comment in ${label}`} aria-label={`Comment on ${task.title}`} value={comment} onChange={(e) => setComment(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && comment.trim()) { e.preventDefault(); void update('comment'); } if (e.key === 'Escape') setCommenting(false); }} />
      <div className="next-up__comment-actions">
        <button type="button" className="next-up__text-button" onClick={() => setCommenting(false)}>Cancel</button>
        <button type="button" className="next-up__choice" data-tone="primary" disabled={busy || !comment.trim()} onClick={() => void update('comment')}>Comment</button>
      </div>
    </div>} />;
}

/* ---------- To-dos ---------- */

function TodoCheck({ done, label, onChange }: { done: boolean; label: string; onChange: () => void }) {
  return <button type="button" role="checkbox" aria-checked={done} aria-label={done ? `Mark ${label} not done` : `Mark ${label} done`} className="next-up__check" data-done={done || undefined} onClick={onChange}>
    {done && <CheckIcon className="h-3 w-3" />}
  </button>;
}

function Capture({ placeholder, onAdd, multiline = false }: { placeholder: string; onAdd: (text: string) => void; multiline?: boolean }) {
  const [text, setText] = useState('');
  const submit = () => { const t = text.trim(); if (!t) return; onAdd(t); setText(''); };
  return multiline
    ? <div className="next-up__capture next-up__capture--note">
        <textarea className="quiet-field" rows={3} placeholder={placeholder} aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} />
        <button type="button" className="btn" disabled={!text.trim()} onClick={submit}>Save note</button>
      </div>
    : <input className="quiet-field next-up__capture" placeholder={placeholder} aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />;
}

/** Removal with Undo in a toast (design-system.md): the row goes now and comes back on Undo. */
function removeWithUndo(label: string, item: { id: string }, key: 'todos' | 'notes', setNotebook: (u: (b: Notebook) => Notebook) => void) {
  track(key, 'deleted');
  let at = -1;
  setNotebook((b) => { const list = b[key] as Array<{ id: string }>; at = list.findIndex((x) => x.id === item.id); return { ...b, [key]: list.filter((x) => x.id !== item.id) }; });
  // Undo puts it back where it was.
  useStore.getState().pushToast('info', `${label} deleted.`, { action: { label: 'Undo', run: () => setNotebook((b) => {
    const list = (b[key] as Array<{ id: string }>).filter((x) => x.id !== item.id);
    list.splice(at < 0 ? list.length : Math.min(at, list.length), 0, item);
    return { ...b, [key]: list };
  }) } });
}

/** What a connected to-do or notes app has, under the person's own list: read only, a click opens it in the app. */
function AppSections({ role, apps, loaded, now, onOpenSources }: { role: 'todos' | 'notes'; apps: ConnectorKind[]; loaded: ReturnType<typeof useAssigned>; now: number; onOpenSources: () => void }) {
  const feature = role === 'todos' ? 'todos' : 'notes';
  return <>
    {apps.map((source) => {
      const items = loaded.items.filter((i) => i.source === source);
      const error = loaded.errors.find((e) => e.source === source)?.error;
      const label = sourceLabel(source);
      return <section key={source} className="next-up__section" data-next-up-app={source} aria-label={label}>
        <h3 className="next-up__section-head"><ConnectorIcon kind={source} size={12} /><span>{label}</span>{items.length > 0 && <span className="next-up__section-count">{items.length}</span>}</h3>
        {error ? <p className="next-up__empty" role="status">{error}</p>
          : items.length === 0 ? <p className="next-up__empty">{loaded.busy ? `Reading ${label}…` : role === 'todos' ? `Nothing open in ${label}.` : `Nothing in ${label} yet.`}</p>
          : items.slice(0, 25).map(({ task }) => {
            const due = task.due ? dueWords(task.due, now) : undefined;
            return <Item key={task.id} id={`${source}:${task.id}`} leading={<ConnectorIcon kind={source} size={14} />} title={task.title} detail={task.subtitle}
              meta={due && <span className="next-up__due" data-tone={due.tone}>{due.words[0].toUpperCase() + due.words.slice(1)}</span>}
              onClick={task.url ? () => { track(feature, 'opened_app_item', source); window.open(task.url, '_blank', 'noopener'); } : undefined} />;
          })}
      </section>;
    })}
    <p className="next-up__apps-add">
      <button type="button" className="next-up__link" onClick={onOpenSources}>{role === 'todos' ? 'Add a to-do app' : 'Add a notes app'}</button>
      {apps.length === 0 && <span>, such as {role === 'todos' ? 'Todoist' : 'Google Docs'}. Yours above stay the default.</span>}
    </p>
  </>;
}

type SetNotebook = (u: (b: Notebook) => Notebook) => void;

/** Where a dragged row would land on `target`: its top quarter before it, its bottom quarter after, the middle inside. */
function dropWhere(e: React.DragEvent<HTMLElement>, todos: Todo[], id: string, target: string): DropWhere | null {
  const box = e.currentTarget.getBoundingClientRect();
  const y = box.height ? (e.clientY - box.top) / box.height : 0.5;
  const order: DropWhere[] = y < 0.25 ? ['before'] : y > 0.75 ? ['after'] : ['inside', y < 0.5 ? 'before' : 'after'];
  return order.find((w) => canMoveTodo(todos, id, target, w)) ?? null;
}

const hasWhen = (t: Todo) => !t.done && !!(t.remindAt || t.repeat);

/** A to-do's reminder and repeat, in words for its row (its due day is the row's tag). */
function TodoWhen({ todo, now }: { todo: Todo; now: number }) {
  return <span className="next-up__todo-when">
    {todo.remindAt && <span><BellIcon className="h-3 w-3" aria-hidden />{reminderWords(todo.remindAt, now)}</span>}
    {todo.repeat && <span><RepeatIcon className="h-3 w-3" aria-hidden />{repeatWords(todo.repeat)}</span>}
  </span>;
}

function DueTag({ due, now }: { due?: string; now: number }) {
  const words = due ? dueWords(due, now) : undefined;
  return words ? <span className="next-up__due" data-tone={words.tone}>{words.words[0].toUpperCase() + words.words.slice(1)}</span> : null;
}

const REPEAT_CHOICES: Array<{ value: TodoEvery | ''; label: string }> = [
  { value: '', label: 'Does not repeat' }, { value: 'day', label: 'Daily' }, { value: 'weekday', label: 'Weekdays' },
  { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }, { value: 'year', label: 'Yearly' },
];

/** One to-do's due day, reminder, repeat and a new sub-to-do, under its row. */
function TodoDetails({ todo, depth, now, setNotebook, onClose }: { todo: Todo; depth: number; now: number; setNotebook: SetNotebook; onClose: () => void }) {
  const change = (patch: Partial<Todo>, action: 'due_set' | 'reminder_set' | 'repeat_set') => {
    track('todos', action);
    setNotebook((b) => ({ ...b, todos: b.todos.map((t) => {
      if (t.id !== todo.id) return t;
      const next: Todo = { ...t, ...patch };
      for (const k of Object.keys(patch) as Array<keyof Todo>) if (patch[k] === undefined) delete next[k];
      // A reminder on a day with no due day is due that day; a repeat needs a day to count from.
      if (next.remindAt && !next.due) next.due = dayInput(next.remindAt);
      if (next.repeat && !next.due && !next.remindAt) next.due = dayInput(now);
      return next;
    }) }));
  };
  const addSub = (text: string) => {
    track('todos', 'nested');
    setNotebook((b) => {
      const below = descendants(b.todos, todo.id);
      let at = b.todos.findIndex((t) => t.id === todo.id);
      if (at < 0) return b;
      b.todos.forEach((t, i) => { if (below.has(t.id)) at = Math.max(at, i); });
      const sub: Todo = { id: newId(), text, done: false, createdAt: Date.now(), parentId: todo.id };
      return { ...b, todos: [...b.todos.slice(0, at + 1), sub, ...b.todos.slice(at + 1)] };
    });
  };
  const every = todo.repeat?.every;
  return <div className="next-up__todo-details" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
    <label className="next-up__field"><span>Due</span>
      <input type="date" className="quiet-field" value={todo.due ?? ''} onChange={(e) => change({ due: e.target.value || undefined }, 'due_set')} />
    </label>
    <label className="next-up__field"><span>Remind me</span>
      <input type="datetime-local" className="quiet-field" value={todo.remindAt ? momentInput(todo.remindAt) : ''}
        onChange={(e) => { const at = e.target.value ? new Date(e.target.value).getTime() : NaN; change({ remindAt: Number.isFinite(at) ? at : undefined }, 'reminder_set'); }} />
    </label>
    <label className="next-up__field"><span>Repeat</span>
      <span className="next-up__field-row">
        <select className="quiet-field" value={every ?? ''} onChange={(e) => change({ repeat: e.target.value ? { every: e.target.value as TodoEvery, interval: todo.repeat?.interval ?? 1 } : undefined }, 'repeat_set')}>
          {REPEAT_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        {every && every !== 'weekday' && <>
          <span>every</span>
          <input type="number" min={1} max={99} className="quiet-field next-up__interval" aria-label={`Every how many ${every}s`} value={todo.repeat?.interval ?? 1}
            onChange={(e) => { const n = Math.max(1, Math.min(99, Math.round(Number(e.target.value) || 1))); change({ repeat: { every, interval: n } }, 'repeat_set'); }} />
          <span>{(todo.repeat?.interval ?? 1) === 1 ? every : `${every}s`}</span>
        </>}
      </span>
    </label>
    {todo.repeat && <p className="next-up__menu-hint">Checking it off moves it to its next time.</p>}
    {depth < MAX_TODO_DEPTH - 1 && <Capture placeholder="Add a step under this" onAdd={addSub} />}
  </div>;
}

function TodoItem({ row, now, setNotebook, editing, onEdit, dragging, drop, dragProps }: {
  row: TodoRow; now: number; setNotebook: SetNotebook; editing: boolean; onEdit: (open: boolean) => void;
  dragging: boolean; drop: DropWhere | null; dragProps: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
}) {
  const t = row.todo;
  const toggle = () => {
    track('todos', t.done ? 'undone' : 'done');
    setNotebook((b) => ({ ...b, todos: b.todos.map((x) => x.id === t.id ? { ...x, done: !t.done, doneAt: t.done ? undefined : Date.now() } : x) }));
  };
  const keys = (e: React.KeyboardEvent) => {
    if (!e.altKey || t.done || (e.target as HTMLElement).closest('input, select, textarea')) return;
    const move = { ArrowUp: (ts: Todo[]) => shiftTodo(ts, t.id, -1), ArrowDown: (ts: Todo[]) => shiftTodo(ts, t.id, 1), ArrowRight: (ts: Todo[]) => indentTodo(ts, t.id), ArrowLeft: (ts: Todo[]) => outdentTodo(ts, t.id) }[e.key];
    if (!move) return;
    e.preventDefault();
    track('todos', e.key === 'ArrowUp' || e.key === 'ArrowDown' ? 'reordered' : 'nested', 'keys');
    setNotebook((b) => ({ ...b, todos: move(b.todos) }));
  };
  return <div className="next-up__todo" role="listitem" style={{ '--todo-depth': row.depth } as React.CSSProperties} data-drop={drop ?? undefined} data-dragging={dragging || undefined} onKeyDown={keys} {...dragProps}>
    {!t.done && <span className="next-up__grip" aria-hidden title="Drag to move, or Alt and the arrow keys"><GripIcon className="h-3 w-3" /></span>}
    <Item id={t.id}
      leading={<TodoCheck done={t.done} label={t.text} onChange={toggle} />}
      title={<span className={t.done ? 'next-up__done' : undefined}>{t.text}</span>}
      detail={hasWhen(t) ? <TodoWhen todo={t} now={now} /> : undefined}
      meta={!t.done && t.due ? <DueTag due={t.due} now={now} /> : undefined}
      onClick={t.done ? undefined : () => onEdit(!editing)} expanded={t.done ? undefined : editing}
      actions={<HoverTip label="Delete" side="left"><button type="button" className="next-up__icon-button" aria-label={`Delete ${t.text}`} onClick={() => removeTodo(t, setNotebook)}><GfCloseIcon className="h-3.5 w-3.5" /></button></HoverTip>}
      below={editing && !t.done && <TodoDetails todo={t} depth={row.depth} now={now} setNotebook={setNotebook} onClose={() => onEdit(false)} />} />
  </div>;
}

/** Deletes a to-do with its sub-to-dos; Undo puts them all back where they were. */
function removeTodo(todo: Todo, setNotebook: SetNotebook) {
  track('todos', 'deleted');
  let removed: Array<{ at: number; todo: Todo }> = [];
  setNotebook((b) => {
    const gone = new Set([todo.id, ...descendants(b.todos, todo.id)]);
    removed = b.todos.flatMap((t, at) => (gone.has(t.id) ? [{ at, todo: t }] : []));
    return { ...b, todos: b.todos.filter((t) => !gone.has(t.id)) };
  });
  const subs = removed.length - 1;
  useStore.getState().pushToast('info', subs > 0 ? `To-do and ${subs === 1 ? 'its step' : `its ${subs} steps`} deleted.` : 'To-do deleted.', { action: { label: 'Undo', run: () => setNotebook((b) => {
    const todos = b.todos.filter((t) => !removed.some((r) => r.todo.id === t.id));
    for (const r of removed) todos.splice(Math.min(r.at, todos.length), 0, r.todo);
    return { ...b, todos };
  }) } });
}

function TodosTab({ notebook, setNotebook, apps, loaded, now, onOpenSources }: { notebook: Notebook; setNotebook: SetNotebook; apps: ConnectorKind[]; loaded: ReturnType<typeof useAssigned>; now: number; onOpenSources: () => void }) {
  const { open, done } = todoRows(notebook.todos);
  const [editing, setEditing] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over?: string; where?: DropWhere } | null>(null);
  const dragProps = (t: Todo): React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean } => t.done ? {} : {
    draggable: true,
    onDragStart: (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.text); setDrag({ id: t.id }); },
    onDragEnd: () => setDrag(null),
    onDragOver: (e) => {
      if (!drag || drag.id === t.id) return;
      const where = dropWhere(e, notebook.todos, drag.id, t.id);
      if (!where) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (drag.over !== t.id || drag.where !== where) setDrag({ ...drag, over: t.id, where });
    },
    onDragLeave: (e) => { if (drag?.over === t.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag({ id: drag.id }); },
    onDrop: (e) => {
      e.preventDefault();
      if (!drag) return;
      const where = dropWhere(e, notebook.todos, drag.id, t.id);
      if (where) {
        track('todos', where === 'inside' ? 'nested' : 'reordered', 'drag');
        const id = drag.id;
        setNotebook((b) => ({ ...b, todos: moveTodo(b.todos, id, t.id, where) }));
      }
      setDrag(null);
    },
  };
  const item = (row: TodoRow) => <TodoItem key={row.todo.id} row={row} now={now} setNotebook={setNotebook} editing={editing === row.todo.id}
    onEdit={(on) => setEditing(on ? row.todo.id : null)} dragging={drag?.id === row.todo.id} drop={drag?.over === row.todo.id ? drag.where ?? null : null} dragProps={dragProps(row.todo)} />;
  return <div className="next-up__list">
    <Capture placeholder="Add a to-do" onAdd={(text) => { track('todos', 'added'); setNotebook((b) => ({ ...b, todos: [...b.todos, { id: newId(), text, done: false, createdAt: Date.now() }] })); }} />
    {open.length + done.length === 0 ? <p className="next-up__empty">No to-dos yet. Type one above and press Enter, or ask an agent to remind you of something.</p>
      : <div role="list" aria-label="Your to-dos">{open.map(item)}{done.map(item)}</div>}
    <AppSections role="todos" apps={apps} loaded={loaded} now={now} onOpenSources={onOpenSources} />
  </div>;
}

/* ---------- Notes ---------- */

function NotesTab({ notebook, setNotebook, now, apps, loaded, onOpenSources }: { notebook: Notebook; setNotebook: SetNotebook; now: number; apps: ConnectorKind[]; loaded: ReturnType<typeof useAssigned>; onOpenSources: () => void }) {
  const [drag, setDrag] = useState<{ id: string; over?: string; where?: 'before' | 'after' } | null>(null);
  const move = (id: string, target: string, where: 'before' | 'after', how: string) => { track('notes', 'reordered', how); setNotebook((b) => ({ ...b, notes: moveNote(b.notes, id, target, where) })); };
  return <div className="next-up__list">
    <Capture multiline placeholder="Write a note" onAdd={(text) => { track('notes', 'added'); setNotebook((b) => ({ ...b, notes: [{ id: newId(), text, createdAt: Date.now(), updatedAt: Date.now() }, ...b.notes] })); }} />
    {notebook.notes.length === 0 ? <p className="next-up__empty">No notes yet. They stay on this computer.</p>
      : <div role="list" aria-label="Your notes">{notebook.notes.map((n, i) => <NoteRow key={n.id} note={n} now={now} setNotebook={setNotebook}
        drop={drag?.over === n.id ? drag.where : undefined} dragging={drag?.id === n.id}
        onShift={(dir) => { const other = notebook.notes[i + dir]; if (other) move(n.id, other.id, dir < 0 ? 'before' : 'after', 'keys'); }}
        dragProps={{
          onDragOver: (e) => {
            if (!drag || drag.id === n.id) return;
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            const where = e.clientY - box.top < box.height / 2 ? 'before' : 'after';
            if (drag.over !== n.id || drag.where !== where) setDrag({ ...drag, over: n.id, where });
          },
          onDrop: (e) => { e.preventDefault(); if (drag?.where && drag.over === n.id) move(drag.id, n.id, drag.where, 'drag'); setDrag(null); },
        }}
        onGrab={(on) => setDrag(on ? { id: n.id } : null)} />)}</div>}
    <AppSections role="notes" apps={apps} loaded={loaded} now={now} onOpenSources={onOpenSources} />
  </div>;
}

function NoteRow({ note, now, setNotebook, drop, dragging, dragProps, onGrab, onShift }: {
  note: Notebook['notes'][number]; now: number; setNotebook: SetNotebook; drop?: 'before' | 'after'; dragging: boolean;
  dragProps: React.HTMLAttributes<HTMLDivElement>; onGrab: (on: boolean) => void; onShift: (dir: -1 | 1) => void;
}) {
  const [draft, setDraft] = useState(note.text);
  useEffect(() => setDraft(note.text), [note.text]);
  const save = () => { const t = draft.trim(); if (t && t !== note.text) { track('notes', 'edited'); setNotebook((b) => ({ ...b, notes: b.notes.map((x) => x.id === note.id ? { ...x, text: t, updatedAt: Date.now() } : x) })); } };
  return <div className="next-up__note" role="listitem" data-next-up-item={note.id} data-drop={drop} data-dragging={dragging || undefined} {...dragProps}>
    <textarea className="next-up__note-text" aria-label="Note" value={draft} rows={Math.min(8, Math.max(2, draft.split('\n').length))} onChange={(e) => setDraft(e.target.value)} onBlur={save} />
    <div className="next-up__note-meta">
      {/* Only the grip drags, so selecting the note's text still works. */}
      <button type="button" className="next-up__grip next-up__grip--note" draggable aria-label="Move note: drag, or Alt+Up and Alt+Down"
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', note.text.slice(0, 80)); onGrab(true); }} onDragEnd={() => onGrab(false)}
        onKeyDown={(e) => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); onShift(e.key === 'ArrowUp' ? -1 : 1); } }}>
        <GripIcon className="h-3 w-3" />
      </button>
      <span>{when(note.updatedAt, now).replace(/^on /, '')}</span>
      <button type="button" className="next-up__text-button ml-auto" onClick={() => removeWithUndo('Note', note, 'notes', setNotebook)}>Delete</button>
    </div>
  </div>;
}

/* ---------- Sources and position ---------- */

function NextUpMenu({ anchor, prefs, setPrefs, connectors, me, onClose }: { anchor: React.RefObject<HTMLButtonElement | null>; prefs: NextUpPrefs; setPrefs: NextUpPanelProps['setPrefs']; connectors: ConnectorConfig[] | undefined; me: Partial<Record<ConnectorKind, string[]>>; onClose: () => void }) {
  const connected = new Set((connectors ?? []).filter((c) => c.connected).map((c) => c.kind));
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect(), p = pop.current?.getBoundingClientRect();
      if (a && p) setPos({ left: Math.max(8, Math.min(a.right - p.width, innerWidth - p.width - 8)), top: Math.max(8, Math.min(a.bottom + 6, innerHeight - p.height - 8)) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);
  useEffect(() => {
    const outside = (e: PointerEvent) => { if (!pop.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { onClose(); anchor.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
  }, [anchor, onClose]);
  const tools = CONNECTOR_CATALOG.filter((c) => isTaskConnector(c.kind) && !c.personal && here(c.kind));
  const toolsFor = (kinds: ConnectorKind[]) => CONNECTOR_CATALOG.filter((c) => kinds.includes(c.kind));
  const setSource = (kind: string, on: boolean) => { track('next_up', on ? 'source_on' : 'source_off', kind); setPrefs((p) => {
    const next = new Set(p.hiddenSources ?? []);
    if (on) next.delete(kind); else next.add(kind);
    return { ...p, hiddenSources: [...next] };
  }); };
  const setWriteBack = (kind: string, on: boolean) => { track('next_up', on ? 'updates_on' : 'updates_off', kind); setPrefs((p) => {
    const next = new Set(p.writeBack ?? []);
    if (on) next.add(kind); else next.delete(kind);
    return { ...p, writeBack: next.size ? [...next] : undefined };
  }); };
  return createPortal(<div ref={pop} role="dialog" aria-label="Next up sources and position" className="next-up__menu" style={pos} data-next-up-menu>
    <p className="quiet-group-label-dense">Position</p>
    <QuietTabs<MonitorsSide> role="radiogroup" label="Position" value={prefs.side} onChange={(side) => { track('next_up', 'moved', side); setPrefs((p) => ({ ...p, side })); }}
      items={(['left', 'right', 'top', 'bottom'] as const).map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))} />
    <p className="quiet-group-label-dense next-up__menu-group">Brief</p>
    <div className="next-up__source" data-next-up-model-brief>
      <span className="next-up__source-name">Write it with your model</span>
      <Toggle value={!!prefs.modelBrief} onChange={(on) => { track('model_brief', on ? 'turned_on' : 'turned_off'); setPrefs((p) => ({ ...p, modelBrief: on || undefined })); }} label="Write the brief with your model" />
    </div>
    <p className="next-up__menu-hint">Sends the waiting and stopped chats' titles and asks, and your ticket titles, to your default model. To-dos and notes stay out.</p>
    <p className="quiet-group-label-dense next-up__menu-group">Sources</p>
    <div className="next-up__source"><span className="next-up__source-name">Your agents</span><span className="next-up__source-meta">Always on</span></div>
    {[...tools, { heading: 'To-do apps' } as const, ...toolsFor(TODO_APPS), { heading: 'Notes apps' } as const, ...toolsFor(NOTE_APPS)].map((c) => {
      if ('heading' in c) return <p key={c.heading} className="quiet-group-label-dense next-up__menu-group">{c.heading}</p>;
      const shown = connected.has(c.kind) && !(prefs.hiddenSources ?? []).includes(c.kind);
      const who = me[c.kind]?.join(', ');
      return <React.Fragment key={c.kind}>
        <div className="next-up__source" data-next-up-source={c.kind}>
          <ConnectorIcon kind={c.kind} size={14} />
          <span className="next-up__source-name">{c.label}</span>
          {/* Whose tasks these are: the account the connector signed in as. */}
          {shown && who && <span className="next-up__source-meta" title={`Tasks assigned to ${who}`}>as {who}</span>}
          {connected.has(c.kind)
            ? <Toggle value={!(prefs.hiddenSources ?? []).includes(c.kind)} onChange={(on) => setSource(c.kind, on)} label={`Show ${c.label} in Next up`} />
            : <button type="button" className="next-up__text-button" onClick={() => { onClose(); openConnectorAccounts(); }}>Connect</button>}
        </div>
        {shown && WRITABLE_SOURCES.includes(c.kind) && <div className="next-up__source next-up__source--sub" data-next-up-write-back={c.kind}>
          <span className="next-up__source-name">Mark done and comment from here</span>
          <Toggle value={!!prefs.writeBack?.includes(c.kind)} onChange={(on) => setWriteBack(c.kind, on)} label={`Let Next up update ${c.label}`} />
        </div>}
      </React.Fragment>;
    })}
    <p className="next-up__menu-hint">Tickets are the ones assigned to the account each tool is connected as. Updates are off until you turn them on for a tool. To-do and notes apps show under your own lists, which stay on this computer.</p>
  </div>, document.body);
}
