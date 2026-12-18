import React, { useState } from 'react';
import { SKILLS, skillTurnText } from '@nekko-agent/shared';
import { defaultChatFolder, useStore } from '../store.js';
import { useFleet } from '../fleet.js';
import { applySetup, choiceLine, recommend, recommendAll, setupBrief, type Found, type Role, type SetupChoice, type SetupProposal } from '../fleetSetup.js';
import { here, tiers, type Preference, type Tier } from '../views/fleetRouting.js';
import { initialChatBrain } from './ChatPane.settings.js';
import { Group, QuietTabs, Row } from './primitives/Quiet.js';
import { Toggle } from './primitives/Toggle.js';
import { ChatIcon, CheckIcon, ComputerIcon } from '../icons.js';
import { FleetColorIcon } from '../navIcons.js';

/**
 * Fleet setup (#5225): opened by the first visit to Fleet and by Set up in its
 * head. Two ways: Easy setup with an agent (a chat with the built-in
 * fleet-setup skill, whose reply ends in `FleetSetupCard`), or the person goes
 * through each computer with Nekko's recommendation filled in, then reviews.
 * Nothing changes before Apply.
 */
export const ROUTING: { value: Preference; title: string; detail: string }[] = [
  { value: 'Balanced', title: 'Balanced', detail: 'Match task size and keep big computers for big work. Recommended' },
  { value: 'Dedicated', title: 'Favor dedicated', detail: 'Use always-on computers first' },
  { value: 'Personal', title: 'Favor personal', detail: 'Use idle personal computers first' },
];

type Step = 'how' | 'computers' | 'review';
const STEPS: { value: Step; label: string }[] = [{ value: 'how', label: 'How' }, { value: 'computers', label: 'Computers' }, { value: 'review', label: 'Review' }];

const knownIds = () => [here, ...(useStore.getState().computers ?? []).map((c) => c.id)];

