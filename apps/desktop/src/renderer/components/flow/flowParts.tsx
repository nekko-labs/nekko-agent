import React from 'react';
import type { AutomationAnswer } from '@nekko-agent/shared';
import { ConnectorIcon } from '../../connectorIcons.js';
import { GfPlayCircleIcon, GfTerminalIcon } from '../../gentleface-icons.js';
import { BoltIcon, ClockIcon, CodeIcon, ComputerIcon, HandIcon, PlugIcon, RepeatIcon, RobotIcon, SparkleIcon } from '../../icons.js';
import { tx } from '../../texts.js';
import { AutomationProposalCard, AutomationProposals, type AutomationProposalsValue } from '../AutomationProposalCard.js';
import { PausedItself, RunProblem, SetupNeeded } from '../AutomationRunNotes.js';
import { RunApproval } from '../RunApproval.js';
import { deleteItem, duplicateItem, openChat, removeBuiltIn, runWorkflowNow, runItem, setItemOn, stopItem } from './flowActions.js';
import { ago, ROLES, STATES, type FlowItem, type FlowKind, type FlowState, type Stop } from './flowModel.js';
import { LANE } from './flowLayout.js';
import { answeredDraft, undoKept, useFlowScope, type FlowDraft, type Saying } from './flowScope.js';
import { KittHead } from './KittHead.js';
import { noteAnswer, stopAsking } from './kittChat.js';

const KIND_ICON: Record<FlowKind, React.ComponentType<{ className?: string }>> = {
  scheduled: ClockIcon, event: BoltIcon, hand: GfPlayCircleIcon, ci: CodeIcon, builtin: ComputerIcon, agent: RobotIcon,
};
export function KindIcon({ kind }: { kind: FlowKind }) { const I = KIND_ICON[kind]; return <I className="flow-glyph" />; }

/** A stop's own picture: the app's logo where it is one, else what kind of step it is. */
export function StopGlyph({ stop, size = 16 }: { stop: Stop; size?: number }) {
  if (stop.app) return <span className="flow-logo" aria-hidden="true"><ConnectorIcon kind={stop.app} size={size} /></span>;
  const I = stop.role === 'start' ? (stop.key === 't:hand' ? GfPlayCircleIcon : ClockIcon) : stop.role === 'agent' ? SparkleIcon : stop.role === 'ask' ? HandIcon : stop.role === 'command' ? GfTerminalIcon : stop.role === 'automation' ? RepeatIcon : stop.role === 'machine' ? ComputerIcon : stop.role === 'removed' ? ClockIcon : PlugIcon;
  return <I className="flow-glyph" />;
}

export function StateWord({ state, children }: { state: FlowState; children?: React.ReactNode }) {
  return <span className="flow-state" data-state={state}>{children ?? tx(STATES[state])}</span>;
}

/** The steps of an automation at a glance: one mark for each, joined. */
export function Strip({ stops }: { stops: readonly Stop[] }) {
  const shown = stops.slice(0, 7);
  return <span className="flow-strip" aria-hidden="true">{shown.map((s) => <StopGlyph key={s.key} stop={s} size={14} />)}{stops.length > shown.length && <span>+{stops.length - shown.length}</span>}</span>;
}

/** The steps by name, from left to right, after the automation's own name. */
export function Lane({ stops }: { stops: readonly Stop[] }) {
  const over = stops.length - LANE.max, shown = over > 0 ? stops.slice(0, LANE.max - 1) : stops;
  return <span className="flow-lane">
    {shown.map((s) => <span key={s.key} className="flow-cell" data-role={s.role} data-did={s.did}><span className="flow-cell-mark"><StopGlyph stop={s} size={16} /></span><span dir="auto" title={s.name}>{s.name}</span></span>)}
    {over > 0 && <span className="flow-cell"><span className="flow-cell-mark" aria-hidden="true">+</span><span>{tx('{n} more', { n: over + 1 })}</span></span>}
  </span>;
}

export function StopWords({ stop }: { stop: Stop }) {
  const did = stop.did && stop.did !== 'done' ? stop.did : undefined;
  return (
    <span className="flow-stop-words">
      <b dir="auto">{stop.name}</b>
      <small><em>{tx(ROLES[stop.role])}</em>
        {did ? <span className="flow-did">{did === 'running' ? tx('Running') : did === 'failed' ? tx('Stopped here') : tx('Waits for your yes')}</span>
          : stop.change ? <span className="flow-change">{stop.change === 'new' ? tx('New') : stop.change === 'changed' ? tx('Changed') : tx('Taken out')}</span> : null}
        {stop.note && <span>{stop.note}</span>}
      </small>
      {stop.was && <del dir="auto">{stop.was}</del>}
    </span>
  );
}

