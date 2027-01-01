import React, { useMemo, useState } from 'react';
import type { ComputerStatus, OrgSummary } from '@nekko-agent/shared';
import { useFleet } from '../../fleet.js';
import { hoursLine } from '../../fleetHours.js';
import { UserIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';
import { ROWS_SHOWN, findRows, lastSeen } from '../cloud/orgModel.js';
import { StatusDot } from '../primitives/Badge.js';
import { QuietTabs, Row } from '../primitives/Quiet.js';
import { AddComputerAskView, addThisComputer } from './AddComputerAsk.js';
import { ComputerArt } from './ComputerArt.js';
import { ART, liveWord, nameOf, partLine, type FleetRow, type Live } from './fleetRows.js';
import { inScope, joinComputers, scopesOf, useOrgFleets, type ListedComputer, type Scope } from './orgComputers.js';
import { whenOf, WhenIcon } from './WhenPicker.js';

/** What a computer is doing, in a word; its drawing beside it says the same. */
function LiveWord({ live }: { live: Live }) {
  return <span className="inline-flex items-center gap-1.5 text-xs text-ink-soft" data-fleet-live={live}>
    {live === 'person' ? <UserIcon className="h-3 w-3" /> : live === 'strained' && <StatusDot tone="warning" />}
    <span style={live === 'paused' ? { color: 'var(--warning-text)' } : undefined}>{liveWord(live)}</span>
  </span>;
}

/** What it does for the fleet, and the hours it keeps. */
function Role({ host: h }: { host: FleetRow['host'] }) {
  if (!h?.model) return <>{tx('Choose a model for it first.')}</>;
  const when = whenOf({ takes: !h.paused, dedicated: h.dedicated, hours: h.hours });
  return <span className="inline-flex min-w-0 items-center gap-1.5"><WhenIcon when={when} className="h-3 w-3 shrink-0" /><span className="truncate">{partLine(h)}{when === 'hours' && ` · ${hoursLine(h.hours!)}`}</span></span>;
}

/** The first local model a computer offers, and how many more. */
const modelsLine = (c: ListedComputer) => c.models.length ? c.models[0]!.label + (c.models.length > 1 ? ` +${c.models.length - 1}` : '') : '';

type Item = { kind: 'fleet'; row: FleetRow } | { kind: 'listed'; c: ListedComputer };

/**
 * Every computer once: the ones Fleet sends work to, then the ones only an
 * organization lists. In several organizations a filter narrows it (decision 0208).
 */
export function FleetComputers({ rows, links, onOpen }: { rows: FleetRow[]; links: ComputerStatus[]; onOpen: (id: string) => void }) {
  useTexts();
  const [q, setQ] = useState('');
  const [count, setCount] = useState(ROWS_SHOWN);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [wanted, setWanted] = useState<Scope>('all');
  const [asking, setAsking] = useState<OrgSummary | null>(null);
  const [adding, setAdding] = useState(false);
  const setHost = useFleet((f) => f.setHost);
  const [fleets, reload] = useOrgFleets();
  const { orgs, lists, errors, listError } = fleets;
  const { places, listed } = useMemo(() => joinComputers({ orgs, lists }, links), [orgs, lists, links]);

  const scopes = scopesOf(orgs);
  // An organization left while it was chosen: back to all.
  const scope = scopes.includes(wanted) ? wanted : 'all';
  const one = orgs.find((o) => scope === `org:${o.id}`);
  const orgNames = (ids: string[]) => orgs.filter((o) => ids.includes(o.id)).map((o) => o.name).join(' · ');
  // "Only you" is a claim about every organization, so it waits until each has answered.
  const sure = orgs.length > 0 && !listError && orgs.every((o) => lists[o.id] && !errors[o.id]);
  /** Who it works for. Said once: an organization's own list doesn't repeat its name. */
  const whose = (id: string) => one ? '' : orgNames(places[id]?.orgIds ?? []) || (sure ? tx('Only you') : '');

  const items: Item[] = [
    ...rows.filter((r) => inScope(scope, places[r.id])).map((row) => ({ kind: 'fleet' as const, row })),
    ...listed.filter((c) => inScope(scope, c)).map((c) => ({ kind: 'listed' as const, c })),
  ];
  const { rows: shown, total } = findRows(items, q, (i) => i.kind === 'fleet' ? `${i.row.name} ${nameOf(i.row)}` : i.c.name, count);
  const pause = (paused: boolean) => { for (const id of picked) setHost(id, { paused }); setPicked(new Set()); };
  const choose = (s: Scope) => { setWanted(s); setPicked(new Set()); setCount(ROWS_SHOWN); };
  const failed = one ? orgs.filter((o) => o.id === one.id && errors[o.id]) : scope === 'mine' ? [] : orgs.filter((o) => errors[o.id]);

  const note = (key: string, text: string, action?: [string, () => void]) => <p key={key} role="status" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft" data-fleet-note={key}>
    <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>{action && <button type="button" className="btn" onClick={action[1]}>{action[0]}</button>}
  </p>;
  const add = async (ids: string[]) => {
    if (ids.length) { setAdding(true); await addThisComputer(ids[0]!); setAdding(false); reload(); }
    setAsking(null);
  };

  return <div className="relative pb-16">
    {scopes.length > 0 && <QuietTabs<Scope> role="radiogroup" label={tx('Show computers for')} value={scope} onChange={choose} className="mb-3"
      items={scopes.map((s) => ({ value: s, label: s === 'all' ? tx('All') : s === 'mine' ? tx('Just me') : orgs.find((o) => s === `org:${o.id}`)!.name }))} />}
    <input className="quiet-field mb-3 max-w-xs" placeholder={tx('Find a computer')} aria-label={tx('Find a computer')} value={q} onChange={(e) => { setQ(e.target.value); setCount(ROWS_SHOWN); }} />
    {listError && note('orgs', listError, [tx('Try again'), reload])}
    {failed.map((o) => note(`error-${o.id}`, tx('Couldn’t load the computers of {name}. {why}', { name: o.name, why: errors[o.id]! }), [tx('Try again'), reload]))}
    {one && !one.hasKey && note('key', tx('This computer doesn’t have the key of {name} yet, so its computers can’t be shown.', { name: one.name }))}
    {one?.hasKey && !one.sharing && note('join', tx('This computer isn’t in {name}. Your membership doesn’t need it to be.', { name: one.name }), [tx('Add it'), () => setAsking(one)])}
    {shown.map((i) => {
      if (i.kind === 'listed') return <ListedRow key={`org-${i.c.deviceId}`} c={i.c} orgs={one ? '' : orgNames(i.c.orgIds)} />;
      const r = i.row, on = picked.has(r.id), who = whose(r.id);
      return <Row key={r.id} selected={on} title={nameOf(r)} stacked data-fleet-computer={r.id} meta={<LiveWord live={r.live} />}
        detail={<span className="inline-flex max-w-full min-w-0 items-center gap-1">{who && <span className="min-w-0 truncate" data-fleet-orgs>{who} ·</span>}<Role host={r.host} /></span>}
        leading={<span className="flex items-center gap-3"><input type="checkbox" aria-label={`Select ${r.name}`} checked={on} className="accent-(--accent)" onChange={() => setPicked((p) => { const n = new Set(p); if (on) n.delete(r.id); else n.add(r.id); return n; })} /><ComputerArt kind={r.kind} state={ART[r.live]} width={44} /></span>}
        trailing={<button type="button" className="btn btn-quiet" onClick={() => onOpen(r.id)}>{tx('Allocation')}</button>} />;
    })}
    {total === 0 && <p className="text-xs text-ink-faint">{one && !q.trim() ? one.hasKey && lists[one.id] && tx('No computers in {name} yet.', { name: one.name }) : tx('No computer matches. Add one in Settings › Phone and computers.')}</p>}
    {shown.length < total && <div className="mt-3 flex items-center gap-3 text-xs text-ink-faint">{tx('{n} of {total}', { n: shown.length, total })}<button type="button" className="btn" onClick={() => setCount(count + ROWS_SHOWN * 2)}>{tx('Show more')}</button></div>}
    {picked.size > 0 && <div className="sticky bottom-4 mx-auto mt-4 flex w-fit items-center gap-3 rounded-xl bg-surface px-3 py-2 text-xs shadow-(--shadow-float)" data-fleet-bulk>
      {picked.size} selected
      <button type="button" className="btn text-xs" onClick={() => pause(true)}>Pause new tasks</button>
      <button type="button" className="btn text-xs" onClick={() => pause(false)}>Resume</button>
    </div>}
    {asking && <AddComputerAskView orgs={[asking]} busy={adding} onAnswer={(ids) => void add(ids)} />}
  </div>;
}

/**
 * A computer only an organization lists: Fleet doesn't send work to it, so it
 * has no box to tick and no Allocation. It says whether it is online, never
 * that it is free: an organization isn't told what a computer is doing.
 */
function ListedRow({ c, orgs }: { c: ListedComputer; orgs: string }) {
  const working = c.online && (c.runners ?? []).some((r) => r.busy > 0);
  return <Row title={c.name} stacked data-fleet-listed={c.deviceId} detail={[orgs, c.ownerEmail, modelsLine(c)].filter(Boolean).join(' · ')}
    leading={<span className="ml-[25px] flex"><ComputerArt kind="pc" state={working ? 'working' : c.online ? 'free' : 'off'} width={44} /></span>}
    meta={<span className="text-xs text-ink-soft">{working ? liveWord('working') : c.online ? tx('Online') : lastSeen(c.seenAt)}</span>} />;
}
