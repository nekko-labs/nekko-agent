import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ConnectorIcon } from '../../connectorIcons.js';
import { reducedMotion, reducedMotionQuery } from '../../motion.js';
import { usePaneVisible } from '../../paneVisibility.js';
import { tx } from '../../texts.js';
import { useDocumentVisible } from '../../visibleInterval.js';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { cameraFor, laneNext, type Camera, type FlowLayout, type Fold, type Wire } from './flowLayout.js';
import { appName, STATES, type FlowComputer, type FlowItem, type FlowPage, type FlowPerson, type FlowState, type Stop, type Tags } from './flowModel.js';
import { KindIcon, Lane, StateWord, StopGlyph, StopWords, Strip } from './flowParts.js';
import { at, MapStage } from './MapStage.js';

/** What both drawings of the map, wide and narrow, are given. */
export interface FlowViewProps {
  page: FlowPage;
  layout: FlowLayout;
  people: ReadonlyMap<string, FlowPerson>;
  computers: ReadonlyMap<string, FlowComputer>;
  tags: Tags;
  scoped: boolean;
  step: string | null;
  onTag: <K extends keyof Tags>(kind: K, value: NonNullable<Tags[K]>) => void;
  onItem: (item: FlowItem) => void;
  onStep: (stop: Stop, item: FlowItem) => void;
  onOut: () => void;
}

/** More lines than this are still drawn, without anything travelling on them. */
const DOTS_MAX = 40;