/** One thing a step says about itself, named. */
export function Fact({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return <div className="flow-fact"><dt>{label}</dt><dd dir="auto" className={mono ? 'font-mono' : undefined}>{children}</dd></div>;
}

/** Run, turn on and edit, under the open automation's last stop. */
export function ItemActions({ item, onEdit, onRunners, itemKey }: { item: FlowItem; onEdit: (item: FlowItem) => void; onRunners: () => void; itemKey: (id: string) => string }) {
  if (item.key === 'draft') return null;
  if (item.remote) return <p className="flow-remote">{tx('What each step does is kept on that computer.')}</p>;
  if (item.runner) return <button type="button" className="btn btn-quiet" onClick={onRunners}>{tx('CI runner settings')}</button>;
  const live = item.state === 'running';
  return <>
    {live && item.run ? <button type="button" className="btn btn-quiet" onClick={() => void stopItem(item)}>{tx('Stop')}</button>
      : <button type="button" className="btn btn-quiet" disabled={live || item.run?.status === 'waiting'} onClick={() => void runItem(item)}>{tx('Run now')}</button>}
    <button type="button" className="btn btn-quiet" onClick={() => void setItemOn(item, item.workflow ? !item.workflow.enabled : item.task?.status !== 'active')}>
      {(item.workflow ? item.workflow.enabled : item.task?.status === 'active') ? tx('Pause') : tx('Turn on')}
    </button>
    {item.workflow && <button type="button" className="btn btn-quiet" onClick={() => onEdit(item)}>{tx('Edit')}</button>}
    {item.sessionId && <button type="button" className="btn btn-quiet" onClick={() => openChat(item.sessionId!)}>{tx('Open chat')}</button>}
    {item.workflow && <>
      <button type="button" className="btn btn-quiet" onClick={() => void duplicateItem(item.workflow!, itemKey)}>{tx('Duplicate')}</button>
      <button type="button" className="btn btn-quiet" data-flow-delete onClick={() => void deleteItem(item.workflow!)}>{tx('Delete')}</button>
    </>}
    {item.task?.system && <button type="button" className="btn btn-quiet" onClick={() => void removeBuiltIn(item.task!)}>{tx('Remove')}</button>}
  </>;
}

/** What the open automation needs the person for, and after which stop it is said; null when nothing is wrong. */
export function problemOf(item: FlowItem | undefined): number | null {
  const wf = item?.workflow;
  if (!item || !wf || item.state !== 'needs') return null;
  const at = item.stops.findIndex((s) => s.did === 'asks' || s.did === 'failed');
  if (at >= 0) return at;
  const step = wf.needs?.[0]?.stepIds[0];
  return Math.max(0, item.stops.findIndex((s) => s.stepId === step));
}
export function Problem({ item }: { item: FlowItem }) {
  const wf = item.workflow!, run = item.run;
  if (run?.status === 'waiting') return <RunApproval run={run} steps={wf.steps} />;
  return <>
    <PausedItself wf={wf} since={ago(wf.autoPaused?.since ?? Date.now())} />
    {wf.needs?.length ? <SetupNeeded wf={wf} /> : run?.status === 'failure' && <RunProblem wf={wf} run={run} onRetry={() => void runWorkflowNow(wf)} />}
  </>;
}

/** A draft to keep or turn down, in full. */
export function Draft({ draft, itemKey }: { draft: FlowDraft; itemKey: (workflowId: string) => string }) {
  const answers = React.useMemo<AutomationProposalsValue>(() => ({
    messages: [],
    answer: async (callId: string, answer: AutomationAnswer) => {
      // It is saved by now. A chat that cannot be noted must not leave it looking unsaved.
      await noteAnswer(draft.sessionId, callId, answer).catch(() => {});
      await answeredDraft(draft, answer, itemKey);
    },
  }), [draft, itemKey]);
  return <AutomationProposals.Provider value={answers}><AutomationProposalCard key={draft.callId} result={{ toolCallId: draft.callId, output: '', automation: draft.proposal }} onlyChanges /></AutomationProposals.Provider>;
}

/** What Kitt says, beside the message box: a few words about what is on screen, naming it. The content itself is never in here. */
export function Bubble({ saying, about, onAbout }: { saying: Saying; about?: { name: string; stop?: Stop }; onAbout?: () => void }) {
  const say = useFlowScope((s) => s.say);
  return (
    <div className="flow-say" data-flow-say>
      <KittHead size={34} pose={saying.busy ? 'think' : saying.undo ? 'happy' : 'idle'} />
      <div className="flow-bubble">
        {about && <button type="button" className="flow-about" data-flow-about onClick={onAbout}>{about.stop && <StopGlyph stop={about.stop} size={13} />}<span dir="auto">{tx('About {name}', { name: about.name })}</span></button>}
        {/* Read out once it is all there, not word by word as it arrives. */}
        {(saying.text || saying.busy) && <p dir="auto" className="flow-words" role="status" aria-busy={saying.busy || undefined}>{saying.text || tx('Thinking…')}</p>}
        {saying.busy && saying.chat && <div className="flow-acts">
          <button type="button" className="btn btn-outline" data-flow-stop-asking onClick={() => void stopAsking(saying.chat!)}>{tx('Stop')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => openChat(saying.chat!)}>{tx('Open chat')}</button>
        </div>}
        {!saying.busy && (saying.undo || saying.chat) && <div className="flow-acts">
          {saying.undo && <button type="button" className="btn btn-outline" onClick={() => void undoKept().catch((e) => say({ text: (e as Error).message }))}>{tx('Undo')}</button>}
          {saying.chat && <button type="button" className={`btn ${saying.asks ? 'btn-primary' : 'btn-ghost'}`} onClick={() => openChat(saying.chat!)}>{tx('Open chat')}</button>}
        </div>}
      </div>
    </div>
  );
}
