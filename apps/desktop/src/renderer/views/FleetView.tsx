import React, { useEffect, useMemo, useState } from 'react';
import { FleetColorIcon } from '../navIcons.js';
import { useStore } from '../store.js';
import { useFleet, useFleetProfile, type Placement, type Queued } from '../fleet.js';
import { cancelQueued } from '../components/FleetSend.js';
import { useVisibleInterval } from '../visibleInterval.js';
import { Group, QuietTabs, Row } from '../components/primitives/Quiet.js';
import { StatusDot } from '../components/primitives/Badge.js';
import { openSettingsPage } from '../settingsPage.js';
import { Routing } from '../components/FleetSetup.js';
import { FleetGuide } from '../components/fleet/FleetGuide.js';
import { goToGuide, useFleetGuide } from '../components/fleet/openFleetSetup.js';
import { TeamFleet } from '../components/cloud/OrganizationSettings.js';
import { ComputerArt } from '../components/fleet/ComputerArt.js';
import { kindOf } from '../components/fleet/fleetArt.js';
import { FlowPage, useFlowMap } from '../components/flow/FlowPage.js';
import { FleetMap, type MapComputer } from '../components/fleet/FleetMap.js';
import { FleetPanel, liveWord, nameOf, partLine, TakesWork, totalOf, type Total } from '../components/fleet/FleetPanel.js';
import { ART, liveOf, useAnswers, useFleetWork, type FleetRow, type Live } from '../components/fleet/fleetRows.js';
import type { FlowItem } from '../components/flow/flowModel.js';
import { whenOf, WhenIcon } from '../components/fleet/WhenPicker.js';
import { hoursLine } from '../fleetHours.js';
import { UserIcon } from '../icons.js';
import { tx, useTexts } from '../texts.js';
import { here, loaded, seen, tiers, writable, type Activity, type Form, type Tier } from './fleetRouting.js';

/**
 * Fleet management (#5130): which computers take Fleet work and how much,
 * fleet-wide routing, and the chats Fleet placed. Prompts start in New chat
 * under Run on > Fleet; this page has no prompt box. Its structure follows
 * the admin portal's Fleet, with a map of every computer in place of its overview (#5856).
 */
