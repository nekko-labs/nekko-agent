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
import { CheckIcon, CompassIcon, DocTextIcon, DotsIcon, PencilIcon, SunIcon } from '../icons.js';
import { WhatIDidTab } from './WhatIDidTab.js';
import { FeatureFeedback } from './FeatureFeedback.js';
import { track, type Feature } from '../usage.js';
import { decideApproval } from './agent-console/approval-decision.js';
import { GfCloseIcon, GfRefreshIcon } from '../gentleface-icons.js';
import {
  NEXT_UP_SECTION_LABEL, NEXT_UP_TAB_LABEL, NEXT_UP_TABS, WRITABLE_SOURCES, briefFacts, composeBrief, dueWords, needsYou, newId, readNotebook, sortAssigned, sortTodos, sourceLabel, unfinishedWork, waited, when, writeNotebook, notebookOps, NOTEBOOK_KEY,
  type AssignedItem, type BriefPart, type BriefTarget, type NeedsItem, type NextUpPrefs, type NextUpSection, type NextUpTab, type Notebook,
} from '../nextUp.js';
import './nextUpPanel.css';

/** Each tab as usage reports and "Like this feature?" name it. */
const TAB_FEATURE: Record<NextUpTab, Feature> = { brief: 'next_up_brief', next: 'next_up_list', did: 'what_i_did', todos: 'todos', notes: 'notes' };

const TAB_ICON: Record<NextUpTab, (p: { className?: string }) => React.ReactElement> = { brief: SunIcon, next: CompassIcon, did: DocTextIcon, todos: CheckIcon, notes: PencilIcon };

export interface NextUpPanelProps {
  prefs: NextUpPrefs;
  setPrefs: (update: (p: NextUpPrefs) => NextUpPrefs) => void;
  pending: Record<string, PendingInput>;
  sessions: SessionSummary[];
  running: ReadonlySet<string>;
  onOpenChat: (id: string) => void;
  /** Start a chat on a ticket: a new agent with the ticket in its message box, nothing sent yet. */
  onHandToAgent: (prompt: string) => void;
}

const DEFAULT_WIDTH = 320, MIN_WIDTH = 260, MAX_WIDTH = 560;
const DEFAULT_HEIGHT = 300, MIN_HEIGHT = 180, MAX_HEIGHT = 560;

/* ---------- to-dos and notes, kept by the engine ---------- */

/*
 * The engine keeps the notebook (`notebook:get` / `notebook:update`, #5366) so
 * every window, a paired phone and synced computers share it. Each edit goes
 * up as per-item changes; `notebook:changed` brings everyone's back. Notes the
 * panel kept in this window's storage before move over once. With no engine to
 * answer (an older one), the panel keeps the notebook here as before.
 */
const listeners = new Set<(b: Notebook) => void>();
let book: Notebook | null = null;
let started = false;
const storage = () => (typeof localStorage === 'undefined' ? undefined : localStorage);
const engine = () => {
  const n = typeof window === 'undefined' ? undefined : window.nekko;
  return n?.notebook && n.updateNotebook ? n : null;
};
function currentBook(): Notebook { return book ??= readNotebook(storage()); }
function show(next: Notebook) { book = next; for (const l of listeners) l(next); }
function refetch() { void engine()?.notebook?.().then(show, () => undefined); }

function start() {
  const n = engine();
  if (started || !n) return;
  started = true;
  n.onNotebookChanged?.(show);
  void n.notebook!().then(async (kept) => {
    const local = readNotebook(storage());
    const moving = notebookOps({ todos: [], notes: [] }, local)
      .filter((op) => op.op === 'put' && !(op.item.kind === 'todo' ? kept.todos : kept.notes).some((x) => x.id === op.item.id));
    if (moving.length) kept = await n.updateNotebook!(moving);
    if (local.todos.length || local.notes.length) storage()?.removeItem(NOTEBOOK_KEY);
    show(kept);
  }).catch(() => { started = false; });
}

function saveBook(next: Notebook) {
  const prev = currentBook();
  const n = engine();
  if (!n) { book = next; writeNotebook(storage(), next); for (const l of listeners) l(next); return; }
  show(next);
  const ops = notebookOps(prev, next);
  // A refused change shows what the engine kept instead.
  if (ops.length) void n.updateNotebook!(ops).then(show, refetch);
}