export function FleetSetup({ found, onClose }: { found: Found[]; onClose: () => void }) {
  const [step, setStep] = useState<Step>('how');
  const [edits, setEdits] = useState<Record<string, Partial<SetupChoice>>>({});
  const [preference, setPreference] = useState<Preference>('Balanced');
  const [starting, setStarting] = useState(false);
  const checking = found.some((f) => f.online && !f.models);
  const choices = found.map((f) => ({ ...recommend(f), ...edits[f.id] }));
  const edit = (id: string, patch: Partial<SetupChoice>) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...patch } }));
  const online = found.filter((f) => f.online).length;

  const withAgent = async () => {
    setStarting(true);
    try {
      await startFleetSetupChat(found);
      useFleet.getState().seeSetup();
      onClose();
    } catch (e) {
      useStore.getState().pushToast('error', e instanceof Error ? e.message : 'Could not start Fleet setup.');
    } finally { setStarting(false); }
  };
  const apply = () => {
    const n = applySetup({ preference, computers: choices }, knownIds());
    useStore.getState().pushToast('success', n ? `Fleet is set up: ${n} ${n === 1 ? 'computer takes' : 'computers take'} work.` : 'Fleet is set up. No computer takes work yet.');
    onClose();
  };

  return <section className="flex max-w-xl flex-col" aria-label="Set up Fleet" data-fleet-setup={step}>
    <h2 className="text-base font-semibold text-ink">Set up Fleet</h2>
    <p className="mt-1 text-xs text-ink-faint">
      {checking ? 'Finding your computers…' : `Found ${found.length} ${found.length === 1 ? 'computer' : 'computers'}, ${online} online.`} Nekko recommends a part for each; you review it before anything changes.
    </p>
    <ol className="mt-3 mb-5 flex gap-4 text-xs" aria-label="Steps">
      {STEPS.map((s, i) => <li key={s.value} aria-current={s.value === step ? 'step' : undefined} className={s.value === step ? 'font-medium text-ink' : 'text-ink-faint'}>{i + 1} {s.label}</li>)}
    </ol>

    {step === 'how' && <>
      <Row stacked selected role="button" title="Easy setup with an agent" data-fleet-setup-agent
        detail={starting ? 'Starting the chat…' : checking ? 'Checking your computers first…' : 'An agent walks you through it in a chat and lays out what it recommends'}
        meta={<span className="text-xs text-ink-faint">Recommended</span>}
        leading={<ChatIcon className="h-4 w-4 text-accent" />} disabled={starting || checking} onClick={() => void withAgent()} />
      <Row stacked role="button" title="Set it up myself" detail="Go through each computer with the recommendations filled in" data-fleet-setup-manual
        leading={<ComputerIcon className="h-4 w-4" />} onClick={() => setStep('computers')} />
      <div className="mt-5"><button type="button" className="text-xs font-medium text-accent hover:underline" onClick={onClose}>Skip for now</button></div>
    </>}

    {step === 'computers' && <div className="flex flex-col gap-5">
      {choices.map((c) => {
        const f = found.find((x) => x.id === c.id)!;
        return <Group key={c.id} title={c.name} meta={c.why} data-fleet-setup-computer={c.id}>
          <ChoiceRows choice={c} models={f.models ?? []} disabled={!f.online || !f.models?.length} onChange={(p) => edit(c.id, p)} />
        </Group>;
      })}
      <Group title="Routing" label="Routing">
        <Routing value={preference} onChange={setPreference} />
      </Group>
      <div className="flex gap-2">
        <button type="button" className="btn" onClick={() => setStep('how')}>Back</button>
        <button type="button" className="btn btn-primary ml-auto" disabled={checking} onClick={() => setStep('review')}>Review</button>
      </div>
    </div>}

    {step === 'review' && <div className="flex flex-col">
      {choices.map((c) => <Row key={c.id} stacked title={c.name} detail={choiceLine(c)} disabled={!c.takesWork}
        meta={c.takesWork && c.model ? <CheckIcon className="h-4 w-4 text-accent" /> : undefined} />)}
      <Row stacked title="Routing" detail={ROUTING.find((r) => r.value === preference)?.title} />
      <div className="mt-5 flex gap-2">
        <button type="button" className="btn" onClick={() => setStep('computers')}>Back</button>
        <button type="button" className="btn btn-primary ml-auto" data-fleet-setup-apply onClick={apply}>Apply</button>
      </div>
    </div>}
  </section>;
}

function ChoiceRows({ choice: c, models, disabled, onChange }: { choice: SetupChoice; models: string[]; disabled: boolean; onChange: (p: Partial<SetupChoice>) => void }) {
  const off = disabled || !c.takesWork;
  return <>
    <Row title="Takes Fleet work" trailing={<Toggle label={`${c.name} takes Fleet work`} value={c.takesWork && !!c.model} disabled={disabled} onChange={(v) => onChange({ takesWork: v })} />} />
    <Row title="Model" trailing={<select className="quiet-field text-xs" aria-label={`${c.name} model`} value={c.model} disabled={off} onChange={(e) => onChange({ model: e.target.value })}>
      {!models.length && <option value="">No model loaded</option>}
      {models.map((m) => <option key={m} value={m}>{m}</option>)}
    </select>} />
    <Row title="Role" trailing={<QuietTabs<Role> role="radiogroup" label={`${c.name} role`} value={c.role} onChange={(role) => !off && onChange({ role })} items={[{ value: 'Personal', label: 'Personal' }, { value: 'Dedicated', label: 'Dedicated' }]} />} />
    <Row title="Largest task" trailing={<QuietTabs<Tier> role="radiogroup" label={`${c.name} largest task`} value={c.largestTask} onChange={(largestTask) => !off && onChange({ largestTask })} items={tiers.map((t) => ({ value: t, label: t }))} />} />
  </>;
}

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
