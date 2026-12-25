import React, { useEffect, useMemo, useState } from 'react';
import { FleetColorIcon } from '../navIcons.js';
import { useStore } from '../store.js';
import { useFleet, useFleetProfile, type Placement, type Queued } from '../fleet.js';
import { cancelQueued } from '../components/FleetSend.js';
import { useVisibleInterval } from '../visibleInterval.js';
import { Group, QuietTabs, Row } from '../components/primitives/Quiet.js';
import { StatusDot } from '../components/primitives/Badge.js';
import { Toggle } from '../components/primitives/Toggle.js';
import { openSettingsPage } from '../settingsPage.js';
import { Routing, ROUTING } from '../components/FleetSetup.js';
import { FleetGuide } from '../components/fleet/FleetGuide.js';
import { goToGuide, useFleetGuide } from '../components/fleet/openFleetSetup.js';
import { FleetMark, type FleetMode } from '../components/fleet/FleetMark.js';
import { UserIcon } from '../icons.js';
import { activityOf, here, loaded, tiers, writable, type Activity, type Preference, type Tier } from './fleetRouting.js';

/**
 * Fleet management (#5130): which computers take Fleet work and how much,
 * fleet-wide routing, and the chats Fleet placed. Prompts start in New chat
 * under Run on > Fleet; this page has no prompt box. Its structure follows
 * the admin portal's Fleet (Overview, Computers, Allocation, Tasks).
 */
type Tab = 'overview' | 'computers' | 'allocation' | 'tasks';
type Live = 'free' | 'person' | 'working' | 'strained' | 'paused' | 'offline' | 'unknown';

const LIVE: Record<Live, string> = { free: 'Free', person: 'In use', working: 'Working', strained: 'Busy', paused: 'Paused', offline: 'Offline', unknown: 'Checking…' };

export function FleetView() {
  useFleetProfile();
  const computers = useStore((s) => s.computers);
  const fleet = useFleet();
  const [tab, setTab] = useState<Tab>('overview');
  const [focus, setFocus] = useState<string>(here);
  const [activity, setActivity] = useState<Record<string, Activity | null>>({});
  const [models, setModels] = useState<Record<string, string[] | undefined>>({});
  const guide = useFleetGuide((g) => g.step);
  const pool = useMemo(() => [{ id: here, name: 'This computer', online: true }, ...computers.map((c) => ({ id: c.id, name: c.name, online: writable(c) }))], [computers]);
  const ids = pool.filter((p) => p.online).map((p) => p.id).join(',');

  const probe = (live: () => boolean) => {
    for (const id of ids.split(',').filter(Boolean)) {
      void activityOf(window.nekko, id).then((a) => { if (live()) setActivity((prev) => ({ ...prev, [id]: a })); });
    }
  };
  useEffect(() => {
    let live = true;
    probe(() => live);
    for (const id of ids.split(',').filter(Boolean)) void loaded(window.nekko, id).then((list) => { if (live) setModels((prev) => ({ ...prev, [id]: list })); });
    return () => { live = false; };
  }, [ids]);
  useVisibleInterval(probe, 15_000, { deps: [ids] });
  // The first visit opens with what Fleet is for (#5793); Set up in the head opens it again.
  useEffect(() => {
    if (fleet.profile && !fleet.setupSeen) { goToGuide('open'); fleet.seeSetup(); }
  }, [fleet.profile, fleet.setupSeen]);

  const liveOf = (id: string, online: boolean): Live => {
    if (!online) return 'offline';
    if (fleet.hosts[id]?.paused) return 'paused';
    return activity[id] ?? 'unknown';
  };
  const rows = pool.map((p) => ({ ...p, live: liveOf(p.id, p.online), host: fleet.hosts[p.id] }));
  const openAllocation = (id: string) => { setFocus(id); setTab('allocation'); };

  return <div className="fleet-page h-full overflow-y-auto" data-fleet-page>
    <div className="mx-auto flex min-w-0 max-w-3xl flex-col px-5 py-8">
      <div className="mb-3 flex items-center gap-2">
        <h1 className="view-title flex items-center gap-2"><FleetColorIcon className="h-6 w-6" /> Fleet</h1>
        <button type="button" className="btn ml-auto" aria-pressed={!!guide} data-fleet-setup-open onClick={() => goToGuide(guide ? null : Object.values(fleet.hosts).some((h) => h.model) ? 'computers' : 'open')}>Set up</button>
        <button type="button" className="btn" onClick={() => openSettingsPage('phone')}>Add computer</button>
      </div>
      {guide ? <FleetGuide step={guide} found={pool.map((p) => ({ id: p.id, name: p.name, online: p.online, models: p.online ? models[p.id] : [], activity: activity[p.id] }))} onClose={() => { goToGuide(null); setTab('overview'); }} /> : <>
      <QuietTabs<Tab> label="Fleet" value={tab} onChange={setTab} className="mb-5" items={[
        { value: 'overview', label: 'Overview' }, { value: 'computers', label: 'Computers' },
        { value: 'allocation', label: 'Allocation' }, { value: 'tasks', label: 'Tasks' },
      ]} />
      {tab === 'overview' && <Overview rows={rows} waiting={fleet.queue.length} placements={fleet.placements} preference={fleet.preference} onOpen={openAllocation} onRouting={() => { setFocus(''); setTab('allocation'); }} />}
      {tab === 'computers' && <Computers rows={rows} onOpen={openAllocation} />}
      {tab === 'allocation' && <Allocation rows={rows} focus={focus} setFocus={setFocus} models={models} />}
      {tab === 'tasks' && <Tasks placements={fleet.placements} queue={fleet.queue} />}
      </>}
    </div>
  </div>;
}