export function useNotebook(): [Notebook, (update: (b: Notebook) => Notebook) => void] {
  const [value, setValue] = useState(currentBook);
  useEffect(() => {
    start();
    listeners.add(setValue);
    // Another window of the app wrote it.
    const external = (e: StorageEvent) => { if (engine()) return; if (e.key === null || e.key.startsWith('nekko.nextUp')) { book = readNotebook(storage()); setValue(book); } };
    window.addEventListener('storage', external);
    return () => { listeners.delete(setValue); window.removeEventListener('storage', external); };
  }, []);
  return [value, useCallback((update) => saveBook(update(currentBook())), [])];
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
  const unfinished = useMemo(() => unfinishedWork(sessions, running, needs, now), [sessions, running, needs, now]);
  const brief = useMemo(() => composeBrief({ needs, unfinished, assigned: assigned.items, todos: notebook.todos, now, name: userName }), [needs, unfinished, assigned.items, notebook.todos, now, userName]);
  const facts = useMemo(() => briefFacts({ needs, unfinished, assigned: assigned.items }), [needs, unfinished, assigned.items]);
  const written = useModelBrief(!!prefs.modelBrief && prefs.show && prefs.tab === 'brief', facts);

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
          {prefs.tab === 'brief' && <BriefTab brief={brief} written={written} now={now} needs={needs} onGo={go} onOpenChat={props.onOpenChat} />}
          {prefs.tab === 'next' && <NextTab needs={needs} unfinished={unfinished} assigned={assigned} sources={sources} writeBack={prefs.writeBack} notebook={notebook} setNotebook={setNotebook} now={now} focus={focus}
            onOpenChat={props.onOpenChat} onHandToAgent={props.onHandToAgent} onOpenSources={() => setMenu(true)} />}
          {prefs.tab === 'did' && <WhatIDidTab onOpenChat={props.onOpenChat} />}
          {prefs.tab === 'todos' && <TodosTab notebook={notebook} setNotebook={setNotebook} apps={todoApps} loaded={todoItems} now={now} onOpenSources={() => setMenu(true)} />}
          {prefs.tab === 'notes' && <NotesTab notebook={notebook} setNotebook={setNotebook} now={now} apps={noteApps} loaded={noteItems} onOpenSources={() => setMenu(true)} />}
        </div>
        <FeatureFeedback key={`feedback-${prefs.tab}`} className="next-up__foot" feature={TAB_FEATURE[prefs.tab]} label={NEXT_UP_TAB_LABEL[prefs.tab]} />
      </div>
    </aside>
  );
}

/* ---------- Brief ---------- */

/** Briefs the model wrote, by the facts they were written from, for this run of the app. */
const writtenBriefs = new Map<string, string | null>();

/**
 * The brief in the default model's words (`nextUp:brief`), once the facts
 * have held still for a moment. `undefined` while off, writing or failed:
 * the composed brief shows meanwhile.
 */
function useModelBrief(on: boolean, facts: string): string | undefined {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!on || !facts || writtenBriefs.has(facts)) return;
    const t = setTimeout(() => {
      writtenBriefs.set(facts, null);
      void window.nekko.writeBrief(facts).then((text) => { writtenBriefs.set(facts, text || null); bump((n) => n + 1); }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
  }, [on, facts]);
  return on && facts ? writtenBriefs.get(facts) ?? undefined : undefined;
}

