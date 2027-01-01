import React, { useEffect, useMemo, useState } from 'react';
import { FleetColorIcon } from '../navIcons.js';
import { useStore } from '../store.js';
import { useFleet, useFleetProfile, type Placement, type Queued } from '../fleet.js';
import { cancelQueued } from '../components/FleetSend.js';
import { useVisibleInterval } from '../visibleInterval.js';
import { Group, QuietTabs, Row } from '../components/primitives/Quiet.js';
import { openSettingsPage } from '../settingsPage.js';
import { AllocationMap } from '../components/fleet/AllocationMap.js';
import { FleetGuide } from '../components/fleet/FleetGuide.js';
import { goToGuide, useFleetGuide } from '../components/fleet/openFleetSetup.js';
import { TeamFleet } from '../components/cloud/OrganizationSettings.js';
import { kindOf } from '../components/fleet/fleetArt.js';
import { FleetComputers } from '../components/fleet/FleetComputers.js';
import { FlowPage } from '../components/flow/FlowPage.js';
import { ART, liveOf, liveWord, useAnswers, useFleetBusy, type FleetRow, type Live } from '../components/fleet/fleetRows.js';
import type { FlowItem } from '../components/flow/flowModel.js';
import { tx, useTexts } from '../texts.js';
import { here, loaded, seen, writable, type Activity, type Form } from './fleetRouting.js';

/**
 * Fleet management (#5130): which computers take Fleet work and how much,
 * fleet-wide routing, and the chats Fleet placed. Prompts start in New chat
 * under Run on > Fleet; this page has no prompt box. Its structure follows
 * the admin portal's Fleet, with the flow map in place of its overview (#5815).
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

  const busy = useFleetBusy(ids);
  const rows: FleetRow[] = pool.map((p) => ({ id: p.id, name: p.name, online: p.online, host: fleet.hosts[p.id], kind: kindOf(fleet.forms[p.id], p.icon), live: p.online && busy.has(p.id) ? 'working' : liveOf(p.online, fleet.hosts[p.id], looks[p.id]?.activity) }));
  const openAllocation = (id: string) => { setFocus(id); setTab('allocation'); };

  const map = tab === 'map' && !guide;
  const drawn = JSON.stringify(rows.map((r) => [r.id, r.kind, ART[r.live], ['free', 'working', 'unknown'].includes(r.live) ? '' : liveWord(r.live)]));
  const drawnAs = useMemo(() => Object.fromEntries((JSON.parse(drawn) as [string, FleetRow['kind'], (typeof ART)[Live], string][]).map(([id, kind, art, note]) => [id, { kind, art, ...(note ? { note } : {}) }])), [drawn]);
  const editItem = (i: FlowItem) => { useStore.setState({ workflowFocus: { workflowId: i.id, runId: '', edit: true } }); useStore.getState().setView('workflows'); };
  const openRunners = () => { useStore.setState({ ciRunnersFocus: true }); useStore.getState().setView('workflows'); };

  return <div className="fleet-page h-full overflow-y-auto" data-fleet-page>
    <div className={`mx-auto flex min-w-0 flex-col px-5 ${map || (tab === 'allocation' && !guide) ? 'fleet-page-map h-full pt-8 pb-5' : 'max-w-3xl py-8'}`}>
      <div className="mb-3 flex items-center gap-2">
        <h1 className="view-title flex items-center gap-2"><FleetColorIcon className="h-6 w-6" /> Fleet</h1>
        <button type="button" className="btn ml-auto" aria-pressed={!!guide} data-fleet-setup-open onClick={() => goToGuide(guide ? null : Object.values(fleet.hosts).some((h) => h.model) ? 'computers' : 'open')}>Set up</button>
        <button type="button" className="btn" onClick={() => openSettingsPage('phone')}>Add computer</button>
      </div>
      {guide ? <FleetGuide step={guide} found={pool.map((p) => ({ id: p.id, name: p.name, online: p.online, models: p.online ? models[p.id] : [], activity: looks[p.id]?.activity }))} onClose={(to) => { goToGuide(null); setTab(to ?? 'map'); }} /> : <>
      <QuietTabs<Tab> label="Fleet" value={tab} onChange={(t) => { if (t === 'allocation') setFocus(''); setTab(t); }} className="mb-5" items={[
        { value: 'map', label: tx('Map') }, { value: 'computers', label: 'Computers' },
        { value: 'allocation', label: 'Allocation' }, { value: 'tasks', label: 'Tasks' },
        // A fleet shared with people: its computers, members and invitations.
        ...(shared || tab === 'team' ? [{ value: 'team' as const, label: tx('Team') }] : []),
      ]} />
      {tab === 'map' && <FlowPage page="fleet" looks={drawnAs} onEdit={editItem} onRunners={openRunners}
        extra={(id) => id && rows.some((r) => r.id === id) ? <button type="button" className="btn" onClick={() => openAllocation(id)}>{tx('Allocation')}</button> : null} />}
      {tab === 'computers' && <FleetComputers rows={rows} links={computers} onOpen={openAllocation} />}
      {tab === 'allocation' && <AllocationMap rows={rows} focus={focus} onFocus={setFocus} models={models} />}
      {tab === 'team' && <TeamFleet />}
      {tab === 'tasks' && <Tasks placements={fleet.placements} queue={fleet.queue} />}
      </>}
    </div>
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