type Tab = 'map' | 'computers' | 'allocation' | 'tasks' | 'team';
export function FleetView() {
  useTexts();
  useFleetProfile();
  const computers = useStore((s) => s.computers);
  const hereIcon = useStore((s) => s.settings?.machineIcon);
  const fleet = useFleet();
  const shared = useStore((s) => s.hasFleet);
  const [tab, setTab] = useState<Tab>('map');
  const [focus, setFocus] = useState<string>(here);
  const [looks, look] = useAnswers<{ activity: Activity | null; form?: Form }>();
  const [models, setModels] = useAnswers<string[] | undefined>();
  const [chosen, setChosen] = useState<string | null>(null);
  const [only, setOnly] = useState<Total | null>(null);
  const guide = useFleetGuide((g) => g.step);
  const pool = useMemo(() => [{ id: here, name: 'This computer', online: true, icon: hereIcon }, ...computers.map((c) => ({ id: c.id, name: c.name, online: writable(c), icon: c.icon }))], [computers, hereIcon]);
  const ids = pool.filter((p) => p.online).map((p) => p.id).join(',');

  const probe = (live: () => boolean) => {
    for (const id of ids.split(',').filter(Boolean)) {
      void seen(window.nekko, id).then((a) => { if (live()) look(id, a); });
    }
  };
  useEffect(() => {
    let live = true;
    probe(() => live);
    for (const id of ids.split(',').filter(Boolean)) void loaded(window.nekko, id).then((list) => { if (live) setModels(id, list); });
    return () => { live = false; };
  }, [ids]);
  useVisibleInterval(probe, 15_000, { deps: [ids] });
  useEffect(() => {
    const forms = Object.fromEntries(Object.entries(looks).flatMap(([id, l]) => l.form ? [[id, l.form]] : []));
    if (fleet.profile) fleet.setForms(forms);
  }, [looks, fleet.profile]);
  // The first visit opens with what Fleet is for (#5793); Set up in the head opens it again.
  useEffect(() => {
    if (fleet.profile && !fleet.setupSeen) { goToGuide('open'); fleet.seeSetup(); }
  }, [fleet.profile, fleet.setupSeen]);

  const work = useFleetWork(ids);
  const rows: FleetRow[] = pool.map((p) => ({ id: p.id, name: p.name, online: p.online, host: fleet.hosts[p.id], kind: kindOf(fleet.forms[p.id], p.icon), live: work.now[p.id]?.length ? 'working' : liveOf(p.online, fleet.hosts[p.id], looks[p.id]?.activity) }));
  const openAllocation = (id: string) => { setFocus(id); setTab('allocation'); };

  const map = tab === 'map' && !guide;
  // The flow map takes the place of the dots and the panel beside them, with the rest of the new automations (#5815).
  const flow = useFlowMap();
  const dots: MapComputer[] = map && !flow ? rows.map((r) => ({
    id: r.id, name: nameOf(r), kind: r.kind, state: ART[r.live], person: r.live === 'person',
    word: r.live === 'working' && work.now[r.id]?.[0]?.title || liveWord(r.live),
    waiting: (work.automations[r.id] ?? []).filter((a) => a.waitingSince).length, dim: !!only && totalOf(r.live) !== only,
  })) : [];

  const drawn = JSON.stringify(flow ? rows.map((r) => [r.id, r.kind, ART[r.live], ['free', 'working', 'unknown'].includes(r.live) ? '' : liveWord(r.live)]) : []);
  const drawnAs = useMemo(() => Object.fromEntries((JSON.parse(drawn) as [string, FleetRow['kind'], (typeof ART)[Live], string][]).map(([id, kind, art, note]) => [id, { kind, art, ...(note ? { note } : {}) }])), [drawn]);
  const editItem = (i: FlowItem) => { useStore.setState({ workflowFocus: { workflowId: i.id, runId: '', edit: true } }); useStore.getState().setView('workflows'); };
  const openRunners = () => { useStore.setState({ ciRunnersFocus: true }); useStore.getState().setView('workflows'); };

  return <div className="fleet-page h-full overflow-y-auto" data-fleet-page>
    <div className={`mx-auto flex min-w-0 flex-col px-5 ${map ? 'fleet-page-map h-full pt-8 pb-5' : 'max-w-3xl py-8'}`}>
      <div className="mb-3 flex items-center gap-2">
        <h1 className="view-title flex items-center gap-2"><FleetColorIcon className="h-6 w-6" /> Fleet</h1>
        <button type="button" className="btn ml-auto" aria-pressed={!!guide} data-fleet-setup-open onClick={() => goToGuide(guide ? null : Object.values(fleet.hosts).some((h) => h.model) ? 'computers' : 'open')}>Set up</button>
        <button type="button" className="btn" onClick={() => openSettingsPage('phone')}>Add computer</button>
      </div>
      {guide ? <FleetGuide step={guide} found={pool.map((p) => ({ id: p.id, name: p.name, online: p.online, models: p.online ? models[p.id] : [], activity: looks[p.id]?.activity }))} onClose={(to) => { goToGuide(null); setTab(to ?? 'map'); }} /> : <>
      <QuietTabs<Tab> label="Fleet" value={tab} onChange={setTab} className="mb-5" items={[
        { value: 'map', label: tx('Map') }, { value: 'computers', label: 'Computers' },
        { value: 'allocation', label: 'Allocation' }, { value: 'tasks', label: 'Tasks' },
        // A fleet shared with people: its computers, members and invitations.
        ...(shared || tab === 'team' ? [{ value: 'team' as const, label: tx('Team') }] : []),
      ]} />
      {tab === 'map' && flow && <FlowPage page="fleet" looks={drawnAs} onEdit={editItem} onRunners={openRunners}
        extra={(id) => id && rows.some((r) => r.id === id) ? <button type="button" className="btn" onClick={() => openAllocation(id)}>{tx('Allocation')}</button> : null} />}
      {tab === 'map' && !flow && <div className="fleet-map-row">
        <FleetMap computers={dots} chosen={chosen} onChoose={(id) => { setChosen(id); if (id) setOnly(null); }} />
        <FleetPanel rows={rows} chosen={chosen} work={work} queue={fleet.queue} only={only} onOnly={setOnly} onChoose={setChosen} onAllocation={openAllocation} onTasks={() => setTab('tasks')} />
      </div>}
      {tab === 'computers' && <Computers rows={rows} onOpen={openAllocation} />}
      {tab === 'allocation' && <Allocation rows={rows} focus={focus} setFocus={setFocus} models={models} />}
      {tab === 'team' && <TeamFleet />}
      {tab === 'tasks' && <Tasks placements={fleet.placements} queue={fleet.queue} />}
      </>}
    </div>
  </div>;
}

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
      return <Row key={r.id} selected={on} title={nameOf(r)} stacked detail={<Role host={r.host} />} meta={<LiveWord live={r.live} />}
        leading={<span className="flex items-center gap-3"><input type="checkbox" aria-label={`Select ${r.name}`} checked={on} className="accent-(--accent)" onChange={() => setPicked((p) => { const n = new Set(p); if (on) n.delete(r.id); else n.add(r.id); return n; })} /><ComputerArt kind={r.kind} state={ART[r.live]} width={44} /></span>}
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
        <div className="mb-2"><LiveWord live={r.live} /></div>
        <Row title="Model" stacked detail="Loaded in its Model Server" trailing={<select className="quiet-field text-xs" aria-label={`${r.name} model`} value={h.model} onChange={(e) => setHost(r.id, { model: e.target.value })}>
          <option value="">{!r.online ? 'Offline' : !list ? 'Checking…' : list.length ? 'None' : 'No model loaded'}</option>
          {h.model && !list?.includes(h.model) && <option value={h.model}>{h.model} (not loaded)</option>}
          {list?.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>} />
        <Row title="Largest task" trailing={<QuietTabs<Tier> role="radiogroup" label="Largest task" value={h.tier} onChange={(tier) => setHost(r.id, { tier })} items={tiers.map((t) => ({ value: t, label: t }))} />} />
        <h4 className="mt-4 mb-2 text-sm font-medium">{tx('Takes work')}</h4>
        <TakesWork row={r} />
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
