import { useEffect, useState } from 'react';
import type { FleetComputerView } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { BannerStats, SettingsBanner } from '../banner/SettingsBanner.js';
import { Count } from '../banner/Count.js';
import { BannerCat } from '../look/BannerCat.js';

export interface BannerComputer { id: string; kind: 'laptop' | 'pc' | 'server'; online: boolean; you?: boolean }

/** Where a computer stands on the shelf, left to right, and the middle of its screen. */
const SLOTS = [{ x: 20, cx: 62 }, { x: 136, cx: 169 }, { x: 222, cx: 261 }, { x: 322, cx: 366 }];
const MOST = SLOTS.length;

const KIND: Record<string, BannerComputer['kind']> = { macos: 'laptop', linux: 'server' };
/** This computer first, then the ones that are on. */
export const bannerComputers = (list: FleetComputerView[]): BannerComputer[] => [...list]
  .sort((a, b) => Number(b.you) - Number(a.you) || Number(b.online) - Number(a.online))
  .map((c) => ({ id: c.deviceId, kind: KIND[c.os] ?? 'pc', online: c.online, you: c.you }));

function Machine({ kind }: { kind: BannerComputer['kind'] }) {
  if (kind === 'server') return <>
    <rect className="fleet-metal" y="-120" width="66" height="120" rx="6" />
    {[0, 1, 2].map((i) => <rect key={i} className="fleet-screen" x="8" y={-110 + i * 34} width="50" height="26" rx="3" />)}
    {[0, 1, 2].map((i) => <circle key={i} className="fleet-lamp" cx="18" cy={-97 + i * 34} r="4" />)}
  </>;
  if (kind === 'laptop') return <>
    <rect className="fleet-metal" x="8" y="-64" width="80" height="54" rx="5" /><rect className="fleet-screen" x="14" y="-58" width="68" height="42" rx="2" />
    <path className="fleet-metal" d="M0 -10h96v10H0z" /><circle className="fleet-lamp" cx="74" cy="-24" r="4" />
  </>;
  return <>
    <rect className="fleet-metal" y="-92" width="78" height="56" rx="5" /><rect className="fleet-screen" x="6" y="-86" width="66" height="44" rx="2" />
    <path className="fleet-metal" d="M33 -36h12v22H33zM18 -14h42v14H18z" /><circle className="fleet-lamp" cx="64" cy="-50" r="4" />
  </>;
}

const GOING_MS = 420;
/** The computers, with the ones that just left kept until they have gone down. */
function useGoing(computers: BannerComputer[]): (BannerComputer & { going?: boolean })[] {
  const [known, setKnown] = useState(computers);
  const key = (list: BannerComputer[]) => list.map((c) => c.id).join();
  useEffect(() => {
    if (key(known) === key(computers)) return;
    const left = known.some((k) => !computers.some((c) => c.id === k.id));
    const timer = setTimeout(() => setKnown(computers), left ? GOING_MS : 0);
    return () => clearTimeout(timer);
  }, [known, computers]);
  const gone = known.filter((k) => !computers.some((c) => c.id === k.id)).map((c) => ({ ...c, going: true }));
  return [...computers, ...gone];
}

/** The computers on their shelf with the cat behind them. `sending` names the one a chat is on its way to. */
export function FleetArt({ computers, sending = null, happy = true }: { computers: BannerComputer[]; sending?: string | null; happy?: boolean }) {
  const all = useGoing(computers);
  // This computer keeps the first place, empty while it isn't shared, so it has somewhere to come back to.
  const you = all.find((c) => c.you);
  const places = [you ?? null, ...all.filter((c) => c !== you)].slice(0, MOST);
  const to = places.findIndex((c) => !!c && c.id === sending);
  return (
    <>
      <svg x="190" y="-8" width="211" height="211" viewBox="0 0 32 32"><BannerCat eyes={happy ? 'happy' : 'open'} /></svg>
      {places.map((c, i) => c && (
        <g key={c.id} transform={`translate(${SLOTS[i].x} 200)`}><g className="fleet-machine" style={{ '--i': i } as React.CSSProperties} data-on={c.online || undefined} data-out={c.going || undefined}><Machine kind={c.kind} /></g></g>
      ))}
      {to > 0 && <rect className="fleet-job" x="-7" y="-6" width="14" height="12" rx="3" style={{ offsetPath: `path('M62 130C${SLOTS[0].cx + 20} 40 ${SLOTS[to].cx - 20} 30 ${SLOTS[to].cx} 92')` }} />}
    </>
  );
}

/** The top of a fleet's page: how many of its computers are on, and what it holds. */
export function FleetBanner({ name, line, computers, people, models, sending }: {
  name: string; line?: string; computers: BannerComputer[]; people?: number; models?: number; sending?: string | null;
}) {
  useTexts();
  const online = computers.filter((c) => c.online).length;
  // The words around the two figures, in the order the language puts them.
  const title = tx('{n} of {total} online').split(/(\{n\}|\{total\})/).map((t, i) => (
    t === '{n}' ? <Count key={i} value={online} format={(n) => String(Math.round(n))} /> : t === '{total}' ? <Count key={i} value={computers.length} format={(n) => String(Math.round(n))} /> : t));
  const stats = [
    ...(people ? [{ value: people, label: people === 1 ? tx('person') : tx('people') }] : []),
    ...(models ? [{ value: models, label: models === 1 ? tx('model to use') : tx('models to use') }] : []),
  ];
  return (
    <SettingsBanner tone="fleet" kicker={name} title={computers.length ? title : tx('No computers yet')} line={line}
      aria-label={tx('Fleet')} data-testid="fleet-banner" art={<FleetArt computers={computers} sending={sending} happy={online > 0} />}>
      {stats.length > 0 && <BannerStats items={stats} />}
    </SettingsBanner>
  );
}
