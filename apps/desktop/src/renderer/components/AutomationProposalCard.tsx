import React, { useEffect, useId, useState } from 'react';
import type { AutomationAnswer, AutomationProposal, ChatMessage, NewWorkflow, ToolResult, Workflow } from '@nekko-agent/shared';
import { accessWords, failWords, keepProposal, notifyWords, replacedLater, startPassed, startWords, stepChanges, turnOnProposal, unattendedRefusal, type StepChange } from '../automationProposal.js';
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

/** A changed value: what it was, then what it becomes. */
function Changed({ was, now }: { was: string; now: string }) {
  return (
    <>
      <span className="block text-xs text-ink-faint">{tx('Before: {value}', { value: was || tx('not set') })}</span>
      <span className="block">{now}</span>
    </>
  );
}

const STATE = { new: msg('New step'), changed: msg('Changed step'), removed: msg('Removed step') } as const;

/** Every step in full: the person says yes to these words, so none are cut. */
function Steps({ rows }: { rows: StepChange[] }) {
  const all = rows.filter((r) => r.state !== 'removed').map((r) => r.step);
  return (
    <ol className="flex flex-col gap-2">
      {rows.map(({ step, state, was }) => {
        const fails = state === 'removed' ? null : failWords(step, all);
        return (
          <li key={`${state}_${step.id}`} data-proposal-step={state} className={state === 'removed' ? 'text-ink-faint' : undefined}>
            {(rows.length > 1 || state !== 'same') && (
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 font-medium wrap-anywhere" dir="auto">{step.name}</span>
                {state !== 'same' && <span className="shrink-0 text-xs text-ink-faint">{tx(STATE[state])}</span>}
              </span>
            )}
            {was !== undefined && <span className="block whitespace-pre-wrap text-xs text-ink-faint wrap-anywhere" dir="auto">{tx('Before: {value}', { value: was })}</span>}
            <span className="block whitespace-pre-wrap text-ink-soft wrap-anywhere" dir="auto">{step.run}</span>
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
  const name = draft ? draft.name : proposal.kind === 'change' ? proposal.name : '';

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

  const patch = proposal.kind === 'change' ? proposal.patch : null;
  const before = proposal.kind === 'change' ? proposal.before : null;
  const stepRows = draft
    ? (draft.steps ?? []).map((step): StepChange => ({ step, state: 'same' }))
    : patch?.steps ? stepChanges(before?.steps ?? [], patch.steps) : [];
  const stepsMoved = draft ? stepRows.length > 0 : stepRows.some((r) => r.state !== 'same')
    || (before?.steps ?? []).map((s) => s.id).join() !== (patch?.steps ?? before?.steps ?? []).map((s) => s.id).join();
  const mayWas = before && 'toolAccess' in before ? accessWords(before) : null;
  const mayNow = mayWas === null ? null : accessWords({ ...before, ...patch });
  const why = passed ? tx('That time has passed. Ask for a later one.')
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
        {patch?.name !== undefined && <Field name="name" label={tx('Name')}><Changed was={before?.name ?? ''} now={patch.name} /></Field>}
        {(draft || patch?.triggers) && (
          <Field name="when" label={tx('When')}>
            {draft ? starts(draft.triggers) : <Changed was={starts(before?.triggers)} now={starts(patch!.triggers)} />}
          </Field>
        )}
        {stepsMoved && <Field name="does" label={tx('What it does')}><Steps rows={stepRows} /></Field>}
        {(draft || mayWas !== mayNow) && (
          <Field name="may" label={tx('What it may do')}>
            {draft ? accessWords(draft) : <Changed was={mayWas!} now={mayNow!} />}
          </Field>
        )}
        {(draft || patch?.notify !== undefined) && (
          <Field name="tells" label={tx('Tells you')}>
            {draft ? notifyWords(draft.notify) : <Changed was={notifyWords(before?.notify)} now={notifyWords(patch!.notify)} />}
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
          <span className="min-w-0">{answered.did === 'on' ? tx('You turned this on.') : tx('You kept this change.')}</span>
          <button type="button" className="btn btn-ghost ml-auto shrink-0" onClick={() => useStore.getState().setView('workflows')}>{tx('Open Automations')}</button>
        </div>
      ) : replaced ? (
        <p className="mt-4 text-xs text-ink-faint" role="status">{tx('A newer draft is below.')}</p>
      ) : answer ? (
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void no()} data-proposal-no>{draft ? tx('Not now') : tx('Undo')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !!why || (!!draft && refusal === undefined)} onClick={() => void yes()} data-proposal-yes>{draft ? tx('Turn on') : tx('Keep')}</button>
        </div>
      ) : chat ? (
        <p className="mt-4 text-xs text-ink-faint">{tx('Open this chat on its own computer to answer.')}</p>
      ) : null}
    </section>
  );
}
