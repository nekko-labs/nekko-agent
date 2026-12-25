import React, { useState } from 'react';
import { SKILLS, skillTurnText } from '@nekko-agent/shared';
import { defaultChatFolder, useStore } from '../store.js';
import { useFleet } from '../fleet.js';
import { applySetup, recommendAll, setupBrief, type Found, type Role, type SetupChoice, type SetupProposal } from '../fleetSetup.js';
import { here, tiers, type Preference, type Tier } from '../views/fleetRouting.js';
import { initialChatBrain } from './ChatPane.settings.js';
import { QuietTabs, Row } from './primitives/Quiet.js';
import { Toggle } from './primitives/Toggle.js';
import { CheckIcon } from '../icons.js';
import { FleetColorIcon } from '../navIcons.js';

/**
 * Fleet setup's shared parts (#5225): the routing choice, the chat that sets
 * Fleet up with an agent (its reply ends in `FleetSetupCard`), and that card.
 * The guided steps a person goes through are `fleet/FleetGuide.tsx`.
 */
export const ROUTING: { value: Preference; title: string; detail: string }[] = [
  { value: 'Balanced', title: 'Balanced', detail: 'Match task size and keep big computers for big work. Recommended' },
  { value: 'Dedicated', title: 'Favor dedicated', detail: 'Use always-on computers first' },
  { value: 'Personal', title: 'Favor personal', detail: 'Use idle personal computers first' },
];

const knownIds = () => [here, ...(useStore.getState().computers ?? []).map((c) => c.id)];

export function Routing({ value, onChange }: { value: Preference; onChange: (p: Preference) => void }) {
  return <div role="radiogroup" aria-label="Routing">
    {ROUTING.map((o) => <Row key={o.value} role="radio" aria-checked={value === o.value} selected={value === o.value} stacked title={o.title} detail={o.detail}
      leading={<span aria-hidden className="inline-block h-4 w-4 rounded-full" style={{ boxShadow: value === o.value ? 'inset 0 0 0 5px var(--accent)' : 'inset 0 0 0 1.5px var(--ink-faint)' }} />}
      onClick={() => onChange(o.value)} />)}
  </div>;
}

/**
 * Easy setup with an agent: a chat that runs the built-in fleet-setup skill
 * with what Nekko found. Only names, ids, loaded models and presence go in.
 */
let starting = false;
export async function startFleetSetupChat(found: Found[]): Promise<string> {
  if (starting) throw new Error('Fleet setup is already starting.');
  starting = true;
  try {
    const skill = SKILLS.find((s) => s.name === 'fleet-setup');
    if (!skill) throw new Error('The fleet-setup skill is missing.');
    await useStore.getState().refreshProviders();
    const state = useStore.getState();
    const brain = initialChatBrain(null, state);
    const modelId = brain.modelId ?? state.models.find((m) => m.providerId === brain.providerId)?.id;
    if (!brain.providerId || !modelId) { state.setView('models'); throw new Error('Choose a chat model, then start Fleet setup again.'); }
    const session = await window.nekko.createSession(defaultChatFolder(state));
    await window.nekko.setSessionOptions(session.id, { title: 'Fleet setup', mode: 'ask', orchestrate: false }, { chatOnly: true });
    await state.refreshSessions();
    state.showNewChat(session.id);
    const input = 'Set up my Fleet';
    const text = skillTurnText(`${skill.template}\n\n${setupBrief(found, recommendAll(found))}`, input);
    await window.nekko.sendChat({ sessionId: session.id, providerId: brain.providerId, modelId, text, skill: { name: skill.name, input }, noTools: true });
    return session.id;
  } finally { starting = false; }
}

/**
 * The setup card a fleet-setup reply ends with: each computer's part, to
 * change and apply. Model stays as the agent chose it; the Fleet page changes it.
 */
export function FleetSetupCard({ proposal }: { proposal: SetupProposal }) {
  const [choices, setChoices] = useState(proposal.computers);
  const [preference, setPreference] = useState(proposal.preference);
  const [applied, setApplied] = useState(false);
  const known = knownIds();
  const edit = (id: string, patch: Partial<SetupChoice>) => { setApplied(false); setChoices((l) => l.map((c) => c.id === id ? { ...c, ...patch } : c)); };
  const taking = choices.filter((c) => c.takesWork && c.model).length;
  const apply = () => {
    const n = applySetup({ preference, computers: choices }, known);
    setApplied(true);
    useStore.getState().pushToast('success', `Fleet is set up: ${n} ${n === 1 ? 'computer takes' : 'computers take'} work.`);
  };
  const open = () => useStore.getState().setView('fleet');
  return <div className="my-3 rounded-2xl bg-surface px-3 pt-3 pb-2 shadow-(--shadow-md)" data-fleet-setup-card aria-label="Fleet setup">
    <div className="mb-2 flex items-center gap-2 px-1 text-sm font-semibold text-ink">
      <FleetColorIcon className="h-4 w-4" /> Fleet setup
      <span className="ml-auto text-xs font-normal text-ink-faint">{taking} of {choices.length} take work · {ROUTING.find((r) => r.value === preference)?.title}</span>
    </div>
    {choices.map((c) => {
      const unknown = !known.includes(c.id);
      const off = unknown || !c.model;
      return <Row key={c.id} dense stacked title={c.name} disabled={off || !c.takesWork} data-fleet-setup-choice={c.id}
        detail={unknown ? 'Not one of your computers' : c.takesWork && c.model ? [c.model, c.why].filter(Boolean).join(' · ') : c.why || 'Not in the fleet'}
        trailing={<span className="flex items-center gap-2">
          {!off && c.takesWork && <>
            <QuietTabs<Role> role="radiogroup" label={`${c.name} role`} value={c.role} onChange={(role) => edit(c.id, { role })} items={[{ value: 'Personal', label: 'Personal' }, { value: 'Dedicated', label: 'Dedicated' }]} />
            <QuietTabs<Tier> role="radiogroup" label={`${c.name} largest task`} value={c.largestTask} onChange={(largestTask) => edit(c.id, { largestTask })} items={tiers.map((t) => ({ value: t, label: t }))} />
          </>}
          <Toggle label={`${c.name} takes Fleet work`} value={!off && c.takesWork} disabled={off} onChange={(v) => edit(c.id, { takesWork: v })} />
        </span>} />;
    })}
    <div className="mt-2 flex items-center gap-2 px-1">
      <select className="quiet-field w-auto! text-xs" aria-label="Routing" value={preference} onChange={(e) => { setApplied(false); setPreference(e.target.value as Preference); }}>
        {ROUTING.map((r) => <option key={r.value} value={r.value}>{r.title}</option>)}
      </select>
      <span className="ml-auto" />
      {applied && <span className="flex items-center gap-1 text-xs text-ink-soft" role="status"><CheckIcon className="h-3.5 w-3.5 text-accent" /> Applied</span>}
      <button type="button" className="btn text-xs" onClick={open}>Open Fleet</button>
      <button type="button" className="btn btn-primary text-xs" data-fleet-setup-card-apply disabled={applied} onClick={apply}>Apply to Fleet</button>
    </div>
  </div>;
}
