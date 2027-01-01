import { runOutcome, type AutomationTask, type Workflow } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { track } from '../../usage.js';
import { periodOf, whatIDidTask } from '../../whatIDid.js';
import type { FlowItem } from './flowModel.js';
import { useFlowScope } from './flowScope.js';

const failed = (e: unknown) => useStore.getState().pushToast('error', (e as Error).message);

export async function runWorkflowNow(wf: Workflow): Promise<void> {
  const { pushToast } = useStore.getState();
  try {
    const run = await window.nekko.runWorkflow(wf.id);
    if (run) {
      if (run.status === 'success') pushToast('success', tx('"{name}" passed.', { name: wf.name }));
      else if (run.status === 'failure' && !run.reason) {
        const at = runOutcome(run, wf.steps).failed?.name;
        pushToast('error', at ? tx('"{name}" stopped at "{step}".', { name: wf.name, step: at }) : tx('"{name}" stopped before it was done.', { name: wf.name }));
      }
      return;
    }
    // Nothing ran. What is left to connect shows on the map by itself.
    const needs = await window.nekko.checkWorkflowSetup(wf.id).catch(() => []);
    if (!needs?.length) pushToast('error', tx("\"{name}\" didn't start. It may already be running, or have no steps.", { name: wf.name }));
  } catch (e) { failed(e); }
}

export const runItem = (i: FlowItem) => i.workflow ? runWorkflowNow(i.workflow) : i.task ? window.nekko.runTaskNow(i.task.id).then(() => {}, failed) : Promise.resolve();
export const stopItem = (i: FlowItem) => i.run ? window.nekko.cancelWorkflowRun(i.run.id).catch(failed) : Promise.resolve();
export async function setItemOn(i: FlowItem, on: boolean): Promise<void> {
  try {
    if (i.workflow) await window.nekko.updateWorkflow(i.workflow.id, { enabled: on });
    else if (i.task) await window.nekko.updateTask(i.task.id, { status: on ? 'active' : 'paused' });
  } catch (e) { failed(e); }
}
export async function duplicateItem(wf: Workflow, keyOf: (id: string) => string): Promise<void> {
  try {
    const copy = await window.nekko.duplicateWorkflow(wf.id);
    if (!copy) return;
    useStore.getState().pushToast('info', tx('Copied as "{name}", disabled until you turn it on.', { name: copy.name }));
    useFlowScope.getState().openItem(keyOf(copy.id));
  } catch (e) { failed(e); }
}
export async function deleteItem(wf: Workflow): Promise<void> {
  if (!confirm(tx('Delete "{name}"? Its run history goes too.', { name: wf.name }))) return;
  try { await window.nekko.deleteWorkflow(wf.id); } catch (e) { failed(e); }
}
/** Take away something the app set up for the person; its summaries stay in their chats. */
export async function removeBuiltIn(t: AutomationTask): Promise<void> {
  try {
    await window.nekko.deleteTask(t.id);
    track('system_automations', 'removed', t.system);
    const period = periodOf(t);
    useStore.getState().pushToast('info', tx('{name} removed. Its summaries stay in your chats.', { name: t.title }), period ? { action: { label: tx('Undo'), run: () => void window.nekko.createTask(whatIDidTask(period)) } } : undefined);
  } catch (e) { failed(e); }
}
export function openChat(sessionId: string): void {
  const s = useStore.getState();
  s.openChatPane(sessionId);
  s.setView('command');
}
