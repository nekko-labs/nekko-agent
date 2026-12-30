import React, { useEffect, useId, useState } from 'react';
import { editedStep, replacedByStart, type AutomationAnswer, type AutomationProposal, type ChatMessage, type NewWorkflow, type ToolResult, type Workflow, type WorkflowStep } from '@nekko-agent/shared';
import { accessWords, draftSteps, failWords, keepProposal, kindWords, notifyWords, orderBefore, replacedLater, runWords, sameAsProposed, startPassed, startWords, stepChanges, turnOnProposal, unattendedRefusal, type StepChange } from '../automationProposal.js';
import { AutomationsIcon } from '../automationsIcon.js';
import { CheckIcon } from '../icons.js';
import { useStore } from '../store.js';
import { msg, tx, useTexts } from '../texts.js';
import { WorkflowModelField } from './WorkflowEditor.js';

/** The chat a proposal's card belongs to: its messages, what was answered, and a way to answer where the person may. */
export interface AutomationProposalsValue {
  messages: readonly Pick<ChatMessage, 'toolResult'>[];
  answers?: Record<string, AutomationAnswer>;
  /** Absent where the person cannot act: a read-only view, or a chat on another computer. */
  answer?: (callId: string, answer: AutomationAnswer) => Promise<void>;
}

export const AutomationProposals = React.createContext<AutomationProposalsValue | null>(null);

function Field({ label, children, name }: { label: string; children: React.ReactNode; name: string }) {
  return (
    <div className="automation-proposal-field" data-proposal-field={name}>
      <dt className="text-xs text-ink-faint">{label}</dt>
      <dd className="min-w-0 text-sm text-ink">{children}</dd>
    </div>
  );
}

/** A changed value: what it was, where that is still known, then what it becomes. */
function Changed({ was, now }: { was?: string; now: string }) {
  return (
    <>
      {was !== undefined && <span className="block text-xs text-ink-faint">{tx('Before: {value}', { value: was || tx('not set') })}</span>}
      <span className="block">{now}</span>
    </>
  );
}

const STATE = { new: msg('New step'), changed: msg('Changed step'), removed: msg('Removed step') } as const;

/** Every step in full: the person says yes to these words, so none are cut. */
function Steps({ rows, order }: { rows: StepChange[]; order?: string[] | null }) {
  const all = rows.filter((r) => r.state !== 'removed').map((r) => r.step);
  return (
    <ol className="flex flex-col gap-2">
      {order && <li className="text-xs text-ink-faint" data-proposal-order>{tx('Order before: {steps}', { steps: order.join(', ') })}</li>}
      {rows.map(({ step, state, was, notes }) => {
        const failNoted = notes.some((n) => n.now === (failWords(step, all) ?? tx('If it fails, stop')));
        const fails = state === 'removed' || failNoted ? null : failWords(step, all);
        const kind = kindWords(step);
        return (
          <li key={`${state}_${step.id}`} data-proposal-step={state} className={state === 'removed' ? 'text-ink-faint' : undefined}>
            {(rows.length > 1 || state !== 'same') && (
              <span className="flex min-w-0 items-baseline gap-2">
                {step.name && <span className="min-w-0 font-medium wrap-anywhere" dir="auto">{step.name}</span>}
                {state !== 'same' && <span className="shrink-0 text-xs text-ink-faint">{tx(STATE[state])}</span>}
              </span>
            )}
            {kind && <span className="block text-xs text-ink-faint" data-proposal-kind={step.kind}>{kind}</span>}
            {was !== undefined && <span className="block whitespace-pre-wrap text-xs text-ink-faint wrap-anywhere" dir="auto">{tx('Before: {value}', { value: runWords(step, was, all) })}</span>}
            <span className={`block whitespace-pre-wrap text-ink-soft wrap-anywhere${step.kind === 'shell' ? ' font-mono text-xs' : ''}`} dir="auto">{runWords(step, step.run, all)}</span>
            {notes.map((n) => (
              <span key={n.now} className="mt-1 block text-ink-soft wrap-anywhere" data-proposal-note>
                {n.was !== undefined && <span className="block text-xs text-ink-faint">{tx('Before: {value}', { value: n.was })}</span>}
                <span className="block text-xs">{n.now}</span>
              </span>
            ))}
            {fails && <span className="block text-xs text-ink-faint">{fails}</span>}
          </li>
        );
      })}
    </ol>
  );
}

const starts = (triggers: NewWorkflow['triggers']) => (triggers ?? []).map(startWords).join(' · ');

/**
 * An automation the agent drafted, or a change to one (#5804,
 * spec/automation/automations-made-by-asking.md). The agent can only draft:
 * nothing is saved, on or running until the person presses the button here.
 */