function BriefTab({ brief, written, now, needs, onGo, onOpenChat }: { brief: ReturnType<typeof composeBrief>; written?: string; now: number; needs: ReturnType<typeof needsYou>; onGo: (to: BriefTarget) => void; onOpenChat: (id: string) => void }) {
  const first = needs[0];
  // The model's sentences stand in for the composed ones; the counts above and the way out below stay.
  const paragraphs: BriefPart[][] = written ? [[written]] : brief.paragraphs;
  return <div className="next-up__brief" data-next-up-brief>
    <h2 className="next-up__greeting">{brief.greeting}</h2>
    <p className="next-up__date">{new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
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

function Item({ id, leading, title, detail, meta, onClick, actions, focused, below }: { id: string; leading: React.ReactNode; title: React.ReactNode; detail?: React.ReactNode; meta?: React.ReactNode; onClick?: () => void; actions?: React.ReactNode; focused?: boolean; below?: React.ReactNode }) {
  return <div className="next-up__item" data-next-up-item={id} data-focused={focused || undefined}>
    <span className="next-up__lead">{leading}</span>
    <button type="button" className="next-up__item-main" onClick={onClick} disabled={!onClick}>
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

function NextTab(props: {
  needs: ReturnType<typeof needsYou>; unfinished: ReturnType<typeof unfinishedWork>; assigned: ReturnType<typeof useAssigned>; sources: ConnectorKind[]; writeBack?: string[];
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
    {unfinished.length > 0 && <Section section="unfinished" count={unfinished.length}>
      {unfinished.map((u) => <Item key={u.sessionId} id={u.sessionId} focused={focused(u.sessionId)} leading={<StatusIcon status="error" />} title={u.title} detail={`${u.why} ${when(u.at, now)}`}
        onClick={() => props.onOpenChat(u.sessionId)} />)}
    </Section>}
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
        : open.slice(0, 8).map((t) => <Item key={t.id} id={t.id} focused={focused(t.id)} leading={<TodoCheck done={false} label={t.text} onChange={() => { track('todos', 'done', 'list'); setNotebook((b) => ({ ...b, todos: b.todos.map((x) => x.id === t.id ? { ...x, done: true, doneAt: Date.now() } : x) })); }} />} title={t.text} />)}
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
  setNotebook((b) => ({ ...b, [key]: (b[key] as Array<{ id: string }>).filter((x) => x.id !== item.id) }));
  useStore.getState().pushToast('info', `${label} deleted.`, { action: { label: 'Undo', run: () => setNotebook((b) => ({ ...b, [key]: [...(b[key] as Array<{ id: string }>), item] })) } });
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

function TodosTab({ notebook, setNotebook, apps, loaded, now, onOpenSources }: { notebook: Notebook; setNotebook: (u: (b: Notebook) => Notebook) => void; apps: ConnectorKind[]; loaded: ReturnType<typeof useAssigned>; now: number; onOpenSources: () => void }) {
  const todos = sortTodos(notebook.todos);
  const toggle = (id: string) => { track('todos', todos.find((t) => t.id === id)?.done ? 'undone' : 'done'); setNotebook((b) => ({ ...b, todos: b.todos.map((t) => t.id === id ? { ...t, done: !t.done, doneAt: t.done ? undefined : Date.now() } : t) })); };
  return <div className="next-up__list">
    <Capture placeholder="Add a to-do" onAdd={(text) => { track('todos', 'added'); setNotebook((b) => ({ ...b, todos: [...b.todos, { id: newId(), text, done: false, createdAt: Date.now() }] })); }} />
    {todos.length === 0 ? <p className="next-up__empty">No to-dos yet. Type one above and press Enter.</p>
      : todos.map((t) => <Item key={t.id} id={t.id} leading={<TodoCheck done={t.done} label={t.text} onChange={() => toggle(t.id)} />}
        title={<span className={t.done ? 'next-up__done' : undefined}>{t.text}</span>}
        actions={<HoverTip label="Delete" side="left"><button type="button" className="next-up__icon-button" aria-label={`Delete ${t.text}`} onClick={() => removeWithUndo('To-do', t, 'todos', setNotebook)}><GfCloseIcon className="h-3.5 w-3.5" /></button></HoverTip>} />)}
    <AppSections role="todos" apps={apps} loaded={loaded} now={now} onOpenSources={onOpenSources} />
  </div>;
}

/* ---------- Notes ---------- */

function NotesTab({ notebook, setNotebook, now, apps, loaded, onOpenSources }: { notebook: Notebook; setNotebook: (u: (b: Notebook) => Notebook) => void; now: number; apps: ConnectorKind[]; loaded: ReturnType<typeof useAssigned>; onOpenSources: () => void }) {
  const notes = [...notebook.notes].sort((a, b) => b.updatedAt - a.updatedAt);
  return <div className="next-up__list">
    <Capture multiline placeholder="Write a note" onAdd={(text) => { track('notes', 'added'); setNotebook((b) => ({ ...b, notes: [...b.notes, { id: newId(), text, createdAt: Date.now(), updatedAt: Date.now() }] })); }} />
    {notes.length === 0 ? <p className="next-up__empty">No notes yet. They stay on this computer.</p>
      : notes.map((n) => <NoteRow key={n.id} note={n} now={now} setNotebook={setNotebook} />)}
    <AppSections role="notes" apps={apps} loaded={loaded} now={now} onOpenSources={onOpenSources} />
  </div>;
}

function NoteRow({ note, now, setNotebook }: { note: Notebook['notes'][number]; now: number; setNotebook: (u: (b: Notebook) => Notebook) => void }) {
  const [draft, setDraft] = useState(note.text);
  useEffect(() => setDraft(note.text), [note.text]);
  const save = () => { const t = draft.trim(); if (t && t !== note.text) { track('notes', 'edited'); setNotebook((b) => ({ ...b, notes: b.notes.map((x) => x.id === note.id ? { ...x, text: t, updatedAt: Date.now() } : x) })); } };
  return <div className="next-up__note" data-next-up-item={note.id}>
    <textarea className="next-up__note-text" aria-label="Note" value={draft} rows={Math.min(8, Math.max(2, draft.split('\n').length))} onChange={(e) => setDraft(e.target.value)} onBlur={save} />
    <div className="next-up__note-meta">
      <span>{when(note.updatedAt, now).replace(/^on /, '')}</span>
      <button type="button" className="next-up__text-button" onClick={() => removeWithUndo('Note', note, 'notes', setNotebook)}>Delete</button>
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
            : <button type="button" className="next-up__text-button" onClick={() => { onClose(); useStore.getState().setView('connectors'); }}>Connect</button>}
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
