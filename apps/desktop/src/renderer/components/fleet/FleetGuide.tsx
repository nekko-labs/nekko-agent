import React, { useEffect, useState } from 'react';
import { NEKKO_CLOUD_LIVE } from '../RemoteAccess.js';
import { useStore } from '../../store.js';
import { createChat } from '../../newChatFolders.js';
import { fleetGate, useFleet } from '../../fleet.js';
import { applySetup, recommend, type Found, type SetupChoice } from '../../fleetSetup.js';
import { here, tiers, type Tier } from '../../views/fleetRouting.js';
import { saveDraft } from '../../composerDrafts.js';
import { openSettingsPage } from '../../settingsPage.js';
import { openSettingsPanel } from '../settingsPanels.js';
import { isTeamStep, TEAM_STEPS, TeamGuide } from './TeamGuide.js';
import { msg, tx, useTexts } from '../../texts.js';
import { Group, QuietTabs, Row } from '../primitives/Quiet.js';
import { CheckIcon, PhoneIcon, UserIcon } from '../../icons.js';
import { startFleetSetupChat } from '../FleetSetup.js';
import { ComputerArt } from './ComputerArt.js';
import { kindOf, type ArtState, type Kind } from './fleetArt.js';
import { FleetPicture, HandOffPicture } from './FleetPicture.js';
import { HoursEditor, partFor, WhenPicker, whenOf as whenOfPart, type When } from './WhenPicker.js';
import { goToGuide, useFleetGuide, type GuideStep } from './openFleetSetup.js';
import './fleet.css';

/**
 * Fleet's opening and its guided setup for one person (#5793): what Fleet is
 * for, how the computers find each other, which ones there are, when each
 * takes work, and a first job. The step is kept outside the page, so signing
 * in or adding a computer in Settings comes back to the same place.
 */

const STEPS: readonly GuideStep[] = ['find', 'computers', 'parts', 'first'];
const LEGEND: readonly { kind: Kind; state: ArtState; text: string }[] = [
  { kind: 'laptop', state: 'free', text: msg('Laptop') }, { kind: 'pc', state: 'free', text: msg('Desktop') }, { kind: 'server', state: 'free', text: msg('Server') },
  { kind: 'vm', state: 'free', text: msg('VM') }, { kind: 'server', state: 'working', text: msg('Working') }, { kind: 'laptop', state: 'off', text: msg('Asleep') },
];
const JOBS = [msg('Summarize a long PDF'), msg('Review my last commit'), msg('Plan a small project')] as const;
const TASKS: Record<Tier, string> = { Quick: msg('Quick tasks, with {model}'), Standard: msg('Everyday tasks, with {model}'), Heavy: msg('Heavy tasks, with {model}') };

export const whenOf = (c: Pick<SetupChoice, 'takesWork' | 'model' | 'role' | 'hours'>): When => whenOfPart({ takes: c.takesWork && !!c.model, dedicated: c.role === 'Dedicated', hours: c.hours });
export function choiceFor(when: When, before?: SetupChoice['hours']): Partial<SetupChoice> {
  if (when === 'off') return { takesWork: false };
  const { dedicated, hours } = partFor(when, before);
  return { takesWork: true, role: dedicated ? 'Dedicated' : 'Personal', hours };
}

const nameOf = (f: { id: string; name: string }) => f.id === here ? tx('This computer') : f.name;
const toastError = (e: unknown) => useStore.getState().pushToast('error', e instanceof Error ? e.message : String(e));

/** A blank chat set to run on Fleet, with the job typed in and not sent. */
async function startFirstJob(text: string): Promise<void> {
  const session = await createChat(useStore.getState());
  if (text) saveDraft(session.id, { text, images: [] });
  useFleet.getState().choose(session.id, true);
  await useStore.getState().refreshSessions();
  useStore.getState().showNewChat(session.id);
}