export function AutomationProposalCard({ result }: { result: ToolResult }) {
  useTexts();
  const chat = React.useContext(AutomationProposals);
  const providers = useStore((s) => s.providers);
  const headingId = useId();
  const proposal = result.automation as AutomationProposal;
  const draft = proposal.kind === 'new' ? proposal.draft : null;
  const [model, setModel] = useState({ providerId: draft?.providerId ?? undefined, modelId: draft?.modelId ?? undefined });
  // undefined while it is being asked, so a button never runs ahead of the answer.
  const [refusal, setRefusal] = useState<string | null | undefined>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  // The automation a change is for, as it is saved now: undefined until read, null when it is gone.
  const [live, setLive] = useState<Workflow | null | undefined>(undefined);
  const changes = proposal.kind === 'change' ? proposal.workflowId : null;
  useEffect(() => {
    if (!changes) return;
    let on = true;
    const take = (all: Workflow[]) => { if (on) setLive(all.find((w) => w.id === changes) ?? null); };
    window.nekko.listWorkflows().then((s) => take(s.workflows), (e) => { if (on) setError(e instanceof Error ? e.message : String(e)); });
    const off = window.nekko.onWorkflowsUpdated((s) => take(s.workflows));
    return () => { on = false; off(); };
  }, [changes]);

  const picked = providers.find((p) => p.id === model.providerId);
  useEffect(() => {
    if (!draft || !picked) { setRefusal(null); return; }
    let live = true;
    setRefusal(undefined);
    unattendedRefusal(picked).then((r) => { if (live) setRefusal(r); }, () => { if (live) setRefusal(null); });
    return () => { live = false; };
  // The provider's own row changes identity with every settings save.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!draft, picked?.id, picked?.acpAgent?.allowUnattended]);

  const saved = chat?.answers?.[result.toolCallId];
  const answered = again && saved?.did === 'dismissed' ? undefined : saved;
  const replaced = !answered && !!chat && replacedLater(chat.messages, result.toolCallId, proposal);
  const passed = startPassed((draft ?? (proposal.kind === 'change' ? proposal.patch : {})).triggers, Date.now());
  const answer = replaced ? undefined : chat?.answer;
  const patch = proposal.kind === 'change' ? proposal.patch : null;
  /** The automation this would change, while it is still as it was when this was drafted. */
  const before = proposal.kind === 'change' && live && !answered && sameAsProposed(proposal, live) ? live : null;
  const name = draft ? draft.name : live?.name ?? (proposal.kind === 'change' ? proposal.name : '');

  const act = async (work: () => Promise<AutomationAnswer>) => {
    if (busy || !answer) return;
    setBusy(true);
    setError(null);
    try {
      await answer(result.toolCallId, await work());
      setAgain(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const yes = () => act(async () => {
    if (startPassed((draft ?? (proposal.kind === 'change' ? proposal.patch : {})).triggers, Date.now())) throw new Error(tx('That time has passed. Ask for a later one.'));
    const wf: Workflow = proposal.kind === 'change'
      ? await keepProposal(proposal)
      : await turnOnProposal(proposal.draft, { providerId: model.providerId!, modelId: model.modelId! });
    return { did: proposal.kind === 'change' ? 'kept' : 'on', workflowId: wf.id };
  });
  const no = () => act(async () => ({ did: 'dismissed' }));

  if (answered?.did === 'dismissed') {
    return (
      <div className="automation-proposal-line" data-automation-proposal="dismissed" role="status">
        <AutomationsIcon className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate" dir="auto">{draft ? tx('{name} was not turned on.', { name }) : tx('{name} stays as it was.', { name })}</span>
        {answer && <button type="button" className="btn btn-ghost ml-auto shrink-0 text-xs" onClick={() => setAgain(true)}>{tx('Show it again')}</button>}
      </div>
    );
  }

  const stepsNow = live?.steps ?? [];
  const stepsAfter = draft ? draft.steps ?? [] : patch?.steps ? patch.steps.map((e) => editedStep(stepsNow, e)).filter((s): s is WorkflowStep => !!s) : stepsNow;
  const mayWas = before ? accessWords(before) : undefined;
  const mayNow = accessWords({ toolAccess: patch?.toolAccess ?? live?.toolAccess, steps: stepsAfter });
  const mayMoved = !!patch && (patch.toolAccess !== undefined || (mayWas !== undefined && mayWas !== mayNow));
  const stepRows = draft ? draftSteps(stepsAfter)
    : patch?.steps ? stepChanges(patch, before?.steps ?? null, stepsNow, patch.toolAccess === undefined && live?.toolAccess === 'allowlist') : [];
  const asksLess = stepRows.filter((r) => r.state === 'removed' && r.step.kind === 'approve').map((r) => r.step.name).join(', ');
  const order = patch?.steps && before ? orderBefore(patch, before.steps) : null;
  const stepsMoved = draft ? stepRows.length > 0 : !!order || stepRows.some((r) => r.state !== 'same');
  const stale = !!patch && !answered && !busy && live !== undefined && !before;
  const why = passed ? tx('That time has passed. Ask for a later one.')
    : stale ? (live ? tx('It was changed after this was proposed. Ask again to work from how it is now.') : tx('This automation no longer exists.'))
    : !draft ? null
    : refusal ? tx('{why} Pick another model.', { why: refusal })
    : !picked || !model.modelId
      ? proposal.kind === 'new' && proposal.refused ? tx('{why} Pick another model.', { why: proposal.refused }) : tx('Pick the model it runs on.')
      : null;

  return (
    <section className="automation-proposal" aria-labelledby={headingId} data-automation-proposal={answered?.did ?? (replaced ? 'replaced' : 'open')} aria-busy={busy}>
      <header className="flex min-w-0 items-start gap-2">
        <AutomationsIcon className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-ink wrap-anywhere" dir="auto">{name}</h3>
          <p className="text-xs text-ink-faint">{draft ? tx('New automation') : tx('Change to an automation')}</p>
        </div>
      </header>
      <dl className="mt-4 flex flex-col gap-4">
        {patch?.name !== undefined && <Field name="name" label={tx('Name')}><Changed was={before?.name} now={patch.name} /></Field>}
        {(draft || patch?.triggers) && (
          <Field name="when" label={tx('When')}>
            {draft ? starts(draft.triggers) : <Changed was={before ? starts(before.triggers.filter(replacedByStart)) : undefined} now={starts(patch!.triggers)} />}
          </Field>
        )}
        {stepsMoved && <Field name="does" label={tx('What it does')}><Steps rows={stepRows} order={order} /></Field>}
        {asksLess && <Field name="yes" label={tx('Your yes')}><span className="font-medium">{tx('It will no longer wait for your yes at "{step}".', { step: asksLess })}</span></Field>}
        {(draft || mayMoved) && (
          <Field name="may" label={tx('What it may do')}>
            {draft ? accessWords(draft) : <Changed was={mayWas} now={mayNow} />}
          </Field>
        )}
        {(draft || patch?.notify !== undefined) && (
          <Field name="tells" label={tx('Tells you')}>
            {draft ? notifyWords(draft.notify) : <Changed was={before ? notifyWords(before.notify) : undefined} now={notifyWords(patch!.notify)} />}
          </Field>
        )}
        {draft && !answered && answer && (
          <Field name="model" label={tx('Model')}>
            <WorkflowModelField providers={providers} providerId={model.providerId} modelId={model.modelId} unsetLabel={tx('Pick a model')} localOnly={false}
              onChange={(providerId, modelId) => setModel({ providerId, modelId })} />
          </Field>
        )}
      </dl>
      {!answered && answer && why && <p className="mt-4 text-xs text-ink-soft" role="status" data-proposal-why>{why}</p>}
      {error && <p className="mt-4 text-xs text-danger" role="alert">{error}</p>}
      {answered ? (
        <div className="fade-in mt-4 flex min-w-0 items-center gap-2 text-sm text-ink-soft" role="status">
          <span style={{ color: 'var(--success)' }} aria-hidden="true"><CheckIcon className="h-4 w-4" /></span>
          <span className="min-w-0">{answered.did === 'on' ? tx('You turned this on.') : (live?.autoPaused && !live.enabled ? tx('You kept this change. The automation is still paused.') : tx('You kept this change.'))}</span>
          <button type="button" className="btn btn-ghost ml-auto shrink-0" onClick={() => useStore.getState().setView('workflows')}>{tx('Open Automations')}</button>
        </div>
      ) : replaced ? (
        <p className="mt-4 text-xs text-ink-faint" role="status">{tx('A newer draft is below.')}</p>
      ) : answer ? (
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void no()} data-proposal-no>{draft ? tx('Not now') : tx('Undo')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !!why || (draft ? refusal === undefined : !before)} onClick={() => void yes()} data-proposal-yes>{draft ? tx('Turn on') : tx('Keep')}</button>
        </div>
      ) : chat ? (
        <p className="mt-4 text-xs text-ink-faint">{tx('Open this chat on its own computer to answer.')}</p>
      ) : null}
    </section>
  );
}
