import React from 'react';
import { cancelQueued } from '../FleetSend.js';
import { useFleet, type Queued } from '../../fleet.js';
import { useStore } from '../../store.js';
import { hoursLine } from '../../fleetHours.js';
import { UserIcon } from '../../icons.js';
import { tx } from '../../texts.js';
import { here, tiers, type Tier } from '../../views/fleetRouting.js';
import { ComputerArt } from './ComputerArt.js';
import { ART, LIVE, type Automation, type Doing, type FleetRow, type HostPart, type Live, type Work } from './fleetRows.js';
import type { ArtState } from './fleetArt.js';
import { HoursEditor, partFor, WhenPicker, whenOf } from './WhenPicker.js';

/** The totals beside the map. Each one picks its computers out of it; together they are every computer. */
export const TOTALS = ['working', 'free', 'person', 'away'] as const;
export type Total = (typeof TOTALS)[number];
export const totalOf = (live: Live): Total => live === 'working' || live === 'free' || live === 'person' ? live : 'away';
const totalWord = (t: Total) => ({ working: tx('Working'), free: tx('Free'), person: tx('In use'), away: tx('Not taking work') })[t];
const TOTAL_ART: Record<Exclude<Total, 'person'>, ArtState> = { working: 'working', free: 'free', away: 'off' };
const taskWord = (t: Tier) => ({ Quick: tx('Quick tasks, with {model}'), Standard: tx('Everyday tasks, with {model}'), Heavy: tx('Heavy tasks, with {model}') })[t];

export const nameOf = (r: { id: string; name: string }) => r.id === here ? tx('This computer') : r.name;
/** What a computer does for the fleet, in one line. */
export const partLine = (h?: HostPart) => h?.model ? taskWord(h.tier).replace('{model}', h.model) : tx('Not set up');
/** Prompts Fleet holds that this computer is large enough for. The first able one free takes each. */
export const couldTake = (h: HostPart | undefined, queue: readonly Queued[]) => h?.model && !h.paused ? queue.filter((q) => tiers.indexOf(h.tier) >= tiers.indexOf(q.effort)) : [];

function at(ms: number): string {
  const d = new Date(ms), today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], today ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
const automationLine = (a: Automation) => a.waitingSince ? tx('Held since {time}, until the computer is free', { time: at(a.waitingSince) }) : tx('Next at {time}', { time: at(a.nextRunAt!) });

function Item({ title, detail, action }: { title: string; detail?: string; action?: React.ReactNode }) {
  return <li className="fleet-item"><span className="min-w-0 flex-1"><b>{title}</b>{detail && <span>{detail}</span>}</span>{action}</li>;
}
function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return <section className="fleet-section"><h3>{title}{!!count && <em>{count.toLocaleString()}</em>}</h3>{children}</section>;
}

/** When a computer takes work, saved as it is chosen. */
export function TakesWork({ row, onModel }: { row: FleetRow; onModel?: () => void }) {
  const setHost = useFleet((f) => f.setHost);
  const h = row.host, name = nameOf(row);
  if (!h?.model) return <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">{tx('Choose a model for it first.')}{onModel && <button type="button" className="btn" onClick={onModel}>{tx('Choose a model')}</button>}</div>;
  const when = whenOf({ takes: !h.paused, dedicated: h.dedicated, hours: h.hours });
  return <>
    <WhenPicker name={name} value={when} onChange={(w) => { const p = partFor(w, h.hours); setHost(row.id, w === 'off' ? { paused: true } : { paused: false, dedicated: p.dedicated, hours: p.hours }); }} />
    {when === 'hours' && <HoursEditor name={name} value={h.hours!} onChange={(hours) => setHost(row.id, { hours })} />}
  </>;
}

function nowLine(r: FleetRow): string {
  switch (r.live) {
    case 'free': return tx('Free, ready for work.');
    case 'person': return tx('Someone is using it. New work goes elsewhere.');
    case 'working': return tx('Working on a chat.');
    case 'strained': return tx('Hot, or short on power. New work waits until it recovers.');
    case 'hours': return tx('Outside its hours, {hours}.', { hours: hoursLine(r.host!.hours!) });
    case 'unset': return tx('It has no model chosen, so it takes no work.');
    case 'paused': return tx('Paused. It takes no new work.');
    case 'offline': return tx('Asleep or offline. Skipped until it is back.');
    default: return tx('Checking…');
  }
}

/** One thing a computer is doing, with its chat to open; on the whole fleet's list, the computer it is on. */
function Now({ d, on, onChoose }: { d: Doing; on?: FleetRow; onChoose?: () => void }) {
  return <Item title={d.title} detail={d.detail ?? tx('Working')} action={on
    ? <button type="button" className="btn btn-quiet max-w-28 truncate" onClick={onChoose}>{nameOf(on)}</button>
    : d.sessionId && <button type="button" className="btn btn-quiet" onClick={() => openChat(d.sessionId!)}>{tx('Open')}</button>} />;
}
const SHOWN = 6;

const openChat = (id: string) => useStore.getState().focusChatOnWall(id, { keepLayout: true });