/** Whether Fleet can run here: a plan that includes it, or a server of your own. `null` while asking. */
function useFleetReady(): { ready: boolean; plan: boolean } | null {
  const computers = useStore((s) => s.computers);
  const [cloud, setCloud] = useState<Parameters<typeof fleetGate>[0] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const take = (s: Parameters<typeof fleetGate>[0]) => { if (live) setCloud(s ?? null); };
    if (window.nekko.cloudStatus) window.nekko.cloudStatus().then(take, () => take(null)); else take(null);
    const off = window.nekko.onCloudStatus?.(take);
    return () => { live = false; off?.(); };
  }, []);
  return cloud === undefined ? null : { ready: fleetGate(cloud, computers) === 'ready', plan: fleetGate(cloud, []) === 'ready' };
}

export function FleetGuide({ step, found, onClose }: { step: GuideStep; found: Found[]; onClose: (to?: 'team') => void }) {
  useTexts();
  const access = useFleetReady();
  const fromPhone = useFleetGuide((g) => g.fromPhone);
  const steps = isTeamStep(step) ? TEAM_STEPS : STEPS;
  const at = steps.indexOf(step as never);
  return (
    <section className="fleet-guide" aria-label={tx('Set up Fleet')} data-fleet-setup={step}>
      {at >= 0 && <ol className="fleet-guide-steps" aria-label={tx('Step {n} of {total}', { n: at + 1, total: steps.length })}>
        {steps.map((s, i) => <li key={s} data-done={i <= at} aria-current={s === step ? 'step' : undefined} />)}
      </ol>}
      {fromPhone && <p className="mb-3 flex items-center gap-1.5 text-xs text-ink-soft" data-fleet-from-phone><PhoneIcon className="h-3.5 w-3.5" />{tx('Opened from your phone')}</p>}
      {step === 'open' && <Opening onSolo={() => goToGuide(access?.ready ? 'computers' : 'find')} onClose={() => onClose()} />}
      {isTeamStep(step) && <TeamGuide step={step} onClose={() => onClose('team')} />}
      {step === 'find' && <Find plan={!!access?.plan} />}
      {step === 'computers' && <Computers found={found} skippedFind={!!access?.ready} onClose={() => onClose()} />}
      {step === 'parts' && <Parts found={found} onClose={() => onClose()} />}
      {step === 'first' && <FirstJob ready={!!access?.ready} checking={!access} onClose={() => onClose()} />}
    </section>
  );
}

function Opening({ onSolo, onClose }: { onSolo: () => void; onClose: () => void }) {
  return <>
    <h2>{tx('Put every computer to work')}</h2>
    <p className="fleet-guide-lead">{tx('You have more power than you use. Fleet sends each chat to a computer that is free.')}</p>
    <div className="fleet-who">
      <button type="button" data-fleet-solo onClick={onSolo}><HandOffPicture /><b>{tx('Just me')}</b><span>{tx('A laptop and a spare PC, a Mac mini or a server')}</span></button>
      <button type="button" data-fleet-company onClick={() => goToGuide('team')}><FleetPicture /><b>{tx('My team or company')}</b><span>{tx('Computers, servers and VMs that people share')}</span></button>
    </div>
    <ul className="fleet-legend">{LEGEND.map((l) => <li key={l.text}><ComputerArt kind={l.kind} state={l.state} width={26} />{tx(l.text)}</li>)}</ul>
    <div className="fleet-guide-foot"><button type="button" className="btn btn-quiet" onClick={onClose}>{tx('Skip for now')}</button></div>
  </>;
}

function Foot({ back, next, disabled, onNext }: { back?: GuideStep; next: string; disabled?: boolean; onNext: () => void }) {
  return <div className="fleet-guide-foot">
    {back && <button type="button" className="btn btn-quiet" onClick={() => goToGuide(back)}>{tx('Back')}</button>}
    <button type="button" className="btn btn-primary ml-auto" data-fleet-setup-next disabled={disabled} onClick={onNext}>{next}</button>
  </div>;
}

