import React from 'react';
import { auditText, formatMinutes, PRIORITY_DESCRIPTIONS, reasonText, stepText, todayText, waitingText, type JobRef, type RunnerView } from '@nekko-agent/shared';
import { tx } from '../../texts.js';
import type { FlowItem, Stop } from './flowModel.js';
import { Fact } from './flowParts.js';

/*
 * A CI runner of this computer, opened on the map: which repositories it
 * listens to, which of their jobs it takes, and what happens to each one. Its
 * settings and logs stay on the CI runners page.
 */

const jobName = (j: JobRef) => [j.repo, j.workflow, j.job].filter(Boolean).join(' · ');
const sizeOf = (v: RunnerView) => [v.host.cpusPerVm ? tx('{n} cores', { n: v.host.cpusPerVm }) : '', tx('{n} GB of memory', { n: Math.round(v.config.settings.memoryPerVmMb / 1024) })].filter(Boolean).join(', ');

/** What a workflow file writes for its job to come here. */
function asksFor(v: RunnerView): string {
  const { label, settings } = v.config;
  if (v.provider === 'gitlab') return [settings.macosSlots ? `tags: [${label}, macos, arm64]` : '', settings.linuxSlots ? `tags: [${label}-linux, linux, arm64]` : ''].filter(Boolean).join('\n');
  if (v.provider !== 'github') return '';
  return [settings.macosSlots ? `runs-on: [self-hosted, macOS, ARM64, ${label}]` : '', settings.linuxSlots ? `runs-on: ${label}-linux` : ''].filter(Boolean).join('\n');
}

/** What one stop of the runner does, field by field. */
export function RunnerDoes({ item, stop }: { item: FlowItem; stop: Stop }) {
  const v = item.ci!, s = v.config.settings, now = Date.now() / 1000;
  const syntax = stop.key === 't:job' ? asksFor(v) : '';
  if (stop.key === 't:job') return <dl className="flow-facts">
    <Fact label={tx('Listens to')}>{item.repos!.join('\n')}</Fact>
    {syntax && <Fact label={tx('Takes jobs that ask for')} mono>{syntax}</Fact>}
    {v.reasons.length > 0 && <Fact label={tx('Takes none right now')}>{v.reasons.map((r) => reasonText(r).sentence).join('\n')}</Fact>}
    {v.queue?.length ? <Fact label={tx('Waiting now')}>{v.queue.map((j) => `${jobName(j)} · ${waitingText(j.createdAt, now)}`).join('\n')}</Fact> : null}
  </dl>;
  if (stop.key === 's:vm') return <dl className="flow-facts">
    <Fact label={tx('What it does')}>{tx('Each job gets its own virtual machine on this Mac, kept apart from your files.')}</Fact>
    <Fact label={tx('When')}>{PRIORITY_DESCRIPTIONS[s.priority]}</Fact>
    <Fact label={tx('Size')}>{sizeOf(v)}</Fact>
    <Fact label={tx('At the same time')}>{[s.macosSlots ? tx('Up to {n} macOS', { n: s.macosSlots }) : '', s.linuxSlots ? tx('Up to {n} Linux', { n: s.linuxSlots }) : ''].filter(Boolean).join(', ')}</Fact>
  </dl>;
  if (stop.key === 's:clean') return <dl className="flow-facts"><Fact label={tx('What it does')}>{tx('The machine is deleted when its job ends, so the next job starts clean.')}</Fact></dl>;
  const live = v.slots.filter((x) => x.state === 'running' || x.state === 'draining');
  return <dl className="flow-facts">
    <Fact label={tx('What it does')}>{tx('Runs the steps in the repository’s own workflow file. Nekko Agent does not choose them.')}</Fact>
    {live.length > 0 && <Fact label={tx('Running now')}>{live.map((x) => [x.job ? jobName(x.job) : x.jobName || tx('A job'), stepText(x.job?.steps)?.text].filter(Boolean).join(' · ')).join('\n')}</Fact>}
    <Fact label={tx('Gives up after')}>{formatMinutes(s.maxJobMinutes * 60)}</Fact>
  </dl>;
}

/** The jobs it ran lately, beside the stop that runs them. */
export function RunnerRecent({ view }: { view: RunnerView }) {
  return <>
    <p className="flow-ran">{tx('Today: {what}', { what: todayText(view.today) })}</p>
    {view.recent.length > 0 && <div className="flow-step-text" data-flow-recent>{view.recent.slice(0, 5).map((l) => [l.repo, auditText(l, view.config.settings.rerunLostJobs)].filter(Boolean).join(' · ')).join('\n')}</div>}
  </>;
}