function useMoves(): boolean {
  const [still, setStill] = useState(reducedMotion);
  useEffect(() => {
    const q = reducedMotionQuery(), on = () => setStill(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  const shown = useDocumentVisible(), pane = usePaneVisible();
  return !still && shown && pane;
}

export function Wires({ wires, hover }: { wires: readonly Wire[]; hover: string | null }) {
  const moves = useMoves();
  return (
    <svg className="flow-wires" aria-hidden="true">
      {wires.map((w) => <path key={w.key} d={w.d} data-kind={w.kind} data-look={w.look} data-hover={(hover && w.look !== 'lit' && w.ends.includes(hover)) || undefined} data-wire={w.key}
        style={{ d: `path("${w.d}")`, ...(w.width ? { strokeWidth: w.width } : {}) } as React.CSSProperties} />)}
      {moves && wires.filter((w) => w.run).slice(0, DOTS_MAX).flatMap((w) => [0, 1].map((n) => (
        <circle key={`${w.key}:${n}`} r="2.6" data-look={w.look}><animateMotion dur="2.8s" begin={`${n * -1.4}s`} repeatCount="indefinite" path={w.d} /></circle>
      )))}
    </svg>
  );
}

const count = (items: readonly FlowItem[], s: FlowState) => items.filter((i) => i.state === s).length;
export function FoldWords({ fold }: { fold: Fold }) {
  const said = (['needs', 'running', 'waiting'] as const).filter((s) => count(fold.items, s));
  return <span className="flow-meta">
    {said.length ? said.map((s) => <StateWord key={s} state={s}>{count(fold.items, s)} {tx(STATES[s])}</StateWord>) : <span>{fold.items.length === 1 ? tx('1 automation') : tx('{n} automations', { n: fold.items.length })}</span>}
  </span>;
}

const minis = (fold: Fold, computers: ReadonlyMap<string, FlowComputer>) => fold.computers.slice(0, 6).flatMap((id) => { const c = computers.get(id); return c ? [<ComputerArt key={id} kind={c.kind} state={c.art} width={30} />] : []; });
export { minis };

export function FlowCanvas(props: FlowViewProps & { camera: Camera | null; onCamera: (c: Camera | null) => void; tools?: React.ReactNode }) {
  const { page, layout, people, computers, tags, scoped, step, onTag, onItem, onStep, onOut, camera, onCamera, tools } = props;
  const [hover, setHover] = useState<string | null>(null);
  const hoverOn = (key: string) => ({ onPointerEnter: () => setHover(key), onPointerLeave: () => setHover((h) => (h === key ? null : h)) });
  const rowOf = useMemo(() => new Map(layout.rows.map((r) => [r.item, r])), [layout]);
  const litIn = (f: (i: FlowItem) => boolean) => layout.rows.some((r) => r.lit && f(r.item));
  const dim = (on: boolean) => (scoped && !on ? '' : undefined);
  const fit = useCallback((size: { width: number; height: number }) => cameraFor(layout, size, step), [layout, step]);

  return (
    <MapStage camera={camera} onCamera={onCamera} fit={fit} onOut={onOut} tools={tools}>
        {layout.panels.map((p) => (
          <div key={p.id} className="flow-node flow-panel" style={{ ...at(p.x, p.y), width: p.w, height: p.h }} data-dim={dim(litIn((i) => i.computer === p.id))} data-flow-panel={p.id} aria-hidden="true">
            {p.rules.map((y, n) => <i key={n} style={{ ...at(p.rowX, y), width: p.rowW }} />)}
          </div>
        ))}
        <Wires wires={layout.wires} hover={scoped ? null : hover} />
        {layout.people.map((p) => {
          const who = people.get(p.id);
          return <button key={p.id} type="button" className="flow-node flow-person" style={at(p.x, p.y)} title={who?.title} data-dim={dim(litIn((i) => i.person === p.id))} aria-pressed={tags.person === p.id} data-flow-person={p.id}
            onClick={() => onTag('person', p.id)} {...hoverOn(`p:${p.id}`)}>{who?.name}</button>;
        })}
        {layout.folds.map((f) => (
          <button key={f.person} type="button" className="flow-node flow-fold" style={at(f.x, f.y)} title={people.get(f.person)?.title} data-dim={dim(litIn((i) => i.person === f.person))} data-flow-fold={f.person}
            onClick={() => onTag('person', f.person)} {...hoverOn(`p:${f.person}`)}>
            <b>{people.get(f.person)?.name}</b><span className="flow-minis">{minis(f, computers)}{f.computers.length > 6 && <small>+{f.computers.length - 6}</small>}</span><FoldWords fold={f} />
          </button>
        ))}
        {layout.computers.map((p) => {
          const c = computers.get(p.id);
          return c && <button key={p.id} type="button" className="flow-node flow-computer" style={at(p.x, p.y)} data-dim={dim(litIn((i) => i.computer === p.id) || tags.computer === p.id)} aria-pressed={tags.computer === p.id} data-flow-computer={p.id}
            onClick={() => onTag('computer', p.id)} {...hoverOn(`c:${p.id}`)}>
            <ComputerArt kind={c.kind} state={c.art} width={62} /><b dir="auto">{c.name}</b>{c.note && <small>{c.note}</small>}
          </button>;
        })}
        {layout.rows.filter((r) => !r.folded).map((r) => {
          const { item } = r, tall = page === 'automations' && !r.open, lane = tall && layout.lanes, next = lane ? laneNext(item) : item.next;
          return <React.Fragment key={item.key}>
            <button type="button" className="flow-node flow-row" style={{ ...at(r.x, r.y), width: r.w }} data-open={r.open || undefined} data-lane={lane || undefined} data-dim={dim(r.lit)} aria-expanded={item.kind === 'agent' ? undefined : r.open} data-flow-item={item.key} onClick={() => onItem(item)} {...hoverOn(`i:${item.key}`)}>
              <KindIcon kind={item.kind} />
              <span className="flow-row-words">
                <span className="flow-row-name"><b dir="auto">{item.title}</b>{!tall && !r.open && item.state !== 'ready' && <StateWord state={item.state} />}</span>
                {tall && !lane && <Strip stops={item.stops} />}
                {(tall || r.open) && <span className="flow-meta"><StateWord state={item.state}>{item.note}</StateWord>{tall && next && <span className="flow-next">{next}</span>}</span>}
              </span>
              {lane && <Lane stops={item.stops} />}
            </button>
            {r.open && item.stops.map((s, n) => {
              const inner = <><span className="flow-stop-mark"><StopGlyph stop={s} size={18} /></span><StopWords stop={s} /></>;
              const same = { className: 'flow-node flow-stop', style: { ...at(r.stops[n].x, r.stops[n].y), width: r.stops[n].w }, 'data-across': r.across || undefined, 'data-role': s.role, 'data-did': s.did, 'data-change': s.change, 'data-flow-stop': s.key };
              return item.remote || item.runner ? <div key={s.key} {...same}>{inner}</div>
                : <button key={s.key} type="button" {...same} aria-pressed={step === s.key} onClick={() => onStep(s, item)}>{inner}</button>;
            })}
          </React.Fragment>;
        })}
        {layout.apps.map((a) => {
          const on = tags.app === a.id, users = a.users.filter((i) => rowOf.get(i)?.lit), who = new Set(users.map((i) => i.person)).size;
          return <button key={a.id} type="button" className="flow-node flow-app" style={at(a.x, a.y)} data-dim={dim(users.length > 0)} aria-pressed={on} data-flow-app={a.id} onClick={() => onTag('app', a.id)} {...hoverOn(`a:${a.id}`)}>
            <span aria-hidden="true"><ConnectorIcon kind={a.id as never} size={28} /></span><b>{appName(a.id)}</b>
            {on && <small>{who > 1 ? tx('{n} here, {people} people', { n: users.length, people: who }) : tx('{n} here', { n: users.length })}</small>}
          </button>;
        })}
    </MapStage>
  );
}
