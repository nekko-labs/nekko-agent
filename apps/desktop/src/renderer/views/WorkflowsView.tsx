import React, { useEffect, useState } from 'react';
import type { SkillDef, Workflow, WorkflowTemplate, WorkflowsSnapshot } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { ProgramChatQuestions } from '../components/ProgramChatQuestions.js';
import { AutomationsPausedLine } from '../components/AutomationsPane.js';
import { WorkflowEditor, type WorkflowSeed } from '../components/WorkflowEditor.js';
import { TemplateGallery, TemplateSetup, templateSeed } from '../components/TemplateGallery.js';
import { setAutomationsPaused } from '../automationsPause.js';
import { CiRunnersView, watchRunnerPresence, type RunnerPresence } from './CiRunnersView.js';
import { useShown } from '../simpleMode.js';
import { readRunners, readTasks, readWorkflows } from '../components/flow/flowReads.js';
import { FlowPage } from '../components/flow/FlowPage.js';
import { ago } from '../components/flow/flowModel.js';
import { useFlowScope } from '../components/flow/flowScope.js';
import { tx, useTexts } from '../texts.js';

/** Open one of this computer's automations on the map, on one of its runs when it is named. */
function showOnMap(id: string, run: string | null = null) {
  // The map takes its own page's place first, and that starts it afresh.
  useFlowScope.getState().enter('automations');
  useFlowScope.setState({ open: `here/${id}`, tags: {}, step: null, run, saying: null, draft: null, camera: null });
}

/**
 * The Automations page (code name: workflows): the flow map
 * (spec/automation/flow-map.md), with the editor and the gallery over it. This
 * Mac's CI runners are set up on a page of their own, one step in from the map.
 */
