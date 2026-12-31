import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConnectorIcon } from '../../connectorIcons.js';
import { reducedMotion } from '../../motion.js';
import { tx } from '../../texts.js';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { FoldWords, minis, Wires, type FlowViewProps } from './FlowCanvas.js';
import type { Row, Wire } from './flowLayout.js';
import { appName, type FlowItem } from './flowModel.js';
import { KindIcon, StateWord, StopGlyph, StopWords, Strip } from './flowParts.js';

/**
 * The same map where there is no room for two sides (a phone, a narrow pane):
 * one column that scrolls, computers as its headings, and the apps on a rail
 * that stays at the right edge, so every line still ends at its app.
 */
export function FlowList(props: FlowViewProps & {
  /** The picked stop in full, under the stop at `noteAfter`, and the buttons under the open line. */
  note: React.ReactNode; noteAfter: number; actions: React.ReactNode;
}) {
  const { page, layout, people, computers, tags, scoped, step, onTag, onItem, onStep, note, noteAfter, actions } = props;
  const box = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null), rail = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const rows = layout.rows.filter((r) => !r.folded);

  // The lines follow the page as it scrolls: from where each row is now to its app on the rail.
  const draw = useCallback(() => {
    const frame = box.current, list = scroll.current;
    if (!frame || !list) return;
    const o = frame.getBoundingClientRect(), out: Wire[] = [];
    const hubs = new Map([...(rail.current?.querySelectorAll<HTMLElement>('[data-flow-app]') ?? [])].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.flowApp!, { x: r.left - o.left + 6, y: r.top - o.top + r.height / 2 }]; }));
    for (const el of list.querySelectorAll<HTMLElement>('[data-flow-from]')) {
      const r = el.getBoundingClientRect(), words = el.querySelector('b'), end = words ? endOf(words) : { x: r.right, y: r.top + r.height / 2 }, y = end.y - o.top;
      if (y < 0 || y > o.height) continue;
      const { flowFrom: from = '', flowApps = '', flowLook = 'rest', flowRun } = el.dataset;
      const x = Math.min(end.x - o.left + 8, o.width - 60);
      for (const app of flowApps.split(' ').filter(Boolean)) {
        const h = hubs.get(app);
        if (!h) continue;
        const d = Math.max(20, (h.x - x) * 0.55), look = flowLook === 'lit' && tags.app && tags.app !== app ? 'rest' : flowLook as Wire['look'], n = Math.round;
        out.push({ key: `${from}>${app}`, d: `M${n(x)} ${n(y)}C${n(x + d)} ${n(y)} ${n(h.x - d)} ${n(h.y)} ${n(h.x)} ${n(h.y)}`, kind: 'use', look, ends: [], run: flowRun === '1' });
      }
    }
    setWires((was) => (was.length === out.length && was.every((w, i) => w.d === out[i].d && w.look === out[i].look && w.run === out[i].run) ? was : out));
  }, [tags.app]);
  const due = useRef(0);
  const scrolled = () => { due.current ||= requestAnimationFrame(() => { due.current = 0; draw(); }); };
  useEffect(() => () => cancelAnimationFrame(due.current), []);
  useLayoutEffect(() => {
    draw();
    const list = scroll.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(draw);
    seen.observe(list);
    if (list.firstElementChild) seen.observe(list.firstElementChild);
    return () => seen.disconnect();
  }, [draw, layout, step]);

  // The one that was opened comes to the top, with its line below it.
  const open = rows.find((r) => r.open)?.item.key;
  useLayoutEffect(() => {
    if (open) scroll.current?.querySelector(`[data-flow-item="${CSS.escape(open)}"]`)?.scrollIntoView?.({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [open]);

  // What is said under a stop is kept in sight as it arrives and grows.
  const was = useRef(open);
  useLayoutEffect(() => {
    const same = was.current === open, list = scroll.current, el = list?.querySelector<HTMLElement>('.flow-inline');
    was.current = open;
    if (!list || !el || typeof ResizeObserver === 'undefined') return;
    let first = !same;
    const seen = new ResizeObserver(() => {
      if (first) { first = false; return; }
      // A draft's buttons first; what is longer than the page starts at its stop.
      const keep = el.querySelector('[data-proposal-yes]'), long = el.offsetHeight > list.clientHeight - 80;
      (keep ?? (long ? el.parentElement! : el)).scrollIntoView?.({ block: long && !keep ? 'start' : 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    });
    seen.observe(el);
    // What Kitt says takes room from the page.
    seen.observe(list);
    return () => seen.disconnect();
  }, [open, step, noteAfter]);

  const shown = (list: Row[]) => (scoped && !open ? list.filter((r) => r.lit) : list);
  const row = (r: Row) => {
    const { item } = r, look = !scoped ? 'rest' : r.lit ? 'lit' : 'dim';
    const wired = r.open ? {} : { 'data-flow-from': item.key, 'data-flow-apps': item.apps.join(' '), 'data-flow-look': look, 'data-flow-run': item.state === 'running' && look !== 'dim' ? '1' : undefined };
    return <li key={item.key} data-dim={scoped && !r.lit ? '' : undefined}>
      <button type="button" className="flow-row" {...wired} data-open={r.open || undefined} aria-expanded={item.kind === 'agent' ? undefined : r.open} data-flow-item={item.key} onClick={() => onItem(item)}>
        <KindIcon kind={item.kind} />
        <span className="flow-row-words"><b dir="auto">{item.title}</b>{page === 'automations' && !r.open && <Strip stops={item.stops} />}
          {(page === 'automations' || r.open || item.state !== 'ready') && <span className="flow-meta"><StateWord state={item.state}>{page === 'automations' || r.open ? item.note : undefined}</StateWord>{page === 'automations' && !r.open && item.next && <span className="flow-next">{item.next}</span>}</span>}
        </span>
      </button>
      {r.open && <Line item={item} step={step} onStep={onStep} note={note} after={noteAfter} />}
      {r.open && <div className="flow-actions">{actions}</div>}
    </li>;
  };
  return (
    <div ref={box} className="flow-narrow" data-flow-narrow>
      <div ref={scroll} className="flow-scroll" onScroll={scrolled}><div>
        {[...people.values()].map((p) => {
          const fold = layout.folds.find((f) => f.person === p.id), mine = layout.computers.filter((c) => computers.get(c.id)?.person === p.id);
          if (fold) return <button key={p.id} type="button" className="flow-fold" title={p.title} data-flow-fold={p.id} data-flow-from={p.id} data-flow-apps={[...new Set(fold.items.flatMap((i) => i.apps))].join(' ')} data-flow-look={scoped ? (fold.items.some((i) => layout.rows.some((r) => r.item === i && r.lit)) ? 'lit' : 'dim') : 'rest'} onClick={() => onTag('person', p.id)}>
            <b>{p.name}</b><span className="flow-minis">{minis(fold, computers)}</span><FoldWords fold={fold} />
          </button>;
          const list = mine.filter((c) => !scoped || open || tags.computer === c.id || rows.some((r) => r.lit && r.item.computer === c.id));
          if (!list.length) return null;
          return <section key={p.id}>
            {people.size > 1 && <button type="button" className="flow-person" title={p.title} aria-pressed={tags.person === p.id} data-flow-person={p.id} onClick={() => onTag('person', p.id)}>{p.name}</button>}
            {list.map(({ id }) => {
              const c = computers.get(id)!;
              return <div key={id} className="flow-under">
                <button type="button" className="flow-heading" aria-pressed={tags.computer === id} data-flow-computer={id} onClick={() => onTag('computer', id)}><ComputerArt kind={c.kind} state={c.art} width={40} /><span dir="auto">{c.name}</span>{c.note && <small>{c.note}</small>}</button>
                <ul>{shown(rows.filter((r) => r.item.computer === id)).map(row)}</ul>
              </div>;
            })}
          </section>;
        })}
      </div></div>
      {layout.apps.length > 0 && <div ref={rail} className="flow-rail" role="group" aria-label={tx('Apps')}>
        {layout.apps.map((a) => <button key={a.id} type="button" title={appName(a.id)} aria-label={appName(a.id)} aria-pressed={tags.app === a.id} data-flow-app={a.id} data-dim={scoped && !a.users.some((i) => rows.some((r) => r.item === i && r.lit)) ? '' : undefined} onClick={() => onTag('app', a.id)}><span aria-hidden="true"><ConnectorIcon kind={a.id as never} size={24} /></span></button>)}
      </div>}
      <Wires wires={wires} hover={null} />
    </div>
  );
}

/** Where the first line of a name ends, so its line starts at the words. */
function endOf(el: Element): { x: number; y: number } {
  const range = document.createRange();
  range.selectNodeContents(el);
  const r = range.getClientRects?.()[0] ?? el.getBoundingClientRect();
  return { x: r.right, y: r.top + r.height / 2 };
}

function Line({ item, step, onStep, note, after }: { item: FlowItem; step: string | null; onStep: FlowViewProps['onStep']; note: React.ReactNode; after: number }) {
  return <ol className="flow-line">
    {item.stops.map((s, n) => {
      const inner = <><span className="flow-stop-mark"><StopGlyph stop={s} size={18} /></span><StopWords stop={s} /></>;
      const same = { className: 'flow-stop', 'data-role': s.role, 'data-did': s.did, 'data-change': s.change, 'data-flow-stop': s.key, ...(s.app && s.change !== 'removed' ? { 'data-flow-from': `${item.key}:${s.key}`, 'data-flow-apps': s.app, 'data-flow-look': s.change ? 'new' : 'lit', 'data-flow-run': '1' } : {}) };
      return <li key={s.key}>
        {item.remote || item.runner ? <div {...same}>{inner}</div> : <button type="button" {...same} aria-pressed={step === s.key} onClick={() => onStep(s, item)}>{inner}</button>}
        {after === n && note && <div className="flow-inline">{note}</div>}
      </li>;
    })}
  </ol>;
}