type FleetRow = { id: string; name: string; online: boolean; live: Live; host?: { model: string; tier: Tier; dedicated: boolean; paused?: boolean } };

/** What a computer is doing, as its mark (#5793) and a word: the shape says when it takes Fleet work. */
function LiveWord({ live, host }: { live: Live; host?: FleetRow['host'] }) {
  const mode: FleetMode = live === 'offline' || live === 'paused' || !host?.model ? 'off' : host.dedicated ? 'always' : 'idle';
  return <span className="inline-flex items-center gap-1.5 text-xs text-ink-soft" data-fleet-live={live}>
    {live === 'person' ? <UserIcon className="h-3 w-3" /> : live === 'strained' ? <StatusDot tone="warning" /> : <FleetMark mode={mode} working={live === 'working'} />}
    <span style={live === 'paused' ? { color: 'var(--warning-text)' } : undefined}>{LIVE[live]}</span>
  </span>;
}

const roleLine = (h: FleetRow['host']) => h?.model ? `${h.dedicated ? 'Dedicated' : 'Personal'} · ${h.tier} · ${h.model}` : 'Not in the fleet yet';

function Overview({ rows, waiting, placements, preference, onOpen, onRouting }: { rows: FleetRow[]; waiting: number; placements: Placement[]; preference: Preference; onOpen: (id: string) => void; onRouting: () => void }) {
  const count = (...l: Live[]) => rows.filter((r) => l.includes(r.live)).length;
  const today = placements.filter((p) => new Date(p.at).toDateString() === new Date().toDateString()).length;
  const groups: [string, Live[]][] = [['Free', ['free', 'unknown']], ['Busy', ['working', 'person', 'strained']], ['Not taking work', ['paused', 'offline']]];
  return <>
    <div className="mb-10 flex flex-wrap gap-10" data-fleet-figures>
      {([[`${rows.filter((r) => r.online).length} of ${rows.length}`, 'Online'], [count('working'), 'Working'], [count('person'), 'In use by a person'], [count('free'), 'Free'], ...(waiting ? [[waiting, 'Waiting'] as const] : [])] as const).map(([v, l]) =>
        <div key={l}><b className="block text-2xl font-semibold tabular-nums">{v}</b><span className="text-xs text-ink-faint">{l}</span></div>)}
    </div>
    <div className="grid gap-10 md:grid-cols-[1fr_260px]">
      <div className="flex flex-col gap-5">
        {groups.map(([title, lives]) => {
          const list = rows.filter((r) => lives.includes(r.live));
          return list.length > 0 && <Group key={title} title={title}>
            {list.map((r) => <Row key={r.id} title={r.name} stacked detail={roleLine(r.host)} meta={<LiveWord live={r.live} host={r.host} />} onClick={() => onOpen(r.id)} />)}
          </Group>;
        })}
      </div>
      <div className="flex flex-col gap-5">
        <Group title="Today">
          <Row title="Chats placed" meta={<span className="font-mono">{today}</span>} />
        </Group>
        <Group title="Routing">
          <Row title={ROUTING.find((r) => r.value === preference)?.title ?? 'Balanced'} stacked detail={preference === 'Balanced' ? 'Match task size, keep big computers free' : 'Can queue work on one group'} onClick={onRouting} />
        </Group>
      </div>
    </div>
  </>;
}

function Computers({ rows, onOpen }: { rows: FleetRow[]; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const setHost = useFleet((f) => f.setHost);
  const shown = rows.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()));
  const pause = (paused: boolean) => { for (const id of picked) setHost(id, { paused }); setPicked(new Set()); };
  return <div className="relative pb-16">
    <input className="quiet-field mb-3 max-w-xs" placeholder="Find a computer" aria-label="Find a computer" value={q} onChange={(e) => setQ(e.target.value)} />
    {shown.map((r) => {
      const on = picked.has(r.id);
      return <Row key={r.id} selected={on} title={r.name} stacked detail={roleLine(r.host)} meta={<LiveWord live={r.live} host={r.host} />}
        leading={<input type="checkbox" aria-label={`Select ${r.name}`} checked={on} className="accent-(--accent)" onChange={() => setPicked((p) => { const n = new Set(p); if (on) n.delete(r.id); else n.add(r.id); return n; })} />}
        trailing={<button type="button" className="btn btn-quiet" onClick={() => onOpen(r.id)}>Allocation</button>} />;
    })}
    {shown.length === 0 && <p className="text-xs text-ink-faint">No computer matches. Add one in Settings › Phone and computers.</p>}
    {picked.size > 0 && <div className="sticky bottom-4 mx-auto mt-4 flex w-fit items-center gap-3 rounded-xl bg-surface px-3 py-2 text-xs shadow-(--shadow-float)" data-fleet-bulk>
      {picked.size} selected
      <button type="button" className="btn text-xs" onClick={() => pause(true)}>Pause new tasks</button>
      <button type="button" className="btn text-xs" onClick={() => pause(false)}>Resume</button>
    </div>}
  </div>;
}

