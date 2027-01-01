import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkflowsSnapshot } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { GfSendIcon } from '../../gentleface-icons.js';
import { ConnectorIcon } from '../../connectorIcons.js';
import { CloseIcon, PlusIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';
import { here } from '../../views/fleetRouting.js';
import { FlowCanvas, type FlowViewProps } from './FlowCanvas.js';
import { openChat } from './flowActions.js';
import { hasDetails, ItemDetails, ItemHead, MapDetails } from './FlowDetails.js';
import { FlowList } from './FlowList.js';
import { layoutFlow, type Measure } from './flowLayout.js';
import { appName, appsOf, hits, KINDS, STATES, historyStops, stopsWith, TAG_ORDER, tagged, YOU, type FlowItem, type FlowKind, type FlowPage as Page, type FlowState, type Names, type Stop, type TagKind } from './flowModel.js';
import { Bubble, ItemActions, problemOf, StateWord } from './flowParts.js';
import { DRAFT_KEY, useFlowScope } from './flowScope.js';
import { KittHead } from './KittHead.js';
import { askAgent } from './kittChat.js';
import { useFlowData, type Looks } from './useFlowData.js';
import './flow.css';

/** Narrower than this, the map is one column. */
const NARROW = 720;

const FONTS = { row: '500 14px', title: '600 16px', small: '400 12px' };
/** Measures words in the app's own font. Without a canvas (a test), by how many letters there are. */
function useMeasure(host: React.RefObject<HTMLElement | null>): Measure {
  const [family, setFamily] = useState('');
  useEffect(() => {
    if (host.current) setFamily(getComputedStyle(host.current).fontFamily);
    // Words measured before the font arrives are measured again after.
    let live = true;
    void document.fonts?.ready.then(() => { if (live && host.current) setFamily(`${getComputedStyle(host.current).fontFamily} `); });
    return () => { live = false; };
  }, [host]);
  return useMemo(() => {
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = document.createElement('canvas').getContext('2d'); } catch { /* no canvas here */ }
    const known = new Map<string, number>();
    return (text, font) => {
      const key = `${font}:${text}`, had = known.get(key);
      if (had !== undefined) return had;
      if (ctx) ctx.font = `${FONTS[font]} ${family.trim() || 'sans-serif'}`;
      const w = ctx ? ctx.measureText(text).width : text.length * (font === 'small' ? 6 : font === 'title' ? 8.5 : 7.2);
      known.set(key, w);
      return w;
    };
  }, [family]);
}

/**
 * Fleet's map and the Automations page's (spec/automation/flow-map.md): one
 * drawing of who has which computer, what runs there and the apps it uses.
 * Tapping anything narrows it, and tags the message box with the same thing.
 */