function Find({ plan }: { plan: boolean }) {
  // Nekko Cloud can be chosen where it already works: on a plan, or once it is open to everyone.
  const cloudOpen = plan || NEKKO_CLOUD_LIVE;
  const [way, setWay] = useState<'cloud' | 'own'>(cloudOpen ? 'cloud' : 'own');
  useEffect(() => { if (plan) setWay('cloud'); }, [plan]);
  const option = (id: 'cloud' | 'own', title: string, detail: string, disabled = false) => (
    <Row role="radio" aria-checked={way === id} selected={way === id} stacked disabled={disabled} title={title} detail={detail}
      meta={way === id ? <CheckIcon className="h-4 w-4 text-accent" /> : undefined} onClick={() => setWay(id)} />
  );
  return <>
    <h2>{tx('How should they find each other?')}</h2>
    <p className="fleet-guide-lead">{tx('You can change this later in Settings.')}</p>
    <div role="radiogroup" aria-label={tx('How should they find each other?')}>
      {option('cloud', tx('Nekko Cloud'), plan ? tx('Works from anywhere. In your plan.') : cloudOpen ? tx('Works from anywhere. Part of Pro.') : tx('Coming soon'), !cloudOpen)}
      {option('own', tx('Your own server'), tx('Free. You keep a relay running.'))}
    </div>
    <Foot back="open" next={tx('Continue')} onNext={() => {
      goToGuide('computers');
      if (way === 'cloud' && !plan) { openSettingsPanel('plan'); openSettingsPage('account'); }
    }} />
  </>;
}

/** What each computer is, for its drawing. */
function useKinds(): (id: string) => Kind {
  const forms = useFleet((f) => f.forms), computers = useStore((s) => s.computers), icon = useStore((s) => s.settings?.machineIcon);
  return (id) => kindOf(forms[id], id === here ? icon : computers.find((c) => c.id === id)?.icon);
}

function Computers({ found, skippedFind, onClose }: { found: Found[]; skippedFind: boolean; onClose: () => void }) {
  const others = found.filter((f) => f.id !== here);
  const kind = useKinds();
  return <>
    <h2>{others.length ? tx('Your computers') : tx('Bring in your other computer')}</h2>
    <p className="fleet-guide-lead">{others.length ? tx('Add more now, or whenever you like.') : tx('Open Nekko Agent there, then connect it here. It shows up by itself.')}</p>
    <Group label={tx('Your computers')}>
      {found.map((f) => <Row key={f.id} leading={<ComputerArt kind={kind(f.id)} state={stateOf(f)} width={40} />} title={nameOf(f)} data-fleet-found={f.id}
        meta={<Now found={f} />} />)}
    </Group>
    <button type="button" className="btn mt-2" data-fleet-setup-add onClick={() => openSettingsPage('phone')}>{tx('Add a computer')}</button>
    {others.length
      ? <Foot back={skippedFind ? 'open' : 'find'} next={tx('Continue')} onNext={() => goToGuide('parts')} />
      : <Foot back={skippedFind ? 'open' : 'find'} next={tx('Finish later')} onNext={onClose} />}
  </>;
}

const stateOf = (f: Found): ArtState => !f.online ? 'off' : f.id !== here && (f.activity === 'working' || f.activity === 'strained') ? 'working' : 'free';

/** What a computer is doing now, in a word beside its drawing. */
function Now({ found: f }: { found: Found }) {
  const person = f.online && f.id !== here && f.activity === 'person';
  const word = !f.online ? tx('Offline') : person ? tx('Someone is using it') : stateOf(f) === 'working' ? tx('Working') : tx('Ready');
  return <span className="inline-flex items-center gap-1.5 text-ink-soft">{person && <UserIcon className="h-3 w-3" />}{word}</span>;
}