function Allocation({ rows, focus, setFocus, models }: { rows: FleetRow[]; focus: string; setFocus: (id: string) => void; models: Record<string, string[] | undefined> }) {
  const { preference, setPreference, setHost } = useFleet();
  const r = rows.find((x) => x.id === focus);
  const h = r?.host ?? { model: '', tier: 'Standard' as Tier, dedicated: false };
  const list = r ? models[r.id] : undefined;
  return <div className="flex max-w-xl flex-col gap-10">
    <Group title="Routing" label="Routing">
      <Routing value={preference} onChange={setPreference} />
      {preference !== 'Balanced' && <p className="mt-2 flex items-center gap-2 text-xs" role="status" data-fleet-bottleneck>
        <span style={{ color: 'var(--warning-text)' }}>Favoring one group can queue work on it while the others sit idle.</span>
        <button type="button" className="font-medium text-accent hover:underline" onClick={() => setPreference('Balanced')}>Use Balanced</button>
      </p>}
    </Group>
    <Group title="Computer" actions={<select className="quiet-field text-xs" aria-label="Computer" value={focus} onChange={(e) => setFocus(e.target.value)}>
      <option value="">Choose a computer</option>
      {rows.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
    </select>}>
      {!r ? <p className="text-xs text-ink-faint">Choose a computer to set its part in the fleet.</p> : <>
        <div className="mb-2"><LiveWord live={r.live} host={r.host} /></div>
        <Row title="Takes Fleet work" detail={h.model ? undefined : 'Choose a model first'} trailing={<Toggle label="Takes Fleet work" value={!!h.model && !h.paused} disabled={!h.model} onChange={(v) => setHost(r.id, { paused: !v })} />} />
        <Row title="Model" stacked detail="Loaded in its Model Server" trailing={<select className="quiet-field text-xs" aria-label={`${r.name} model`} value={h.model} onChange={(e) => setHost(r.id, { model: e.target.value })}>
          <option value="">{!r.online ? 'Offline' : !list ? 'Checking…' : list.length ? 'None' : 'No model loaded'}</option>
          {h.model && !list?.includes(h.model) && <option value={h.model}>{h.model} (not loaded)</option>}
          {list?.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>} />
        <Row title="Role" stacked detail={h.dedicated ? 'Always on, for the fleet' : 'Steps aside while its person uses it'} trailing={
          <QuietTabs role="radiogroup" label="Role" value={h.dedicated ? 'd' : 'p'} onChange={(v) => setHost(r.id, { dedicated: v === 'd' })} items={[{ value: 'p', label: 'Personal' }, { value: 'd', label: 'Dedicated' }]} />} />
        <Row title="Largest task" trailing={<QuietTabs<Tier> role="radiogroup" label="Largest task" value={h.tier} onChange={(tier) => setHost(r.id, { tier })} items={tiers.map((t) => ({ value: t, label: t }))} />} />
        <p className="mt-2 text-xs text-ink-faint">When someone uses it, it takes no new Fleet work.</p>
      </>}
    </Group>
  </div>;
}

function Tasks({ placements, queue }: { placements: Placement[]; queue: Queued[] }) {
  const sessions = useStore((s) => s.sessions);
  const waiting = queue.length > 0 && <Group title="Waiting" meta="Sends when a computer that can handle it is available">
    {queue.map((q, i) => <Row key={q.id} title={q.text} stacked detail={`${q.effort} · ${i === 0 ? 'next' : `${i} ahead`} · queued ${new Date(q.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
      trailing={<button type="button" className="btn btn-quiet" data-fleet-cancel-queued onClick={() => cancelQueued(q.id)}>Cancel</button>} />)}
  </Group>;
  if (!placements.length && !waiting) return <p className="text-xs text-ink-faint">Nothing placed yet. Choose Run on › Fleet in a new chat.</p>;
  const day = new Date().toDateString();
  const groups: [string, Placement[]][] = [['Today', placements.filter((p) => new Date(p.at).toDateString() === day)], ['Earlier', placements.filter((p) => new Date(p.at).toDateString() !== day)]];
  const open = (id: string) => useStore.getState().focusChatOnWall(id, { keepLayout: true });
  return <div className="flex flex-col gap-5">
    {waiting}
    {groups.map(([title, list]) => list.length > 0 && <Group key={title} title={title}>
      {list.map((p) => {
        const name = sessions.find((s) => s.id === p.sessionId)?.title || p.title;
        return <Row key={p.sessionId} title={name} stacked detail={`${p.hostName} · ${p.effort} · ${new Date(p.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`} onClick={() => open(p.sessionId)} />;
      })}
    </Group>)}
  </div>;
}
