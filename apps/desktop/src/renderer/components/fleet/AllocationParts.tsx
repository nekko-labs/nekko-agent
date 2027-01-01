import React from 'react';
import { useFleet } from '../../fleet.js';
import { tx } from '../../texts.js';
import { tiers, type Tier } from '../../views/fleetRouting.js';
import { Routing } from '../FleetSetup.js';
import { QuietTabs, Row } from '../primitives/Quiet.js';
import { nameOf, type FleetRow } from './fleetRows.js';
import { HoursEditor, partFor, WhenPicker, whenOf } from './WhenPicker.js';

/** Which computers Fleet turns to first. */
export function RoutingPart() {
  const { preference, setPreference } = useFleet();
  return <>
    <Routing value={preference} onChange={setPreference} />
    {preference !== 'Balanced' && <p className="mt-2 flex items-center gap-2 text-xs" role="status" data-fleet-bottleneck>
      <span style={{ color: 'var(--warning-text)' }}>Favoring one group can queue work on it while the others sit idle.</span>
      <button type="button" className="font-medium text-accent hover:underline" onClick={() => setPreference('Balanced')}>Use Balanced</button>
    </p>}
  </>;
}

/** When a computer takes work, saved as it is chosen. */
function TakesWork({ row }: { row: FleetRow }) {
  const setHost = useFleet((f) => f.setHost);
  const h = row.host, name = nameOf(row);
  if (!h?.model) return <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">{tx('Choose a model for it first.')}</div>;
  const when = whenOf({ takes: !h.paused, dedicated: h.dedicated, hours: h.hours });
  return <>
    <WhenPicker name={name} value={when} onChange={(w) => { const p = partFor(w, h.hours); setHost(row.id, w === 'off' ? { paused: true } : { paused: false, dedicated: p.dedicated, hours: p.hours }); }} />
    {when === 'hours' && <HoursEditor name={name} value={h.hours!} onChange={(hours) => setHost(row.id, { hours })} />}
  </>;
}

/** One computer's part in the fleet: its model, the largest task it is given and when it takes work. */
export function ComputerPart({ row: r, models }: { row: FleetRow; /** Loaded on it now; undefined until it answers. */ models?: string[] }) {
  const setHost = useFleet((f) => f.setHost);
  const h = r.host ?? { model: '', tier: 'Standard' as Tier, dedicated: false };
  return <>
    <Row title="Model" stacked detail="Loaded in its Model Server" trailing={<select className="quiet-field text-xs" aria-label={`${r.name} model`} value={h.model} onChange={(e) => setHost(r.id, { model: e.target.value })}>
      <option value="">{!r.online ? 'Offline' : !models ? 'Checking…' : models.length ? 'None' : 'No model loaded'}</option>
      {h.model && !models?.includes(h.model) && <option value={h.model}>{h.model} (not loaded)</option>}
      {models?.map((m) => <option key={m} value={m}>{m}</option>)}
    </select>} />
    <Row title="Largest task" trailing={<QuietTabs<Tier> role="radiogroup" label="Largest task" value={h.tier} onChange={(tier) => setHost(r.id, { tier })} items={tiers.map((t) => ({ value: t, label: t }))} />} />
    <h4 className="mt-4 mb-2 text-sm font-medium">{tx('Takes work')}</h4>
    <TakesWork row={r} />
    <p className="mt-2 text-xs text-ink-faint">When someone uses it, it takes no new Fleet work.</p>
  </>;
}