function One({ row, work, queue, onBack, onAllocation }: { row: FleetRow; work: Work; queue: Queued[]; onBack: () => void; onAllocation: () => void }) {
  const now = work.now[row.id] ?? [], automations = work.automations[row.id] ?? [], next = couldTake(row.host, queue);
  return <>
    <button type="button" className="text-xs font-medium text-accent hover:underline" data-fleet-panel-back onClick={onBack}>{tx('All computers')}</button>
    <div className="mt-3 flex items-center gap-3">
      <ComputerArt kind={row.kind} state={ART[row.live]} width={84} />
      <div className="min-w-0"><h2 className="truncate">{nameOf(row)}</h2><p className="text-xs text-ink-faint">{partLine(row.host)}</p></div>
    </div>
    <Section title={tx('Now')}>
      {now.length ? <ul>{now.map((d) => <Now key={d.id} d={d} />)}</ul>
        : <p className="fleet-note">{nowLine(row)}</p>}
    </Section>
    {next.length > 0 && <Section title={tx('Could take next')} count={next.length}><ul>{next.slice(0, 3).map((q) => <Item key={q.id} title={q.text} />)}</ul></Section>}
    {automations.length > 0 && <Section title={tx('Automations here')} count={automations.length}><ul>{automations.slice(0, 5).map((a) => <Item key={a.id} title={a.title} detail={automationLine(a)} />)}</ul></Section>}
    <Section title={tx('Takes work')}><TakesWork row={row} onModel={onAllocation} /></Section>
    {row.host?.model && <button type="button" className="mt-4 text-xs font-medium text-accent hover:underline" onClick={onAllocation}>{tx('Model and task size')}</button>}
  </>;
}

function Everyone({ rows, work, queue, only, onOnly, onChoose, onTasks }: { rows: FleetRow[]; work: Work; queue: Queued[]; only: Total | null; onOnly: (t: Total | null) => void; onChoose: (id: string) => void; onTasks: () => void }) {
  const soon = rows.flatMap((r) => (work.automations[r.id] ?? []).map((a) => ({ a, r })))
    .sort((x, y) => Number(!!y.a.waitingSince) - Number(!!x.a.waitingSince) || (x.a.waitingSince ?? x.a.nextRunAt!) - (y.a.waitingSince ?? y.a.nextRunAt!));
  // A computer at work on a chat this app can't see still counts as working.
  const busy = rows.flatMap((r) => {
    const now = work.now[r.id] ?? [];
    return (now.length || r.live !== 'working' ? now : [{ id: 'unseen', kind: 'chat' as const, title: tx('Working on a chat.') }]).map((d) => ({ d, r }));
  });
  return <>
    <h2>{rows.length === 1 ? tx('1 computer') : tx('{n} computers', { n: rows.length.toLocaleString() })}</h2>
    <div className="fleet-totals" data-fleet-figures>
      {TOTALS.map((t) => <button key={t} type="button" aria-pressed={only === t} data-fleet-total={t} onClick={() => onOnly(only === t ? null : t)}>
        {t === 'person' ? <UserIcon className="h-5 w-[30px] shrink-0 text-ink-soft" /> : <ComputerArt kind="pc" state={TOTAL_ART[t]} width={30} />}<span><b>{rows.filter((r) => totalOf(r.live) === t).length.toLocaleString()}</b>{totalWord(t)}</span>
      </button>)}
    </div>
    <Section title={tx('Working now')} count={busy.length}>
      {busy.length ? <ul data-fleet-now>{busy.slice(0, SHOWN).map(({ d, r }) => <Now key={r.id + d.id} d={d} on={r} onChoose={() => onChoose(r.id)} />)}</ul>
        : <p className="fleet-note">{tx('Nothing is running.')}</p>}
      {busy.length > SHOWN && <p className="fleet-note">{tx('and {n} more', { n: busy.length - SHOWN })}</p>}
    </Section>
    <Section title={tx('Waiting')} count={queue.length}>
      {queue.length ? <ul>{queue.slice(0, 3).map((q) => <Item key={q.id} title={q.text} detail={tx('For the first computer that can take it')} action={<button type="button" className="btn btn-quiet" onClick={() => cancelQueued(q.id)}>{tx('Cancel')}</button>} />)}</ul>
        : <p className="fleet-note">{tx('Nothing is waiting.')}</p>}
      {queue.length > 3 && <button type="button" className="mt-1 text-xs font-medium text-accent hover:underline" onClick={onTasks}>{tx('See all')}</button>}
    </Section>
    <Section title={tx('Automations next')} count={soon.length}>
      {soon.length ? <ul>{soon.slice(0, 4).map(({ a, r }) => <Item key={r.id + a.id} title={a.title} detail={automationLine(a)} action={<button type="button" className="btn btn-quiet max-w-28 truncate" onClick={() => onChoose(r.id)}>{nameOf(r)}</button>} />)}</ul>
        : <p className="fleet-note">{tx('No automations are scheduled.')}</p>}
    </Section>
  </>;
}

export function FleetPanel({ rows, chosen, work, queue, only, onOnly, onChoose, onAllocation, onTasks }: {
  rows: FleetRow[]; chosen: string | null; work: Work; queue: Queued[]; only: Total | null;
  onOnly: (t: Total | null) => void; onChoose: (id: string | null) => void; onAllocation: (id: string) => void; onTasks: () => void;
}) {
  const row = rows.find((r) => r.id === chosen);
  return <aside className="fleet-panel" aria-label={row ? nameOf(row) : tx('The whole fleet')} data-fleet-panel={row ? row.id : 'all'}>
    {row ? <One key={row.id} row={row} work={work} queue={queue} onBack={() => onChoose(null)} onAllocation={() => onAllocation(row.id)} />
      : <Everyone rows={rows} work={work} queue={queue} only={only} onOnly={onOnly} onChoose={onChoose} onTasks={onTasks} />}
  </aside>;
}

export const liveWord = (live: Live) => tx(LIVE[live]);