function Parts({ found, onClose }: { found: Found[]; onClose: () => void }) {
  const [edits, setEdits] = useState<Record<string, Partial<SetupChoice>>>({});
  const [more, setMore] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const checking = found.some((f) => f.online && !f.models);
  const hosts = useFleet((f) => f.hosts);
  const kind = useKinds();
  // Hours someone chose before are kept until they choose otherwise here.
  const choices: SetupChoice[] = found.map((f) => ({ ...recommend(f), ...(hosts[f.id]?.hours ? { hours: hosts[f.id].hours } : {}), ...edits[f.id] }));
  const edit = (id: string, patch: Partial<SetupChoice>) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...patch } }));
  const line = (c: SetupChoice, f: Found) => !f.online ? tx('Offline. Set it up when it is back.') : !f.models ? tx('Checking…') : !f.models.length ? tx('No model loaded there') : tx(TASKS[c.largestTask], { model: c.model });
  const withAgent = async () => {
    setStarting(true);
    try { await startFleetSetupChat(found); useFleet.getState().seeSetup(); onClose(); } catch (e) { toastError(e); } finally { setStarting(false); }
  };
  const apply = () => { applySetup({ preference: useFleet.getState().preference, computers: choices }, found.map((f) => f.id)); goToGuide('first'); };
  return <>
    <h2>{tx('When should each one work?')}</h2>
    <p className="fleet-guide-lead">{tx('This is what Nekko suggests. Change anything; nothing starts until you say so.')}</p>
    {choices.map((c, i) => {
      const f = found[i], can = f.online && !!f.models?.length, open = more === c.id && can;
      return <div key={c.id} data-fleet-setup-computer={c.id}>
        <div className="fleet-part">
          <ComputerArt kind={kind(c.id)} state={stateOf(f)} width={40} />
          <div className="fleet-part-name"><b>{nameOf(c)}</b><span>{line(c, f)}</span></div>
          {can && <WhenPicker name={nameOf(c)} value={whenOf(c)} onChange={(w) => edit(c.id, choiceFor(w, c.hours))} />}
          {can && <button type="button" className="btn btn-quiet" aria-expanded={open} data-fleet-setup-more onClick={() => setMore(open ? null : c.id)}>{tx('More')}</button>}
          {f.id === here && f.online && f.models?.length === 0 && <button type="button" className="btn" onClick={() => useStore.getState().setView('models')}>{tx('Choose a model')}</button>}
        </div>
        {can && whenOf(c) === 'hours' && <div className="pb-3"><HoursEditor name={nameOf(c)} value={c.hours!} onChange={(hours) => edit(c.id, { hours })} /></div>}
        {open && <div className="pb-3">
          <Row title={tx('Model')} trailing={<select className="quiet-field text-xs" aria-label={tx('Model on {name}', { name: nameOf(c) })} value={c.model} onChange={(e) => edit(c.id, { model: e.target.value })}>{f.models!.map((m) => <option key={m} value={m}>{m}</option>)}</select>} />
          <Row title={tx('Largest task')} trailing={<QuietTabs<Tier> role="radiogroup" label={tx('Largest task on {name}', { name: nameOf(c) })} value={c.largestTask} onChange={(largestTask) => edit(c.id, { largestTask })} items={tiers.map((t) => ({ value: t, label: { Quick: tx('Quick'), Standard: tx('Everyday'), Heavy: tx('Heavy') }[t] }))} />} />
        </div>}
      </div>;
    })}
    <button type="button" className="mt-3 text-xs font-medium text-accent hover:underline disabled:opacity-50" data-fleet-setup-agent disabled={starting || checking} onClick={() => void withAgent()}>{starting ? tx('Starting the chat…') : tx('Talk it through with an agent instead')}</button>
    <Foot back="computers" next={tx('Looks good')} disabled={checking || starting || !choices.some((c) => c.takesWork && c.model)} onNext={apply} />
  </>;
}

function FirstJob({ ready, checking, onClose }: { ready: boolean; checking: boolean; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const start = async (text: string) => {
    setBusy(true);
    try { await startFirstJob(text); onClose(); } catch (e) { toastError(e); } finally { setBusy(false); }
  };
  const off = busy || checking || !ready;
  return <>
    <h2>{tx('Send it something real')}</h2>
    <p className="fleet-guide-lead">{checking || ready ? tx('Pick one, or type your own. You can edit it before it goes.') : tx('Fleet is set up. To send work, it needs Nekko Cloud Pro or a server of your own.')}</p>
    <div className="flex flex-wrap gap-2">
      {JOBS.map((job) => <button key={job} type="button" className="btn" data-fleet-first-job disabled={off} onClick={() => void start(tx(job))}>{tx(job)}</button>)}
    </div>
    <div className="fleet-guide-foot">
      <button type="button" className="btn btn-quiet" onClick={onClose}>{tx('Go to Fleet')}</button>
      {ready && <button type="button" className="btn btn-primary ml-auto" data-fleet-setup-chat disabled={off} onClick={() => void start('')}>{tx('Open a chat')}</button>}
    </div>
  </>;
}
