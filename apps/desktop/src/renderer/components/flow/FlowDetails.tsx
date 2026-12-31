import React from 'react';
import { findWorkflowAction, formatDuration, STEP_FAIL_TOKEN, STEP_PASS_TOKEN, type Workflow, type WorkflowStep, type WorkflowStepRun } from '@nekko-agent/shared';
import { accessWords, failWords, runWords } from '../../automationProposal.js';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { openChat } from './flowActions.js';
import { ago, ROLES, type FlowItem, type Stop } from './flowModel.js';
import { Draft, Problem, problemOf, StopGlyph } from './flowParts.js';
import type { FlowDraft } from './flowScope.js';

/**
 * The panel beside a map: what is picked on it, in full. Automations put their
 * steps here, and Fleet's Allocation a computer's part.
 */
export function MapDetails({ label, head, children }: { label: string; head?: React.ReactNode; children?: React.ReactNode }) {
  return <section className="flow-details" aria-label={label} data-flow-details>
    {head && <header className="flow-details-head">{head}</header>}
    {children && <div className="flow-details-body">{children}</div>}
  </section>;
}

/**
 * Everything the open automation says about itself, in full: every step, or
 * the one that is picked. It is the content itself. Kitt speaks about it from
 * the message box and never carries it.
 */
export function ItemDetails({ item, picked, draft, itemKey, onAsk, brief }: { item: FlowItem; picked?: Stop; draft: FlowDraft | null; itemKey: (id: string) => string; onAsk: (text: string) => void; /** In one column, only what is picked or wrong: the steps are listed around it. */ brief?: boolean }) {
  if (draft) return <Draft draft={draft} itemKey={itemKey} />;
  const problem = problemOf(item), stops = picked ? [picked] : brief ? [] : item.stops;
  return <>
    {problem !== null && (!picked || item.stops.indexOf(picked) === problem) && <div className="flow-problem"><Problem item={item} /></div>}
    {stops.map((s) => <StepFull key={s.key} item={item} stop={s} onAsk={picked && onAsk} />)}
  </>;
}
/** Whether there is anything to say in full: another computer keeps its steps to itself, and a CI runner has none. */
export const hasDetails = (item: FlowItem) => !!item.workflow || (!!item.task && !item.task.system) || item.key === 'draft';

