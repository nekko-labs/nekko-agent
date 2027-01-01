import React, { useEffect, useMemo, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { useStore } from '../../store.js';
import { profilesOf } from '../../profiles.js';
import {
  ArtifactsColorIcon, AutomationsColorIcon, ChatColorIcon, CodeColorIcon, DesignColorIcon, FleetColorIcon,
  MemoryColorIcon, ModelsColorIcon, PluginsColorIcon, SettingsColorIcon,
} from '../../navIcons.js';
import { earn, hideMilestones, milestoneRows, milestonesHidden, MILESTONES, readEarned, saveEarned, type Earned, type MilestoneFacts, type MilestoneIcon } from './milestoneRules.js';

const ICONS: Record<MilestoneIcon, (p: { className?: string }) => React.JSX.Element> = {
  chat: ChatColorIcon, automation: AutomationsColorIcon, library: ArtifactsColorIcon, fleet: FleetColorIcon, plugin: PluginsColorIcon,
  model: ModelsColorIcon, sync: MemoryColorIcon, settings: SettingsColorIcon, agent: DesignColorIcon, code: CodeColorIcon,
};

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });

/** The row of milestones on its own, so it can be drawn from any facts. */
export function MilestonesView({ earned, facts, onHide }: { earned: Earned; facts: MilestoneFacts; onHide: () => void }) {
  useTexts();
  const [all, setAll] = useState(false);
  const rows = milestoneRows(earned, facts);
  const got = rows.filter((r) => r.earnedAt !== undefined);
  // Folded: your latest four, then the two you are closest to.
  const shown = all ? rows : [...got.slice(-4), ...rows.filter((r) => r.earnedAt === undefined)].slice(0, 6);
  return (
    <section className="milestones" aria-labelledby="milestones-heading" data-testid="milestones">
      <div className="flex items-center gap-2">
        <h3 id="milestones-heading" className="text-sm font-semibold text-ink">{tx('Milestones')}</h3>
        <span className="text-xs text-ink-faint">{tx('{n} of {total}', { n: got.length, total: MILESTONES.length })}</span>
        <span className="ml-auto flex gap-2">
          <button type="button" className="btn btn-quiet" onClick={onHide}>{tx('Hide')}</button>
          <button type="button" className="btn btn-quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? tx('Show fewer') : tx('See all')}</button>
        </span>
      </div>
      <ul className="milestone-grid">
        {shown.map((m) => {
          const Icon = ICONS[m.icon];
          return (
            <li key={m.id} data-milestone={m.id} data-earned={m.earnedAt !== undefined}>
              <span className="milestone-icon" aria-hidden="true"><Icon /></span>
              <span>{tx(m.title)}</span>
              <small>{m.earnedAt !== undefined ? day(m.earnedAt) : m.progress && m.done > 0 ? tx('{n} of {total}', { n: m.done, total: m.goal }) : tx('Not yet')}</small>
            </li>
          );
        })}
      </ul>
      {all && <p className="text-xs text-ink-faint">{tx('Counted on this computer. Never sent anywhere.')}</p>}
    </section>
  );
}

export function Milestones({ cloud, active }: { cloud: CloudStatus | null; active: boolean }) {
  const sessions = useStore((s) => s.sessions);
  const hasFleet = useStore((s) => s.hasFleet);
  const settings = useStore((s) => s.settings);
  const [hidden, setHidden] = useState(milestonesHidden);
  const [counts, setCounts] = useState({ automations: 0, plugins: 0, skills: 0, phones: 0 });
  const [earned, setEarned] = useState(readEarned);

  useEffect(() => {
    if (!active || hidden) return;
    let live = true;
    const size = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    const n = window.nekko;
    // One that can't be read counts as none this time; it is asked again on the next visit.
    void Promise.all([
      n.listTasks?.().then(size, () => 0), n.listWorkflows?.().then((w) => size(w?.workflows?.filter((f) => !f.chat)), () => 0), n.listPlugins?.().then(size, () => 0),
      n.listInstalledSkills?.().then(size, () => 0), n.getRemoteStatus?.().then((r) => size(r?.devices?.filter((d) => !d.revoked)), () => 0),
    ]).then(([tasks = 0, workflows = 0, plugins = 0, skills = 0, phones = 0]) => { if (live) setCounts({ automations: tasks + workflows, plugins, skills, phones }); });
    return () => { live = false; };
  }, [active, hidden]);

  const facts = useMemo<MilestoneFacts>(() => ({ ...counts, sessions, hasFleet, cloud, profiles: profilesOf(settings).length, now: Date.now() }), [counts, sessions, hasFleet, cloud, settings]);
  useEffect(() => {
    if (!active || hidden) return;
    const next = earn(earned, facts);
    if (next !== earned) { setEarned(next); saveEarned(next); }
  }, [active, hidden, earned, facts]);

  const set = (v: boolean) => { hideMilestones(v); setHidden(v); };
  if (hidden) return <div className="milestones flex justify-end"><button type="button" className="btn btn-quiet" onClick={() => set(false)}>{tx('Show milestones')}</button></div>;
  return <MilestonesView earned={earned} facts={facts} onHide={() => set(true)} />;
}
