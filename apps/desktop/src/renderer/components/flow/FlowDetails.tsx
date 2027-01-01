import React from 'react';
import { cliCommand, findWorkflowAction, formatDuration, GIT_EVENTS, STEP_FAIL_TOKEN, STEP_PASS_TOKEN, taskCadence, type Workflow, type WorkflowStep, type WorkflowStepRun, type WorkflowTrigger } from '@nekko-agent/shared';
import { accessWords, failWords, runWords, startWords } from '../../automationProposal.js';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { openChat } from './flowActions.js';
import { systemPurpose } from '../../whatIDid.js';
import { ago, appName, ROLES, startApp, type FlowItem, type Stop } from './flowModel.js';
import { Draft, Fact, Problem, problemOf, StopGlyph } from './flowParts.js';
import { RunnerDoes, RunnerRecent } from './FlowRunner.js';
import { PickedRun, Runs } from './FlowRuns.js';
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
export function ItemDetails({ item, picked, earlier, draft, itemKey, onAsk, brief }: { item: FlowItem; picked?: Stop; /** The run on the line is one the person picked, not the latest. */ earlier?: boolean; draft: FlowDraft | null; itemKey: (id: string) => string; onAsk: (text: string) => void; /** In one column, only what is picked or wrong: the steps are listed around it. */ brief?: boolean }) {
  if (draft) return <Draft draft={draft} itemKey={itemKey} />;
  const wf = item.workflow, problem = earlier ? null : problemOf(item), stops = picked ? [picked] : brief ? [] : item.stops;
  return <>
    {problem !== null && (!picked || item.stops.indexOf(picked) === problem) && <div className="flow-problem"><Problem item={item} /></div>}
    {item.ci?.error && <p className="flow-problem flow-ran" data-ran="failure" role="alert">{item.ci.error}</p>}
    {earlier && wf && item.run && <PickedRun wf={wf} run={item.run} />}
    {wf?.description && !picked && !brief && <p className="flow-quiet" dir="auto">{wf.description}</p>}
    {stops.map((s) => <StepFull key={s.key} item={item} stop={s} earlier={earlier} onAsk={picked && onAsk} />)}
    {wf && !picked && <Runs wf={wf} runs={item.runs ?? []} picked={earlier ? item.run?.id : undefined} />}
  </>;
}
/** Whether there is anything to say in full: another computer keeps its steps to itself. */
export const hasDetails = (item: FlowItem) => !!item.workflow || !!item.task || !!item.ci || item.key === 'draft';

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

/** What a start waits for, and where: the repository, branches or channel it listens to. */
function Starts({ t, wf, next }: { t: WorkflowTrigger; wf: Workflow; next?: string }) {
  const app = startApp(t), code = t.kind === 'git' || ['github', 'ghe', 'gitlab', 'gitea', 'forgejo', 'bitbucket', 'azure'].includes(t.connector ?? '');
  const chat = t.kind === 'slack' || t.connector === 'slack' || t.connector === 'discord';
  return <dl className="flow-facts">
    <Fact label={tx('When')}>{t.kind === 'manual' ? tx('Only when you start it') : startWords(t)}</Fact>
    {t.kind === 'schedule' && next && <Fact label={tx('Next run')}>{next}</Fact>}
    {app && <Fact label={tx('App')}>{appName(app)}</Fact>}
    {code && <Fact label={tx('Listens to')}>{t.repo || tx('Every repository it can see')}</Fact>}
    {t.kind === 'git' && <Fact label={tx('Events')}>{t.events?.length ? t.events.map((e) => GIT_EVENTS.find((g) => g.id === e)?.label ?? e).join(', ') : tx('Every event')}</Fact>}
    {t.kind === 'git' && <Fact label={tx('Branches')}>{t.branches?.length ? t.branches.join(', ') : tx('Every branch')}</Fact>}
    {chat && <Fact label={tx('Listens to')}>{t.channel ? `#${t.channel.replace(/^#/, '')}` : tx('Every channel it can see')}</Fact>}
    {(t.keyword || t.filter) && <Fact label={tx('Only when it says')}>{[t.keyword, t.filter].filter(Boolean).join('\n')}</Fact>}
    {t.actor && <Fact label={tx('Only from')}>{t.actor}</Fact>}
    {t.kind === 'connector' && <Fact label={tx('Looks every')}>{formatDuration(t.pollIntervalMs ?? 60_000)}</Fact>}
    {t.kind === 'cli' && <Fact label={tx('Command')} mono>{`nekko-agent scheduled-task run ${cliCommand(wf, t)}`}</Fact>}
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

function StepFull({ item, stop, earlier, onAsk }: { item: FlowItem; stop: Stop; earlier?: boolean; onAsk?: (text: string) => void }) {
  const wf = item.workflow, step = wf?.steps.find((s) => s.id === stop.stepId), start = wf?.triggers.find((t) => `t:${t.id}` === stop.key);
  const attempts = item.run?.steps.filter((r) => r.stepId === stop.stepId) ?? [];
  return <article className="flow-full" data-flow-full={stop.key} data-role={stop.role}>
    <header><span className="flow-stop-mark"><StopGlyph stop={stop} size={18} /></span><span><h3 dir="auto">{stop.name}</h3><em>{tx(ROLES[stop.role])}</em></span></header>
    <div className="flow-does">
      {item.ci ? <RunnerDoes item={item} stop={stop} /> : step && wf ? <Does step={step} wf={wf} /> : start && wf ? <Starts t={start} wf={wf} next={item.next} /> : stop.role === 'start' ? <dl className="flow-facts">{item.task ? <><Fact label={tx('When')}>{taskCadence(item.task)}</Fact>{item.next && <Fact label={tx('Next run')}>{item.next}</Fact>}</> : <Fact label={tx('When')}>{item.next ?? tx('Only when you start it')}</Fact>}</dl>
        : item.task && <dl className="flow-facts">{item.task.system ? <Fact label={tx('What it does')}>{systemPurpose(item.task)}</Fact> : <Fact label={tx('Instructions')}>{item.task.prompt}</Fact>}</dl>}
      {step && step.kind !== 'approve' && onAsk && <button type="button" className="btn btn-quiet mt-2" onClick={() => onAsk(tx('Ask me before this step runs, and wait for my yes.'))}>{tx('Ask me first')}</button>}
    </div>
    {(step || (earlier && attempts.length > 0)) && <div className="flow-last">
      <h4>{earlier ? tx('This run') : tx('Last run')}</h4>
      {earlier && attempts.length > 1
        // The stored order is stable, and attempt numbers can repeat when a step is revisited.
        ? attempts.map((ran, index) => <div className="flow-attempt" key={index}><LastRun ran={ran} /></div>)
        : <LastRun ran={attempts.at(-1)} />}
    </div>}
    {item.ci && stop.key === 's:run' && <div className="flow-last"><h4>{tx('Recent jobs')}</h4><RunnerRecent view={item.ci} /></div>}
  </article>;
}

/** When the open automation runs next and its buttons, above its details. Its state stands with its name on the map. */
export function ItemHead({ item, actions }: { item: FlowItem; actions: React.ReactNode }) {
  return <><span className="flow-meta">{item.next && <span className="flow-next">{item.next}</span>}</span><div className="flow-actions">{actions}</div></>;
}