function Fact({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return <div className="flow-fact"><dt>{label}</dt><dd dir="auto" className={mono ? 'font-mono' : undefined}>{children}</dd></div>;
}

/** What a step does, field by field, uncut. */
function Does({ step, wf }: { step: WorkflowStep; wf: Workflow }) {
  const providers = useStore((s) => s.providers);
  const said = (text: string) => runWords({ kind: 'approve' }, text, wf.steps);
  const action = step.kind === 'action' ? findWorkflowAction(step.run) : undefined;
  const agent = step.kind === 'prompt' || step.kind === 'skill';
  const model = step.modelId ?? wf.modelId, provider = providers.find((p) => p.id === (step.providerId ?? wf.providerId))?.label;
  const fails = failWords(step, wf.steps);
  return <dl className="flow-facts">
    {step.kind === 'prompt' && <Fact label={tx('Instructions')}>{said(step.run)}</Fact>}
    {step.kind === 'skill' && <Fact label={tx('Skill')}>{[step.run, step.args && said(step.args)].filter(Boolean).join(' ')}</Fact>}
    {/* A command stays exactly as it runs. */}
    {step.kind === 'shell' && <Fact label={tx('Command')} mono>{step.run}</Fact>}
    {step.kind === 'shell' && step.cwd && <Fact label={tx('Folder')} mono>{step.cwd}</Fact>}
    {step.kind === 'action' && <Fact label={tx('Action')}>{action?.label ?? step.run}</Fact>}
    {step.kind === 'action' && Object.entries(step.params ?? {}).filter(([, v]) => v).map(([k, v]) => <Fact key={k} label={action?.params.find((p) => p.key === k)?.label ?? k}>{said(v)}</Fact>)}
    {step.kind === 'workflow' && <Fact label={tx('Automation')}>{step.name || step.run}</Fact>}
    {step.kind === 'approve' && <Fact label={tx('Shows you')}>{said(step.run)}</Fact>}
    {step.files?.length ? <Fact label={tx('Files')}>{step.files.map(said).join('\n')}</Fact> : null}
    {step.with && <Fact label={tx('Also told')}>{said(step.with)}</Fact>}
    {agent && model && <Fact label={tx('Model')}>{provider ? `${model} · ${provider}` : model}</Fact>}
    {agent && <Fact label={tx('May do')}>{step.tools === 'none' ? tx('Nothing but answer. It has no tools.') : accessWords({ toolAccess: wf.toolAccess, steps: wf.toolAccess === 'allowlist' ? [step] : wf.steps })}</Fact>}
    {step.when?.length ? <Fact label={tx('Runs only when')}>{step.when.map((c) => `${said(c.value)}: ${c.in.join(', ')}`).join('\n')}</Fact> : null}
    {step.retries ? <Fact label={tx('Retries')}>{step.retries}</Fact> : null}
    {step.timeoutSec ? <Fact label={tx('Gives up after')}>{formatDuration(step.timeoutSec * 1000)}</Fact> : null}
    {fails && <Fact label={step.kind === 'approve' ? tx('If you say no') : tx('If it fails')}>{fails}</Fact>}
  </dl>;
}

const RAN: Record<string, () => string> = { success: () => tx('Done'), failure: () => tx('Stopped here'), running: () => tx('Running'), skipped: () => tx('Skipped') };
const clean = (s: string) => s.replaceAll(STEP_PASS_TOKEN, '').replaceAll(STEP_FAIL_TOKEN, '').trim();

/** What the step came to the last time, with all it made. */
function LastRun({ ran }: { ran?: WorkflowStepRun }) {
  if (!ran) return <p className="flow-quiet">{tx('Not run yet')}</p>;
  const made = clean(ran.output ?? '');
  return <>
    <p className="flow-ran" data-ran={ran.status}>{[(RAN[ran.status] ?? (() => tx('Waiting')))(), ago(ran.startedAt), ran.endedAt ? formatDuration(ran.endedAt - ran.startedAt) : '', ran.attempt > 1 ? tx('attempt {n}', { n: ran.attempt }) : ''].filter(Boolean).join(' · ')}</p>
    {ran.error && <div className="flow-step-text" data-flow-error dir="auto">{clean(ran.error)}</div>}
    {made && <div className="flow-step-text" data-flow-output dir="auto">{made}</div>}
    {ran.sessionId && <button type="button" className="btn btn-quiet mt-2" onClick={() => openChat(ran.sessionId!)}>{tx('Open chat')}</button>}
  </>;
}

function StepFull({ item, stop, onAsk }: { item: FlowItem; stop: Stop; onAsk?: (text: string) => void }) {
  const wf = item.workflow, step = wf?.steps.find((s) => s.id === stop.stepId);
  const ran = item.run?.steps.filter((r) => r.stepId === stop.stepId).at(-1);
  return <article className="flow-full" data-flow-full={stop.key} data-role={stop.role}>
    <header><span className="flow-stop-mark"><StopGlyph stop={stop} size={18} /></span><span><h3 dir="auto">{stop.name}</h3><em>{tx(ROLES[stop.role])}</em></span></header>
    <div className="flow-does">
      {step && wf ? <Does step={step} wf={wf} /> : stop.role === 'start' ? <dl className="flow-facts"><Fact label={tx('When')}>{item.next ?? tx('Only when you start it')}</Fact></dl>
        : item.task && !item.task.system && <dl className="flow-facts"><Fact label={tx('Instructions')}>{item.task.prompt}</Fact></dl>}
      {step && step.kind !== 'approve' && onAsk && <button type="button" className="btn btn-quiet mt-2" onClick={() => onAsk(tx('Ask me before this step runs, and wait for my yes.'))}>{tx('Ask me first')}</button>}
    </div>
    {step && <div className="flow-last"><h4>{tx('Last run')}</h4><LastRun ran={ran} /></div>}
  </article>;
}

/** When the open automation runs next and its buttons, above its details. Its state stands with its name on the map. */
export function ItemHead({ item, actions }: { item: FlowItem; actions: React.ReactNode }) {
  return <><span className="flow-meta">{item.next && <span className="flow-next">{item.next}</span>}</span><div className="flow-actions">{actions}</div></>;
}