export function FlowPage({ page, looks, snapshot, onNew, onEdit, onRunners, extra }: {
  page: Page;
  snapshot?: WorkflowsSnapshot | null;
  /** How Fleet draws your computers now; without it, by whether they are on. */
  looks?: Record<string, Looks>;
  onNew?: () => void;
  onEdit: (item: FlowItem) => void;
  onRunners: () => void;
  /** Beside the filters: something about the one computer that is tagged. */
  extra?: (computer: string | undefined) => React.ReactNode;
}) {
  useTexts();
  const data = useFlowData(looks, snapshot);
  const scope = useFlowScope();
  const { tags, open, step, run, saying, draft, camera, across, setAcross, enter, tap, openItem, pickStep, out, look, drop } = scope;
  const host = useRef<HTMLDivElement>(null);
  const measure = useMeasure(host);
  const [width, setWidth] = useState(0), narrow = width > 0 && width < NARROW;
  useLayoutEffect(() => { enter(page); }, [page, enter]);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const read = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // Escape goes back out also when what had the focus is gone, such as Undo once it is pressed.
  const canGoOut = !!open || tagged(tags) || !!saying || !!camera;
  useEffect(() => {
    if (!canGoOut) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && document.activeElement === document.body) out(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [canGoOut, out]);

  const items = useMemo(() => {
    const list = page === 'fleet' ? data.items : data.items.filter((i) => i.kind !== 'agent');
    // A run picked from History keeps stops for steps that have since been removed.
    if (!draft) return !run ? list : list.map((i) => {
      if (i.key !== open || !i.workflow) return i;
      const was = i.runs?.find((r) => r.id === run);
      return was ? { ...i, run: was, stops: historyStops(i.workflow, was) } : i;
    });
    if (draft.proposal.kind === 'new') {
      const stops = stopsWith(draft.proposal);
      const made: FlowItem = { key: DRAFT_KEY, id: DRAFT_KEY, kind: 'scheduled', title: draft.proposal.draft.name, computer: here, person: YOU, state: 'ready', note: tx('Not turned on yet'), stops, apps: appsOf(stops) };
      return [made, ...list];
    }
    return list.map((i) => { if (i.key !== open || !i.workflow) return i; const stops = stopsWith(draft.proposal, draft.before ?? i.workflow); return { ...i, stops, apps: appsOf(stops) }; });
  }, [data.items, page, draft, open, run]);
  const people = useMemo(() => new Map(data.people.map((p) => [p.id, p])), [data.people]);
  const computers = useMemo(() => new Map(data.computers.map((c) => [c.id, c])), [data.computers]);
  const names: Names = useMemo(() => ({ people: data.people, computers: data.computers, items }), [data, items]);

  const opened = items.find((i) => i.key === open);
  // It was deleted, or its computer went away: the map goes back out.
  useEffect(() => { if (open && !opened && (open === DRAFT_KEY || data.gone(open))) openItem(null); }, [open, data, opened, openItem]);
  const scoped = !!opened || tagged(tags);
  const picked = opened?.stops.find((s) => s.key === step);
  const latest = data.items.find((i) => i.key === open), earlier = !draft && !!run && opened?.run?.id === run;
  const problem = earlier ? null : problemOf(opened);
  // In one column, the details stand under the stop they are about.
  const noteAfter = !opened ? -1 : draft ? Math.max(0, opened.stops.reduce((at, s, n) => (s.change && s.change !== 'removed' ? n : at), 0))
    : picked ? opened.stops.indexOf(picked) : earlier || opened.ci?.error ? 0 : problem ?? (opened.workflow ? opened.stops.length - 1 : -1);
  const itemKey = useCallback((id: string) => `${here}/${id}`, []);
  const status = (i: FlowItem) => (i.state === 'ready' ? '' : tx(STATES[i.state]));
  const layout = useMemo(() => layoutFlow({
    page, people: data.people, computers: data.computers, items, open: opened?.key ?? null, scoped, app: tags.app, person: tags.person, status, measure, width, across: across && !narrow,
    lit: (i) => (opened ? i.key === opened.key : hits(i, tags)),
  }), [page, data.people, data.computers, items, opened, scoped, tags, measure, width, across, narrow]);

  const ask = (text: string) => {
    const t = text.trim();
    if (!t) return;
    if (scope.read(t, names, (n) => (n === 1 ? tx('1 match.') : tx('{n} matches.', { n })))) return;
    void askAgent(t, names);
  };
  const onItem = (i: FlowItem) => { if (i.kind === 'agent') openChat(i.sessionId!); else openItem(i.key); };
  const onStep = (s: Stop) => pickStep(s.key);
  const full = opened && hasDetails(opened) && <ItemDetails item={opened} picked={picked} earlier={earlier} draft={draft} itemKey={itemKey} onAsk={ask} brief={narrow} />;
  // Its buttons act on it as it is now, also while an earlier run is shown.
  const actions = opened && <ItemActions item={latest ?? opened} onEdit={onEdit} onRunners={onRunners} itemKey={itemKey} />;
  const view: FlowViewProps = { page, layout, people, computers, tags, scoped, step, onItem, onStep, onOut: out, onTag: (kind, value) => tap(kind, value, items) };
  // Kitt names what it speaks about; pressing the name shows that in full.
  const told = opened?.stops.find((s) => s.key === saying?.at), about = opened && saying ? { name: told?.name ?? opened.title, stop: told } : undefined;
  const direction = <button type="button" className="flow-direction" data-flow-direction={across ? 'across' : 'down'} title={across ? tx('Steps run left to right. Switch to top to bottom.') : tx('Steps run top to bottom. Switch to left to right.')} onClick={() => setAcross(!across)}>{across ? tx('Left to right') : tx('Top to bottom')}</button>;
  const empty = data.ready && page === 'automations' && !items.length;

  return (
    <div ref={host} className="flow" data-flow-page={page} data-narrow={narrow || undefined} onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && (scoped || saying || camera)) { e.stopPropagation(); out(); } }}>
      <Filters page={page} items={items} tags={tags} narrow={narrow} onTag={view.onTag}>
        {extra?.(tags.computer)}
        {onNew && <button type="button" className="btn btn-primary shrink-0" aria-label={tx('New automation')} onClick={onNew}>{narrow ? <PlusIcon className="h-4 w-4" /> : tx('New automation')}</button>}
      </Filters>
      <div className="flow-body" data-open={(!!opened && !narrow) || undefined} data-across={across || undefined}>
        {empty ? <p className="flow-empty">{tx('No automations yet. Say below what you want done, and when.')}</p>
          : narrow ? <FlowList {...view} actions={actions} note={full} noteAfter={noteAfter} />
            : <div className="flow-split">
              <FlowCanvas {...view} camera={camera} onCamera={look} tools={direction} />
              {opened && <MapDetails label={opened.title} head={opened.key !== DRAFT_KEY && <ItemHead item={opened} actions={actions} />}>{full}</MapDetails>}
            </div>}
        <div className="flow-foot">
          {saying && (saying.text || saying.busy || saying.undo || saying.chat) && <Bubble saying={saying} about={about} onAbout={() => useFlowScope.setState({ step: told?.key ?? null })} />}
          <AskBox names={names} opened={opened} picked={picked} onAsk={ask} onDrop={drop} />
        </div>
      </div>
    </div>
  );
}

