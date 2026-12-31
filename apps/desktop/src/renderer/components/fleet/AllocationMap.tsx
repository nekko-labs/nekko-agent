import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFleet } from '../../fleet.js';
import { ModelsColorIcon } from '../../navIcons.js';
import { tx, useTexts } from '../../texts.js';
import { here, type Tier } from '../../views/fleetRouting.js';
import { Wires } from '../flow/FlowCanvas.js';
import { MapDetails } from '../flow/FlowDetails.js';
import type { Camera } from '../flow/flowLayout.js';
import { at, MapStage } from '../flow/MapStage.js';
import '../flow/flow.css';
import { COMPUTER_W, layoutAllocation, MODEL_W, SIZE_W, type Pick, type SizeSpot } from './allocationLayout.js';
import { ComputerPart, RoutingPart } from './AllocationParts.js';
import { ComputerArt } from './ComputerArt.js';
import { liveWord, nameOf, partLine } from './FleetPanel.js';
import { ART, type FleetRow } from './fleetRows.js';

/** Narrower than this, the computers are a list: three columns would be too small to read. */
const NARROW = 720;

const sizeWord = (t: Tier) => ({ Quick: tx('Quick tasks'), Standard: tx('Everyday tasks'), Heavy: tx('Heavy tasks') })[t];

/**
 * Fleet's Allocation on the same map as everything else: which computer may
 * take which size of task, with which model, and who is first in line now.
 * Tapping a computer opens its part beside the map; with none, the routing.
 */
export function AllocationMap({ rows, focus, onFocus, models }: { rows: FleetRow[]; focus: string; onFocus: (id: string) => void; models: Record<string, string[] | undefined> }) {
  useTexts();
  const preference = useFleet((f) => f.preference), queue = useFleet((f) => f.queue);
  const [scope, setScope] = useState<Omit<Pick, 'computer'>>({});
  const [camera, setCamera] = useState<Camera | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [width, setWidth] = useState(0), narrow = width > 0 && width < NARROW;
  const host = useRef<HTMLDivElement>(null);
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
  const chosen = rows.find((r) => r.id === focus);
  useEffect(() => { if (focus) setScope({}); }, [focus]);
  const layout = useMemo(() => layoutAllocation(rows, preference, here, chosen ? { computer: chosen.id } : scope, models), [rows, preference, chosen, scope, models]);
  const fit = useCallback((size: { width: number; height: number }) => {
    const z = Math.max(0.4, Math.min((size.width - 48) / layout.width, (size.height - 80) / layout.height, 1.1));
    // More computers than fit are read from the first one.
    const y = layout.height * z > size.height - 80 ? 20 : (size.height - 50 - layout.height * z) / 2;
    return { z, x: (size.width - layout.width * z) / 2, y };
  }, [layout.width, layout.height]);
  const out = () => { if (chosen) onFocus(''); else if (scope.size || scope.model) setScope({}); else setCamera(null); };
  const only = (next: Omit<Pick, 'computer'>) => { onFocus(''); setScope((s) => (s.size === next.size && s.model === next.model ? {} : next)); };
  const scoped = !!chosen || !!scope.size || !!scope.model, dim = (lit: boolean) => (scoped && !lit ? '' : undefined);
  const hoverOn = (key: string) => ({ onPointerEnter: () => setHover(key), onPointerLeave: () => setHover((h) => (h === key ? null : h)) });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const said = (s: SizeSpot) => s.state === 'none' ? tx('No computer takes these') : s.state === 'waits' ? tx('Waits for a computer to be free')
    : s.first.length > 1 ? tx('To any of {n} computers', { n: s.first.length }) : tx('Next to {name}', { name: nameOf(byId.get(s.first[0])!) });
  const part = chosen
    ? <><h3 className="flow-details-title">{nameOf(chosen)}</h3><p className="flow-quiet mb-4">{liveWord(chosen.live)} · {partLine(chosen.host)}</p><ComputerPart row={chosen} models={models[chosen.id]} /></>
    : <><h3 className="flow-details-title mb-2">{tx('Who goes first')}</h3><RoutingPart /></>;

  return <div ref={host} className="flow flow-allocation" data-narrow={narrow || undefined} data-fleet-allocation
    onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && (scoped || camera)) { e.stopPropagation(); out(); } }}>
    {narrow ? <div className="overflow-y-auto pb-10">
      {layout.sizes.map((s) => <p key={s.size} className="flow-size-line" data-size-state={s.state}><b>{sizeWord(s.size)}</b><small>{said(s)}</small></p>)}
      {rows.map((r) => <div key={r.id}>
        <button type="button" className="flow-heading" aria-expanded={r.id === focus} data-flow-computer={r.id} onClick={() => onFocus(r.id === focus ? '' : r.id)}><ComputerArt kind={r.kind} state={ART[r.live]} width={40} /><span dir="auto">{nameOf(r)}</span><small>{liveWord(r.live)}</small></button>
        {r.id === focus && <div className="pb-4"><ComputerPart row={r} models={models[r.id]} /></div>}
      </div>)}
      <h3 className="flow-details-title mt-5 mb-2">{tx('Who goes first')}</h3><RoutingPart />
    </div> : <div className="flow-split">
      <MapStage camera={camera} onCamera={setCamera} fit={fit} onOut={out}>
        <Wires wires={layout.wires} hover={scoped ? null : hover} />
        {layout.sizes.map((s) => { const held = queue.filter((q) => q.effort === s.size).length; return (
          <button key={s.size} type="button" className="flow-node flow-size" style={{ ...at(s.x, s.y), width: SIZE_W - 24 }} data-size-state={s.state} data-allocation-size={s.size} aria-pressed={scope.size === s.size}
            data-dim={dim(chosen ? layout.wires.some((w) => w.key === `size:${s.size}:${chosen.id}`) : !scope.size || scope.size === s.size)} onClick={() => only({ size: s.size })} {...hoverOn(`s:${s.size}`)}>
            <b>{sizeWord(s.size)}</b><small>{said(s)}</small>{held > 0 && <small>{tx('{n} waiting', { n: held })}</small>}
          </button>); })}
        {layout.computers.map((c) => { const r = byId.get(c.id)!; return (
          <button key={c.id} type="button" className="flow-node flow-computer" style={{ ...at(c.x, c.y), width: COMPUTER_W }} data-dim={dim(c.lit)} aria-pressed={c.id === focus} data-flow-computer={c.id} onClick={() => onFocus(c.id === focus ? '' : c.id)} {...hoverOn(`c:${c.id}`)}>
            <ComputerArt kind={r.kind} state={ART[r.live]} width={62} /><b dir="auto">{nameOf(r)}</b><small>{liveWord(r.live)}</small>
          </button>); })}
        {layout.models.map((m) => (
          <button key={m.id} type="button" className="flow-node flow-model" style={{ ...at(m.x, m.y), width: MODEL_W }} data-dim={dim(m.lit)} aria-pressed={scope.model === m.id} data-allocation-model={m.id} onClick={() => only({ model: m.id })} {...hoverOn(`m:${m.id}`)}>
            <ModelsColorIcon className="h-6 w-6 shrink-0" /><span><b dir="auto">{m.id}</b><small>{m.users.length === 1 ? tx('1 computer') : tx('{n} computers', { n: m.users.length })}</small></span>
          </button>))}
      </MapStage>
      <MapDetails label={chosen ? nameOf(chosen) : tx('Who goes first')}>{part}</MapDetails>
    </div>}
  </div>;
}