export function WorkflowsView() {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const installedSkills = useStore((s) => s.installedSkillDefs);
  /** What a skill step can run: built-in, installs, other tools' and Claude Code plugins' (read when the editor or a template opens). */
  const [skillDefs, setSkillDefs] = useState<SkillDef[] | null>(null);
  const skills = skillDefs ?? installedSkills;
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [snapshot, setSnapshot] = useState<WorkflowsSnapshot>({ workflows: [], runs: [] });
  const [editing, setEditing] = useState<Workflow | null>(null);
  const [creating, setCreating] = useState<{ seed?: WorkflowSeed } | null>(null);
  const [picking, setPicking] = useState(false);
  const [setup, setSetup] = useState<WorkflowTemplate | null>(null);
  const paused = useStore((s) => s.settings?.automationsPaused === true);
  const ciRunnersFocus = useStore((s) => s.ciRunnersFocus);
  const systemFocus = useStore((s) => s.systemAutomationsFocus);
  const workflowFocus = useStore((s) => s.workflowFocus);
  const programQuestionsFocus = useStore((s) => s.programQuestionsFocus);
  const [runnersOpen, setRunnersOpen] = useState(ciRunnersFocus);
  const [runners, setRunners] = useState<RunnerPresence>('none');

  useEffect(() => {
    let initial = true;
    const show = (next: WorkflowsSnapshot) => { setSnapshot(next); setLoaded(true); setLoadFailed(false); };
    void readWorkflows().then((next) => { if (initial) show(next); }, () => { if (initial) setLoadFailed(true); });
    const off = window.nekko.onWorkflowsUpdated((next) => { initial = false; show(next); });
    return () => { initial = false; off(); };
  }, []);

  useEffect(() => { if (ciRunnersFocus) setRunnersOpen(true); }, [ciRunnersFocus]);

  // What the app runs for the person is a kind on the map; with none set up, the map says so.
  useEffect(() => {
    if (!systemFocus) return;
    setRunnersOpen(false);
    useStore.setState({ systemAutomationsFocus: false });
    useFlowScope.getState().enter('automations');
    void readTasks().catch(() => []).then((tasks) => {
      const map = useFlowScope.getState();
      if (tasks.some((t) => t.system)) map.show({ kind: 'builtin' });
      else map.say({ text: tx('Nothing built in is set up yet. Set one up in Next up, under What I did.') });
    });
  }, [systemFocus]);

  // A connected runner makes the page relevant; so does a daemon with no runner channel (not a Mac), whose page says where runners live.
  useEffect(() => watchRunnerPresence({ listRunners: readRunners, onRunnersChanged: window.nekko.onRunnersChanged }, setRunners), []);

  // Re-read each time a sheet opens: a plugin enabled meanwhile shows up.
  const sheetOpen = !!(creating || editing || setup);
  useEffect(() => {
    if (!sheetOpen) return;
    void window.nekko.listWorkflowSkillDefs?.().then(setSkillDefs).catch(() => {});
  }, [sheetOpen]);

  // Edit on Fleet's map opens the editor here, once the snapshot has the automation.
  const [toEdit, setToEdit] = useState<string | null>(null);
  useEffect(() => {
    if (!toEdit || !loaded) return;
    setToEdit(null);
    const wf = snapshot.workflows.find((w) => w.id === toEdit);
    if (wf) setEditing(wf);
  }, [toEdit, loaded, snapshot]);
  useEffect(() => {
    if (!workflowFocus) return;
    if (workflowFocus.edit) setToEdit(workflowFocus.workflowId);
    setRunnersOpen(false);
    showOnMap(workflowFocus.workflowId, workflowFocus.runId || null);
    useStore.setState({ workflowFocus: null });
  }, [workflowFocus]);

  useEffect(() => {
    if (!programQuestionsFocus) return;
    setRunnersOpen(false);
    useStore.setState({ programQuestionsFocus: false });
  }, [programQuestionsFocus]);

  const togglePaused = async (next: boolean) => {
    try {
      await setAutomationsPaused(next);
      pushToast('info', next ? tx('Automations paused. Running ones were stopped.') : tx('Automations resumed.'));
    } catch (e) {
      pushToast('error', next ? tx('Could not pause automations: {error}', { error: (e as Error).message }) : tx('Could not resume automations: {error}', { error: (e as Error).message }));
    }
  };

  const { workflows } = snapshot;
  // A computer that cannot host one (Windows, Linux) keeps the page in both modes, so it explains instead of vanishing.
  const ciShown = useShown('ci', { runners: runners === 'some' || runners === 'unsupported' });
  return (
    <div className="flow-automations">
      <div className="flow-automations-head">
        <h1 className="view-title">{runnersOpen ? tx('CI runners') : tx('Automations')}</h1>
        <div className="flow-automations-tools">
          {runnersOpen ? <button type="button" className="btn btn-quiet" data-runners-back onClick={() => setRunnersOpen(false)}>{tx('Back to the map')}</button> : <>
            {ciShown && <button type="button" className="btn btn-quiet" data-runners-open onClick={() => setRunnersOpen(true)}>{tx('CI runners')}</button>}
            {!paused && <button type="button" className="btn btn-quiet" data-pause-all title={tx('Stops schedules, events and polls from starting runs, and stops what is running now. Run buttons still work.')} onClick={() => void togglePaused(true)}>{tx('Pause all automations')}</button>}
          </>}
        </div>
      </div>
      {paused && <AutomationsPausedLine onResume={() => void togglePaused(false)} />}
      {!runnersOpen && <ProgramChatQuestions className="flow-automations-asks" />}
      {runnersOpen ? <div className="flow-runners"><CiRunnersView /></div>
        : <FlowPage page="automations" snapshot={loaded || loadFailed ? snapshot : null} onNew={() => setPicking(true)} onRunners={() => setRunnersOpen(true)}
          onEdit={(i) => { const wf = workflows.find((w) => w.id === i.id); if (wf) setEditing(wf); }} />}

      {picking && (
        <TemplateGallery
          onSetup={(t) => { setPicking(false); setSetup(t); }}
          onCustomize={(t) => { setPicking(false); setCreating({ seed: templateSeed(t) }); }}
          onClose={() => setPicking(false)}
        />
      )}

      {setup && (
        <TemplateSetup
          template={setup}
          skills={skills}
          onClose={() => setSetup(null)}
          onCustomize={(seed) => { setSetup(null); setCreating({ seed }); }}
          onTurnOn={async (input) => {
            const created = await window.nekko.createWorkflow(input);
            setSetup(null);
            if (!created) return;
            showOnMap(created.id);
            const fresh = await window.nekko.listWorkflows();
            setSnapshot(fresh);
            const next = fresh.workflows.find((w) => w.id === created.id)?.nextRunAt;
            pushToast('success', next ? tx('"{name}" is on. First run {when}.', { name: created.name, when: ago(next) }) : tx('"{name}" is on.', { name: created.name }));
          }}
        />
      )}

      {(creating || editing) && (
        <WorkflowEditor
          workflow={editing ?? undefined}
          seed={creating?.seed}
          workflows={workflows}
          skills={skills}
          onClose={() => { setCreating(null); setEditing(null); }}
          onSave={async (patch) => {
            if (editing) await window.nekko.updateWorkflow(editing.id, patch as Partial<Workflow>);
            else {
              const created = await window.nekko.createWorkflow(patch);
              if (created) showOnMap(created.id);
            }
            setSnapshot(await window.nekko.listWorkflows());
          }}
        />
      )}
    </div>
  );
}