function Filters({ page, items, tags, narrow, onTag, children }: { page: Page; items: readonly FlowItem[]; tags: FlowViewProps['tags']; narrow: boolean; onTag: FlowViewProps['onTag']; children: React.ReactNode }) {
  const states = (['needs', 'running', 'waiting'] as FlowState[]).map((s) => ({ s, n: items.filter((i) => i.state === s).length })).filter((x) => x.n || tags.state === x.s);
  const kinds = page === 'automations' ? (Object.keys(KINDS) as FlowKind[]).filter((k) => tags.kind === k || items.some((i) => i.kind === k)) : [];
  const byKind = kinds.length > 1 && kinds.map((k) => <button key={k} type="button" className="quiet-tab" aria-pressed={tags.kind === k} data-flow-kind={k} onClick={() => onTag('kind', k)}>{tx(KINDS[k])}</button>);
  const byState = states.map(({ s, n }) => <button key={s} type="button" className="quiet-tab" aria-pressed={tags.state === s} data-flow-state={s} onClick={() => onTag('state', s)}><StateWord state={s} /> {n}</button>);
  return <div className="flow-filters">
    {/* Where the row scrolls, what needs the person comes first, so it is never the part past the edge. */}
    <div role="group" aria-label={tx('Filters')}>{narrow ? <>{byState}{byKind}</> : <>{byKind}{byState}</>}</div>
    <div className="flow-filters-end">{children}</div>
  </div>;
}

function AskBox({ names, opened, picked, onAsk, onDrop }: { names: Names; opened?: FlowItem; picked?: Stop; onAsk: (text: string) => void; onDrop: (what: TagKind | 'open' | 'step') => void }) {
  const tags = useFlowScope((s) => s.tags), busy = useFlowScope((s) => !!s.saying?.busy);
  const [text, setText] = useState('');
  const label = (k: TagKind) => k === 'person' ? names.people.find((p) => p.id === tags.person)?.name : k === 'computer' ? names.computers.find((c) => c.id === tags.computer)?.name
    : k === 'app' ? appName(tags.app!) : k === 'kind' ? tx(KINDS[tags.kind!]) : tx(STATES[tags.state!]);
  const shown: { key: TagKind | 'open' | 'step'; words: string; app?: string }[] = opened
    ? [{ key: 'open', words: opened.title }, ...(picked ? [{ key: 'step' as const, words: picked.name, app: picked.app }] : [])]
    : TAG_ORDER.filter((k) => tags[k]).map((k) => ({ key: k, words: label(k) ?? '', app: k === 'app' ? tags.app : undefined }));
  const send = (e: React.FormEvent) => { e.preventDefault(); if (busy || !text.trim()) return; onAsk(text); setText(''); };
  const hint = opened ? tx('What should change?') : shown.length ? tx('Ask about these') : tx('Ask Kitt, or tap anything');
  return (
    <form className="flow-ask" onSubmit={send} data-flow-ask>
      <KittHead size={28} pose={busy ? 'think' : 'idle'} />
      {shown.length > 0 && <span className="flow-tags">{shown.map((t) => (
        <span key={t.key} className="flow-tag" data-flow-tag={t.key}>
          {t.app && <span aria-hidden="true"><ConnectorIcon kind={t.app as never} size={13} /></span>}<span dir="auto">{t.words}</span>
          <button type="button" aria-label={tx('Remove {name}', { name: t.words })} onClick={() => onDrop(t.key)}><CloseIcon className="h-3 w-3" /></button>
        </span>
      ))}</span>}
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={hint} aria-label={hint} autoComplete="off"
        onKeyDown={(e) => { if (e.key === 'Backspace' && !text && shown.length) onDrop(shown.at(-1)!.key); }} />
      <button type="submit" className="flow-send" aria-label={tx('Send')} disabled={busy || !text.trim()}><GfSendIcon className="h-4 w-4" /></button>
    </form>
  );
}
