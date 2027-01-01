import { GfServerIcon, WorkflowIcon } from '../gentleface-icons.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  SkillDef,
  Workflow,
  WorkflowFilter,
  WorkflowGrouping,
  WorkflowRun,
  WorkflowRunStatus,
  WorkflowTemplate,
  WorkflowTriggerKind,
  WorkflowsSnapshot,
} from '@nekko-agent/shared';
import {
  UNCATEGORIZED,
  WORKFLOW_TRIGGER_KINDS,
  cliCommand,
  filterWorkflows,
  formatDuration,
  groupWorkflows,
  listenerKeys,
  listenerLabel,
  runDurationMs,
  runOutcome,
  runPolicyNote,
  stepSummary,
  triggerLabel,
} from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { Badge, EmptyHint, StatusDot, Toggle } from '../components/primitives/index.js';
import { WorkflowCanvas } from '../components/WorkflowCanvas.js';
import { PausedItself, RunProblem, SetupNeeded, runTone } from '../components/AutomationRunNotes.js';
import { ProgramChatQuestions } from '../components/ProgramChatQuestions.js';
import { RunApproval } from '../components/RunApproval.js';
import { startWords } from '../automationProposal.js';
import { AutomationsPausedLine } from '../components/AutomationsPane.js';
import { WorkflowEditor, type WorkflowSeed } from '../components/WorkflowEditor.js';
import { TemplateGallery, TemplateSetup, templateSeed } from '../components/TemplateGallery.js';
import { FirstWorkflowWizard } from '../components/FirstWorkflowWizard.js';
import { setAutomationsPaused } from '../automationsPause.js';
import { ComputerIcon, PlusIcon } from '../icons.js';
import { SystemAutomations } from '../components/SystemAutomations.js';
import { dismissIntro, introSeen } from '../components/PageIntro.js';
import { STATUS } from '../tokens.js';
import { hasAppChrome } from '../chrome.js';
import { CiRunnersView, watchRunnerPresence, type RunnerPresence } from './CiRunnersView.js';
import { useShown } from '../simpleMode.js';
import { readWorkflows, readRunners } from '../components/flow/flowReads.js';
import { FlowPage } from '../components/flow/FlowPage.js';
import { useFlowScope } from '../components/flow/flowScope.js';
import { QuietTabs } from '../components/primitives/Quiet.js';
import { forwardWheelToContent } from '../railWheel.js';
import { tx, useTexts, msg } from '../texts.js';

/**
 * The Automations tab's Scheduled tasks section (code name: workflows): automation modelled on GitHub Actions, where a step can be
 * an agent prompt, a skill, another workflow, or a shell command.
 *
 * Built for an install that accumulates hundreds of these. The left rail filters
 * (search, state, trigger kind, category) and the list is grouped either by
 * category ("what do I have?") or by event listener ("what happens when a PR
 * opens?"), because those are the two ways a long list actually gets navigated.
 * A row expands into the step canvas and that workflow's run history, so the
 * shape of a workflow and how it last behaved are one click from the list.
 */

const STATUS_TONE: Record<WorkflowRunStatus, { color: string; label: string }> = {
  queued: { color: STATUS.neutral, label: msg('queued') },
  running: { color: STATUS.running, label: msg('running') },
  waiting: { color: 'var(--attention)', label: msg('waiting for your yes') },
  success: { color: STATUS.success, label: msg('passed') },
  failure: { color: STATUS.danger, label: msg('stopped') },
  cancelled: { color: STATUS.neutral, label: msg('cancelled') },
};

/** A run's dot and word: a stop with a known reason is not said in red. */
const toneOf = (run: WorkflowRun) => runTone(run) ?? STATUS_TONE[run.status];

/** What started a run. A schedule's own label is its cron, which few people read. */
const startedBy = (r: WorkflowRun) => (r.triggerKind === 'schedule' ? tx('On a schedule') : r.triggerLabel || r.triggerKind);

/** Rows drawn per group before the "show all" toggle, so hundreds stay fast. */
const ROWS_PER_GROUP = 12;

/**
 * Trigger kinds grouped by who or what sets a run off, so the filter reads in
 * plain terms instead of a flat list of kinds.
 */
const TRIGGER_FAMILIES: Array<{ label: string; kinds: WorkflowTriggerKind[] }> = [
  { label: msg('You start it'), kinds: ['manual', 'cli'] },
  { label: msg('On a schedule'), kinds: ['schedule'] },
  { label: msg('On an event'), kinds: ['git', 'slack', 'connector', 'webhook'] },
];

/**
 * Runs fired by an external event - a git trigger, a connector poll, or an
 * inbound webhook - rather than by hand, a schedule, or the CLI. These are the
 * CI-style runs, and they get a "runner" badge so they stand apart in the
 * history. The triggerLabel itself ("GitHub · push · owner/repo") already says
 * what fired it; the badge just marks the flavor.
 */
const isRunnerRun = (r: WorkflowRun): boolean =>
  r.triggerKind === 'git' || r.triggerKind === 'connector' || r.triggerKind === 'webhook';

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
  const [filter, setFilter] = useState<WorkflowFilter>({});
  const [grouping, setGrouping] = useState<WorkflowGrouping>('category');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState<Workflow | null>(null);
  const [creating, setCreating] = useState<{ seed?: WorkflowSeed } | null>(null);
  const [picking, setPicking] = useState(false);
  const [setup, setSetup] = useState<WorkflowTemplate | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Said once after the update that brought the ones made in chats in here. */
  const [oneListSeen, setOneListSeen] = useState(() => introSeen('one-list'));
  const paused = useStore((s) => s.settings?.automationsPaused === true);
  const ciRunnersFocus = useStore((s) => s.ciRunnersFocus);
  // The sub-navigation's page: the task list, or this Mac's CI runners.
  const contentRef = useRef<HTMLDivElement>(null);
  const systemFocus = useStore((s) => s.systemAutomationsFocus);
  const [section, setSection] = useState<'tasks' | 'ci' | 'system'>(ciRunnersFocus ? 'ci' : systemFocus ? 'system' : 'tasks');
  const [runners, setRunners] = useState<RunnerPresence>('none');
  const workflowFocus = useStore((s) => s.workflowFocus);
  const programQuestionsFocus = useStore((s) => s.programQuestionsFocus);
  // The flow map comes first (#5815); the list keeps history, categories and the rest.
  const [listed, setListed] = useState(ciRunnersFocus || systemFocus);
  const mapped = !listed;
  /** A run a notification asked to show: the list opens on that run, which may not be the last one. */
  const [focusRun, setFocusRun] = useState<{ workflowId: string; runId: string } | null>(null);

  useEffect(() => {
    let initial = true;
    const show = (next: WorkflowsSnapshot) => { setSnapshot(next); setLoaded(true); setLoadFailed(false); };
    void readWorkflows().then((next) => { if (initial) show(next); }, () => { if (initial) setLoadFailed(true); });
    const off = window.nekko.onWorkflowsUpdated((next) => { initial = false; show(next); });
    return () => { initial = false; off(); };
  }, []);

  useEffect(() => {
    if (ciRunnersFocus) { setSection('ci'); setListed(true); }
  }, [ciRunnersFocus]);

  useEffect(() => {
    if (!systemFocus) return;
    setSection('system');
    setListed(true);
    useStore.setState({ systemAutomationsFocus: false });
  }, [systemFocus]);

  // A connected runner makes the section relevant; so does a daemon with no runner channel (not a Mac), whose page says where runners live.
  useEffect(() => {
    if (!mapped) return watchRunnerPresence({ listRunners: readRunners, onRunnersChanged: window.nekko.onRunnersChanged }, setRunners);
  }, [mapped]);

  // Re-read each time a sheet opens: a plugin enabled meanwhile shows up.
  const sheetOpen = !!(creating || editing || setup);
  useEffect(() => {
    if (!sheetOpen) return;
    void window.nekko.listWorkflowSkillDefs?.().then(setSkillDefs).catch(() => {});
  }, [sheetOpen]);

  // Edit on Fleet's map opens the editor here, once the list has the automation.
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
    else if (workflowFocus.runId) {
      setListed(true);
      setSection('tasks');
      setFocusRun(workflowFocus);
      setExpanded(workflowFocus.workflowId);
      setFilter({});
      useStore.setState({ workflowFocus: null });
      return;
    }
    setListed(false);
    // The map takes its own page's place first, and that starts it afresh.
    useFlowScope.getState().enter('automations');
    useFlowScope.setState({ open: `here/${workflowFocus.workflowId}`, tags: {}, step: null, saying: null, draft: null, camera: null });
    useStore.setState({ workflowFocus: null });
  }, [workflowFocus]);

  useEffect(() => {
    if (!programQuestionsFocus) return;
    setSection('tasks');
    setListed(true);
    if (contentRef.current) contentRef.current.scrollTop = 0;
    useStore.setState({ programQuestionsFocus: false });
  }, [programQuestionsFocus]);

  // Scroll once, when the row exists (the snapshot may still be loading), then let go.
  useEffect(() => {
    if (!focusRun) return;
    const row = document.querySelector(`[data-workflow-row="${CSS.escape(focusRun.workflowId)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    setFocusRun(null);
  }, [focusRun, snapshot]);

  const togglePaused = async (next: boolean) => {
    try {
      await setAutomationsPaused(next);
      pushToast('info', next ? tx('Automations paused. Running ones were stopped.') : tx('Automations resumed.'));
    } catch (e) {
      pushToast('error', next ? tx('Could not pause automations: {error}', { error: (e as Error).message }) : tx('Could not resume automations: {error}', { error: (e as Error).message }));
    }
  };

  const { workflows, runs } = snapshot;
  const visible = useMemo(() => filterWorkflows(workflows, filter), [workflows, filter]);
  const groups = useMemo(() => groupWorkflows(visible, grouping), [visible, grouping]);
  const runsByWorkflow = useMemo(() => {
    const map = new Map<string, WorkflowRun[]>();
    for (const run of runs) {
      const list = map.get(run.workflowId);
      if (list) list.push(run);
      else map.set(run.workflowId, [run]);
    }
    return map;
  }, [runs]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const wf of workflows) {
      const key = wf.category || UNCATEGORIZED;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [workflows]);

  const runNow = async (wf: Workflow) => {
    setBusyId(wf.id);
    try {
      const run = await window.nekko.runWorkflow(wf.id);
      const needs = run ? [] : await window.nekko.checkWorkflowSetup(wf.id).catch(() => []);
      // Nothing ran and nothing failed: open it on what is left to connect.
      if (needs?.length || run?.reason?.kind === 'setup') setExpanded(wf.id);
      else if (!run) pushToast('error', tx("\"{name}\" didn't start. It may already be running, or have no steps.", { name: wf.name }));
      else if (run.status === 'success') pushToast('success', tx('"{name}" passed.', { name: wf.name }));
      else if (run.status === 'waiting') setExpanded(wf.id);
      else if (run.status === 'cancelled') pushToast('info', tx('"{name}" was cancelled.', { name: wf.name }));
      else {
        const at = runOutcome(run, wf.steps).failed?.name;
        pushToast(run.reason ? 'info' : 'error', (run.reason && run.message) || (at ? tx('"{name}" stopped at "{step}".', { name: wf.name, step: at }) : tx('"{name}" stopped before it was done.', { name: wf.name })));
        setExpanded(wf.id);
      }
    } catch (e) {
      pushToast('error', tx('Could not run "{name}": {error}', { name: wf.name, error: (e as Error).message }));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (wf: Workflow) => {
    if (!confirm(`Delete "${wf.name}"? Its run history goes too.`)) return;
    setSnapshot(await window.nekko.deleteWorkflow(wf.id));
  };

  const duplicate = async (wf: Workflow) => {
    const copy = await window.nekko.duplicateWorkflow(wf.id);
    if (copy) {
      pushToast('info', tx('Copied as "{name}", disabled until you turn it on.', { name: copy.name }));
      setExpanded(copy.id);
    }
  };

  const toggleEnabled = async (wf: Workflow) => {
    await window.nekko.updateWorkflow(wf.id, { enabled: !wf.enabled });
  };

  // Arriving from View CI runners shows them whatever the mode, as before.
  // A computer that cannot host one (Windows, Linux) keeps the page in both modes, so it explains instead of vanishing.
  const ciRelevant = useShown('ci', { runners: runners === 'some' || runners === 'unsupported' });
  const ciShown = ciRelevant || section === 'ci';
  const page = section === 'system' ? 'system' : ciShown ? section : 'tasks';
  /** Open one that was just made, on whichever of the two is up. */
  const show = (id: string) => { setExpanded(id); if (mapped) useFlowScope.setState({ open: `here/${id}`, tags: {}, step: null, saying: null, draft: null, camera: null }); };
  const tabs = <QuietTabs<'map' | 'list'> label={tx('Automations')} value={mapped ? 'map' : 'list'} onChange={(v) => setListed(v === 'list')} items={[{ value: 'map', label: tx('Map') }, { value: 'list', label: tx('List') }]} />;
  return (
    <div className={mapped ? 'flow-automations' : 'automations-layout'} onWheel={(e) => { if (!mapped) forwardWheelToContent(e, contentRef.current); }}>
      {mapped ? <>
        <div className="flow-automations-head"><h1 className="view-title">{tx('Automations')}</h1>{tabs}</div>
        {paused && <AutomationsPausedLine onResume={() => void togglePaused(false)} />}
        <ProgramChatQuestions className="flow-automations-asks" />
        <FlowPage page="automations" snapshot={loaded || loadFailed ? snapshot : null} onNew={() => setPicking(true)} onRunners={() => { setSection('ci'); setListed(true); }}
          onEdit={(i) => { const wf = workflows.find((w) => w.id === i.id); if (wf) setEditing(wf); }} />
      </> : <>
      {/* Automations' sections, then the scheduled tasks list's filters */}
      <aside className="automations-rail">
        {!hasAppChrome && <h1 className="view-title">{tx('Automations')}</h1>}
        <div className="mb-3">{tabs}</div>
        <nav aria-label={tx('Automations sections')} className="models-navigation" data-workflows-subnav>
          {([
            { id: 'tasks', label: tx('Scheduled tasks'), Icon: WorkflowIcon },
            ...(ciShown ? [{ id: 'ci', label: tx('CI runners'), Icon: GfServerIcon }] as const : []),
            { id: 'system', label: tx('System automations'), Icon: ComputerIcon },
          ] as const).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className="settings-nav-item models-nav-main"
              aria-current={page === id ? 'page' : undefined}
              onClick={() => setSection(id)}
            >
              <Icon className="h-4 w-4 shrink-0" />{label}
            </button>
          ))}
        </nav>
        {page === 'tasks' && workflows.length > 0 && <div className="automations-filters">
        <input
          className="input w-full text-xs"
          placeholder={tx('Search scheduled tasks…')}
          value={filter.query ?? ''}
          onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value || undefined }))}
        />

        <FilterGroup label={tx('Group by')}>
          <div className="flex gap-1">
            {(['category', 'listener'] as WorkflowGrouping[]).map((g) => (
              <button
                key={g}
                title={
                  g === 'category'
                    ? tx('Group by what each task is for (Code review, Maintenance…)')
                    : tx('Group by what starts it: "what runs when a PR opens"')
                }
                className={`flex-1 rounded-lg border px-2 py-1 text-xs transition ${grouping === g ? 'border-transparent' : 'border-line text-ink-faint'}`}
                style={grouping === g ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
                onClick={() => setGrouping(g)}
              >
                {g === 'category' ? tx('Category') : tx('Trigger')}
              </button>
            ))}
          </div>
        </FilterGroup>

        <FilterGroup label={tx('State')}>
          <div className="flex gap-1">
            {([undefined, 'enabled', 'disabled'] as const).map((s) => (
              <button
                key={s ?? 'all'}
                className={`flex-1 rounded-lg border px-2 py-1 text-xs transition ${filter.state === s ? 'border-transparent' : 'border-line text-ink-faint'}`}
                style={filter.state === s ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
                onClick={() => setFilter((f) => ({ ...f, state: s }))}
              >
                {s === 'enabled' ? tx('Enabled') : s === 'disabled' ? tx('Disabled') : tx('All')}
              </button>
            ))}
          </div>
        </FilterGroup>

        <FilterGroup label={tx('Starts when')}>
          {TRIGGER_FAMILIES.map((fam) => (
            <div key={fam.label} className="mb-2">
              <p className="mb-1 text-2xs text-ink-faint">{tx(fam.label)}</p>
              <div className="flex flex-wrap gap-1">
                {fam.kinds.map((kind) => {
                  const k = WORKFLOW_TRIGGER_KINDS.find((x) => x.kind === kind)!;
                  const on = filter.triggerKind === k.kind;
                  return (
                    <button
                      key={k.kind}
                      title={k.hint}
                      className={`rounded-full border px-2 py-0.5 text-2xs transition ${on ? 'border-transparent' : 'border-line text-ink-faint'}`}
                      style={on ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
                      onClick={() => setFilter((f) => ({ ...f, triggerKind: on ? undefined : (k.kind as WorkflowTriggerKind) }))}
                    >
                      {k.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </FilterGroup>

        <FilterGroup label={tx('Categories ({n})', { n: categories.length })}>
          <div className="space-y-0.5">
            <CategoryRow label={tx('All')} count={workflows.length} active={!filter.category} onClick={() => setFilter((f) => ({ ...f, category: undefined }))} />
            {categories.map(([name, count]) => (
              <CategoryRow
                key={name}
                label={name}
                count={count}
                active={filter.category === name}
                onClick={() => setFilter((f) => ({ ...f, category: f.category === name ? undefined : name }))}
              />
            ))}
          </div>
        </FilterGroup>
        </div>}
      </aside>

      {/* List */}
      <div ref={contentRef} className="automations-content">
        {page === 'tasks' && <ProgramChatQuestions className="mx-auto mb-6 max-w-5xl" />}
        {page === 'system' ? <SystemAutomations /> : page === 'ci' ? <div className="mx-auto max-w-5xl"><CiRunnersView /></div> : !loaded ? <p className="p-4 text-sm text-ink-soft" role="status">{loadFailed ? tx('Could not load scheduled tasks. Reopen this tab to try again.') : tx('Loading scheduled tasks…')}</p> : workflows.length === 0 ? (<>
          <FirstWorkflowWizard onCreate={(seed) => setCreating({ seed })} onBrowse={() => setPicking(true)} />
        </>) : <div className="mx-auto max-w-5xl">
          <div className="flex flex-wrap items-baseline gap-2">
            {!hasAppChrome && <h2 className="view-title">{tx('Scheduled tasks')}</h2>}
            <span className="text-xs text-ink-faint">
              {visible.length === workflows.length
                ? tx('{n} total', { n: workflows.length })
                : tx('{n} of {total}', { n: visible.length, total: workflows.length })}
            </span>
            <label
              className="ml-auto flex items-center gap-2 text-xs text-ink-soft"
              title={tx('Stops schedules, events and polls from starting runs, and stops what is running now. Run buttons still work.')}
            >
              {tx('Pause all automations')}
              <Toggle value={paused} onChange={(v) => void togglePaused(v)} label={tx('Pause all automations')} />
            </label>
            <button className="btn btn-primary py-1!" onClick={() => setPicking(true)}>
              <WorkflowIcon className="h-3.5 w-3.5" /> {tx('New scheduled task')}
            </button>
          </div>
          <p className="mt-1 text-xs text-ink-soft">
            {tx('A scheduled task is a small automation: named steps run in order and can loop back. A trigger is what starts it: by hand, on a schedule, or when something happens.')}
          </p>

          {paused && <AutomationsPausedLine className="mt-2" onResume={() => void togglePaused(false)} />}

          {!oneListSeen && workflows.some((w) => w.chat?.moved) && (
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2" role="status" data-one-list>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{tx('All {n} of your automations, in one list', { n: workflows.length })}</p>
                <p className="mt-1 text-xs text-ink-soft">{tx('The ones you made in chats are here too. They run exactly as before.')}</p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => { dismissIntro('one-list'); setOneListSeen(true); }}>{tx('Got it')}</button>
            </div>
          )}

          <details className="mt-2 rounded-xl border px-3 py-2 text-xs text-ink-soft" style={{ borderColor: 'var(--line)' }} open={workflows.length === 0}>
            <summary className="cursor-pointer font-medium text-ink-faint">{tx('How scheduled tasks work')}</summary>
            <dl className="mt-2 space-y-1">
              <div className="flex gap-2">
                <dt className="w-32 shrink-0 font-medium">{tx('Automation')}</dt>
                <dd className="text-ink-faint">
                  {tx('The whole thing: steps (an agent prompt, a shell command, a skill, another scheduled task) plus the triggers that set them off. A verify step that finds problems can send the run back to build and try again.')}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-32 shrink-0 font-medium">{tx('Manual trigger')}</dt>
                <dd className="text-ink-faint">
                  Started by you: the <strong>Run</strong> button, or <code className="font-mono text-2xs">nekko-agent scheduled-task run</code> in a
                  terminal. {tx('Every scheduled task can run by hand, even one whose other triggers are off.')}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-32 shrink-0 font-medium">{tx('Schedule trigger')}</dt>
                <dd className="text-ink-faint">
                  {tx('A schedule trigger: a cron expression or a plain interval ("every night", "every 15 minutes"). This machine must be awake when it fires.')}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-32 shrink-0 font-medium">{tx('Event triggers')}</dt>
                <dd className="text-ink-faint">
                  {tx('Something else starts it: a pull request or push (git), a Slack message, a poll of a connector like Linear, or a webhook another service calls.')}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-32 shrink-0 font-medium">{tx('Groupings')}</dt>
                <dd className="text-ink-faint">
                  The sidebar sorts the list two ways: <strong>Category</strong> is what a task is for
                  ("Code review"); <strong>Trigger</strong> is what starts it ("GitHub · pull request"), so one heading
                  answers "what runs when a PR opens".
                </dd>
              </div>
            </dl>
          </details>

          {workflows.length > 0 && visible.length === 0 && (
            <EmptyHint className="mt-4">
              {tx('Nothing matches those filters.')}{' '}
              <button className="underline" onClick={() => setFilter({})}>{tx('Clear them')}</button>.
            </EmptyHint>
          )}

          <div className="mt-4 space-y-4">
            {groups.map((group) => (
              <WorkflowGroupBlock
                key={group.key}
                label={group.label}
                workflows={group.workflows}
                runsByWorkflow={runsByWorkflow}
                grouping={grouping}
                expanded={expanded}
                busyId={busyId}
                onExpand={(id) => setExpanded((cur) => (cur === id ? null : id))}
                onRun={runNow}
                onEdit={setEditing}
                onDuplicate={duplicate}
                onDelete={remove}
                onToggle={toggleEnabled}
                focusRun={focusRun}
              />
            ))}
          </div>
        </div>}
      </div>
      </>}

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
            show(created.id);
            const fresh = await window.nekko.listWorkflows();
            setSnapshot(fresh);
            const next = fresh.workflows.find((w) => w.id === created.id)?.nextRunAt;
            pushToast('success', next ? tx('"{name}" is on. First run {when}.', { name: created.name, when: relative(next) }) : tx('"{name}" is on.', { name: created.name }));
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
              if (created) show(created.id);
            }
            setSnapshot(await window.nekko.listWorkflows());
          }}
        />
      )}
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <p className="mb-1 text-xs font-medium text-ink-soft">{label}</p>
      {children}
    </div>
  );
}

function CategoryRow({ label, count, active, onClick }: { label: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <button
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs transition hover:bg-(--surface-2) ${active ? 'bg-(--surface-2) font-medium' : ''}`}
      onClick={onClick}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="font-mono text-2xs tabular-nums text-ink-faint">{count}</span>
    </button>
  );
}

function WorkflowGroupBlock({
  label, workflows, runsByWorkflow, grouping, expanded, busyId, onExpand, onRun, onEdit, onDuplicate, onDelete, onToggle, focusRun,
}: {
  label: string;
  workflows: Workflow[];
  runsByWorkflow: Map<string, WorkflowRun[]>;
  grouping: WorkflowGrouping;
  expanded: string | null;
  busyId: string | null;
  onExpand: (id: string) => void;
  onRun: (wf: Workflow) => void;
  onEdit: (wf: Workflow) => void;
  onDuplicate: (wf: Workflow) => void;
  onDelete: (wf: Workflow) => void;
  onToggle: (wf: Workflow) => void;
  focusRun: { workflowId: string; runId: string } | null;
}) {
  const [open, setOpen] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? workflows : workflows.slice(0, ROWS_PER_GROUP);
  const hidden = workflows.length - shown.length;

  return (
    <section>
      <button className="flex w-full items-baseline gap-2 py-1 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="w-3 text-2xs text-ink-faint">{open ? '▾' : '▸'}</span>
        <h2 className="text-sm font-semibold">{label}</h2>
        <span className="font-mono text-2xs text-ink-faint">{workflows.length}</span>
      </button>
      {open && (
        <div className="mt-1 space-y-1">
          {shown.map((wf) => (
            <WorkflowRow
              key={`${label}-${wf.id}`}
              wf={wf}
              runs={runsByWorkflow.get(wf.id) ?? []}
              grouping={grouping}
              expanded={expanded === wf.id}
              busy={busyId === wf.id}
              onExpand={() => onExpand(wf.id)}
              onRun={() => onRun(wf)}
              onEdit={() => onEdit(wf)}
              onDuplicate={() => onDuplicate(wf)}
              onDelete={() => onDelete(wf)}
              onToggle={() => onToggle(wf)}
              focusRunId={focusRun?.workflowId === wf.id ? focusRun.runId : undefined}
            />
          ))}
          {hidden > 0 && (
            <button className="btn btn-ghost w-full py-1! text-xs text-ink-soft" onClick={() => setShowAll(true)}>
              {tx('Show {n} more', { n: hidden })}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function WorkflowRow({
  wf, runs, grouping, expanded, busy, onExpand, onRun, onEdit, onDuplicate, onDelete, onToggle, focusRunId,
}: {
  wf: Workflow;
  runs: WorkflowRun[];
  grouping: WorkflowGrouping;
  expanded: boolean;
  busy: boolean;
  onExpand: () => void;
  onRun: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onToggle: () => void;
  focusRunId?: string;
}) {
  const openChatPane = useStore((s) => s.openChatPane);
  const setView = useStore((s) => s.setView);
  const openChat = (id: string) => { openChatPane(id); setView('command'); };
  const live = runs.find((r) => r.status === 'running');
  const last = runs[0];
  const waiting = runs.filter((r) => r.status === 'queued').length;
  const asks = runs.find((r) => r.status === 'waiting');
  const needsSetup = !live && !asks && !!wf.needs?.length;
  const pausedItself = !wf.enabled ? wf.autoPaused : undefined;
  const tone = pausedItself && !live && !asks ? { color: 'var(--attention)', label: msg('paused itself') } : asks && !live ? STATUS_TONE.waiting : needsSetup ? { color: STATUS.neutral, label: msg('needs setup') } : live ? toneOf(live) : last?.status === wf.lastStatus && last ? toneOf(last) : wf.lastStatus ? STATUS_TONE[wf.lastStatus] : undefined;

  return (
    <div className="overflow-hidden rounded-xl" data-workflow-row={wf.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
        <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={onExpand} aria-expanded={expanded}>
          <span className="w-3 shrink-0 text-2xs text-ink-faint">{expanded ? '▾' : '▸'}</span>
          <StatusDot color={tone?.color ?? STATUS.neutral} pulse={!!live} title={tone ? tx(tone.label) : tx('never run')} />
          <span className={`truncate text-sm font-medium ${wf.enabled ? '' : 'text-ink-faint'}`}>{wf.name}</span>
          {!wf.enabled && !pausedItself && <Badge tone="neutral">{wf.ended === 'done' ? tx('done') : tx('off')}</Badge>}
          <span className="shrink-0 font-mono text-2xs text-ink-faint">
            {wf.steps.length === 1 ? tx('1 step') : tx('{n} steps', { n: wf.steps.length })}
          </span>
        </button>

        {/* Grouping by listener already says why it's here, so the row shows the
            other axis instead of repeating the group heading. */}
        <span className="hidden min-w-0 shrink items-center gap-1 sm:flex">
          {grouping === 'listener' ? (
            <Badge tone="info">{wf.category || UNCATEGORIZED}</Badge>
          ) : (
            listenerKeys(wf).slice(0, 2).map((k) => <Badge key={k} tone="info">{listenerLabel(k)}</Badge>)
          )}
        </span>

        <span className="flex shrink-0 items-center gap-2 text-2xs text-ink-faint">
          {!live && last && isRunnerRun(last) && <Badge tone="info" title={tx('Fired by an external event')}>{tx('runner')}</Badge>}
          {!live && wf.waitingSince && (
            <span data-workflow-waiting>
              <Badge
                tone="info"
                title={tx('Its schedule came due {when}. It runs once nobody is using this computer, or after 2 hours. Run starts it now.', { when: relative(wf.waitingSince) })}
              >
                {tx('waiting for you to be away')}
              </Badge>
            </span>
          )}
          {live
            ? live.retryAt ? tx('no connection, trying again {when}', { when: relative(live.retryAt) }) : tx('running now')
            : asks
              ? tx('waiting for your yes')
            : pausedItself
              ? tx('paused {when}: {n} failed runs in a row', { when: relative(pausedItself.at), n: pausedItself.failures })
            : needsSetup
              ? tx('Needs {name}', { name: wf.needs!.map((n) => (n.kind === 'model' ? tx('A model') : n.label)).join(', ') })
            : last
              ? `${tx(toneOf(last).label)} ${relative(last.startedAt)} · ${formatDuration(runDurationMs(last))}${last.triggerLabel ? ` · ${startedBy(last)}` : ''}`
              : wf.nextRunAt
                ? tx('next {when}', { when: relative(wf.nextRunAt) })
                : tx('never run')}
          {waiting > 0 && <span data-runs-waiting>· {tx('{n} waiting', { n: waiting })}</span>}
        </span>

        <span className="flex shrink-0 items-center gap-1">
          {live ? (
            <button className="btn btn-outline py-1! text-xs" onClick={() => void window.nekko.cancelWorkflowRun(live.id)}>
              {tx('Stop')}
            </button>
          ) : asks ? (
            <button className="btn btn-primary py-1! text-xs" onClick={() => { if (!expanded) onExpand(); }} data-answer>{tx('Answer')}</button>
          ) : needsSetup ? (
            <button className="btn btn-outline py-1! text-xs" onClick={() => { if (!expanded) onExpand(); }} data-finish-setup>{tx('Finish setup')}</button>
          ) : (
            <button
              className="btn btn-outline py-1! text-xs"
              disabled={busy || wf.steps.length === 0}
              title={tx("Run it now, a manual trigger; works even when the task's other triggers are off")}
              onClick={onRun}
            >
              {busy ? tx('Running…') : tx('Run')}
            </button>
          )}
          {pausedItself && !live && !asks && !expanded && (
            <button className="btn btn-outline py-1! text-xs" onClick={onToggle} data-row-turn-on>{tx('Turn it back on')}</button>
          )}
          {wf.chat?.sessionId && (
            <button className="btn btn-ghost py-1! text-xs" title={tx('Open the chat it was made in, where its runs answer')} onClick={() => openChat(wf.chat!.sessionId!)}>{tx('Chat')}</button>
          )}
          <button className="btn btn-ghost py-1! text-xs" onClick={onEdit}>{tx('Edit')}</button>
          <button className="btn btn-ghost px-2! py-1! text-xs text-ink-faint" title={wf.enabled ? tx('Disable') : tx('Enable')} onClick={onToggle}>
            {wf.enabled ? '◉' : '○'}
          </button>
          <button className="btn btn-ghost px-2! py-1! text-xs text-ink-faint" title={tx('Duplicate')} onClick={onDuplicate}>⧉</button>
          <button className="btn btn-ghost px-2! py-1! text-xs text-danger" title={tx('Delete')} onClick={onDelete}>✕</button>
        </span>
      </div>

      {expanded && <WorkflowDetail wf={wf} runs={runs} live={live} focusRunId={focusRunId} onRun={onRun} />}
    </div>
  );
}

function WorkflowDetail({ wf, runs, live, focusRunId, onRun }: { wf: Workflow; runs: WorkflowRun[]; live?: WorkflowRun; focusRunId?: string; onRun: () => void }) {
  const [selectedRunId, setSelectedRunId] = useState<string | null>(focusRunId ?? null);
  useEffect(() => { if (focusRunId) setSelectedRunId(focusRunId); }, [focusRunId]);
  // Something may have been connected, or signed out, since it was last looked at.
  useEffect(() => { void window.nekko.checkWorkflowSetup(wf.id).catch(() => {}); }, [wf.id]);
  // Every open question is asked, whichever run is picked below.
  const asks = runs.filter((r) => r.status === 'waiting');
  const needsSetup = !live && !asks.length && !!wf.needs?.length;
  const waitingFor = useMemo(() => {
    const names = new Map<string, string>();
    for (const n of wf.needs ?? []) for (const id of n.stepIds) names.set(id, [names.get(id), n.kind === 'model' ? tx('A model') : n.label].filter(Boolean).join(', '));
    return names;
  }, [wf.needs]);
  // A run picked from the history (or a notification) wins over the live one.
  const shownRun = runs.find((r) => r.id === selectedRunId) ?? live ?? asks[0] ?? runs[0];
  const outcome = shownRun ? runOutcome(shownRun, wf.steps) : {};
  // Every waiting run is listed, so each can be cancelled; the rest of the history stays at ten.
  const waiting = runs.filter((r) => r.status === 'queued');
  const history = [...waiting, ...runs.filter((r) => r.status !== 'queued').slice(0, 10)];
  const openChat = useStore((s) => s.openChatPane);
  const setView = useStore((s) => s.setView);
  const transcript = (sessionId?: string) =>
    sessionId && (
      <button
        className="btn btn-ghost shrink-0 px-2! py-0.5! text-2xs text-ink-soft"
        title={tx("Open this step's transcript")}
        onClick={() => { openChat(sessionId); setView('command'); }}
      >
        {tx('Transcript')}
      </button>
    );

  return (
    <div className="border-t border-line bg-(--surface-2) px-4 py-3">
      {wf.description && <p className="text-xs text-ink-soft">{wf.description}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {wf.triggers.map((t) => (
          <Badge
            key={t.id}
            tone={t.enabled === false ? 'neutral' : 'info'}
            title={
              t.enabled === false
                ? tx('Not armed: this trigger never starts the task. The Run button still does.')
                : (WORKFLOW_TRIGGER_KINDS.find((k) => k.kind === t.kind)?.hint ?? undefined)
            }
          >
            {t.kind === 'schedule' ? startWords(t) : triggerLabel(t, wf)}
          </Badge>
        ))}
        {wf.triggers.some((t) => t.kind === 'cli') && (
          <span className="font-mono text-2xs text-ink-faint">nekko-agent scheduled-task run {cliCommand(wf)}</span>
        )}
      </div>

      {asks.map((r) => <RunApproval key={r.id} run={r} steps={wf.steps} />)}
      {!live && !asks.length && wf.autoPaused && <PausedItself wf={wf} since={sinceWords(wf.autoPaused.since)} />}
      {needsSetup && <SetupNeeded wf={wf} />}

      <div className="mt-3">
        <p className="mb-1 text-xs font-medium text-ink-soft">{tx('Steps')}</p>
        <WorkflowCanvas
          steps={wf.steps}
          run={needsSetup && !selectedRunId ? undefined : shownRun}
          start={wf.triggers.filter((t) => t.enabled !== false).map(startWords).join(' · ') || tx('When you press Run')}
          waitingFor={needsSetup ? waitingFor : undefined}
        />
      </div>

      {shownRun && (
        <div className={`mt-3 grid gap-3 ${needsSetup && !selectedRunId ? '' : 'lg:grid-cols-[1fr_220px]'}`}>
          {/* What is left to connect is said above; an older run stays in History until it is picked. */}
          {!(needsSetup && !selectedRunId) && <div>
            <p className="mb-1 text-xs font-medium text-ink-soft">
              {tx('This run · {status}', { status: tx(toneOf(shownRun).label) })}
              {shownRun.endedAt && ` ${tx('in {duration}|took', { duration: formatDuration(runDurationMs(shownRun)) })}`} · {relative(shownRun.startedAt)}
              {runPolicyNote(shownRun.lowPriority, shownRun.waitedMs) && ` · ${runPolicyNote(shownRun.lowPriority, shownRun.waitedMs)}`}
            </p>
            <RunProblem wf={wf} run={shownRun} onRetry={onRun} />
            {outcome.result && (
              <div className="mb-2 rounded-lg border border-line bg-(--surface) px-3 py-2" data-run-result>
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium text-ink-soft">{tx('Result')}</span>
                    <span className="mt-0.5 block max-h-48 overflow-y-auto whitespace-pre-wrap text-xs leading-snug">{outcome.result.text}</span>
                  </span>
                  {transcript(outcome.result.sessionId)}
                </div>
              </div>
            )}
            {shownRun.message && shownRun.status !== 'failure' && (
              <p className="mb-1 text-xs text-ink-soft">
                {shownRun.message}
              </p>
            )}
            <div className="space-y-1">
              {shownRun.steps.map((entry, i) => {
                const step = wf.steps.find((s) => s.id === entry.stepId);
                const t = entry.status === 'failure' ? toneOf(shownRun) : STATUS_TONE[entry.status === 'skipped' ? 'cancelled' : entry.status === 'pending' ? 'waiting' : entry.status];
                return (
                  <div key={`${entry.stepId}-${i}`} className="flex items-start gap-2 text-xs">
                    <StatusDot color={t.color} pulse={entry.status === 'running'} className="mt-1" />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{step?.name ?? entry.stepId}</span>
                      {entry.attempt > 1 && <span className="ml-1 font-mono text-2xs text-ink-faint">{tx('attempt {n}', { n: entry.attempt })}</span>}
                      {step && <span className="ml-2 text-ink-faint" title={step.kind === 'shell' ? step.run : undefined}>{step.kind === 'shell' ? tx('Runs a command') : stepSummary(step)}</span>}
                      {entry.output && !entry.error && (
                        <span className="mt-0.5 block max-h-16 overflow-y-auto whitespace-pre-wrap font-mono text-2xs text-ink-faint">
                          {entry.output.slice(-400)}
                        </span>
                      )}
                    </span>
                    {transcript(entry.sessionId)}
                  </div>
                );
              })}
              {shownRun.steps.length === 0 && <p className="text-xs text-ink-faint">{tx('No steps recorded yet.')}</p>}
            </div>
          </div>}

          <div>
            <p className="mb-1 text-xs font-medium text-ink-soft">{tx('History')}</p>
            <div className={`space-y-0.5 ${history.length > 10 ? 'max-h-96 overflow-y-auto' : ''}`}>
              {history.map((r) => {
                const failedAt = runOutcome(r, wf.steps).failed?.name;
                return (
                  <div key={r.id} className="flex items-center gap-1">
                    <button
                      className={`flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2 py-1 text-left text-xs transition hover:bg-(--surface) ${r.id === shownRun.id && !(needsSetup && !selectedRunId) ? 'bg-(--surface)' : ''}`}
                      onClick={() => setSelectedRunId(r.id)}
                      data-run-id={r.id}
                    >
                      <StatusDot color={toneOf(r).color} pulse={r.status === 'running'} className="mt-1" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate" title={r.triggerLabel || r.triggerKind}>{startedBy(r)}</span>
                        <span className="block truncate text-2xs text-ink-faint">
                          {isRunnerRun(r) && <span title={tx('Fired by an external event')}>{tx('runner ·')} </span>}
                          {tx(toneOf(r).label)}
                          {r.endedAt && ` · ${formatDuration(runDurationMs(r))}`}
                          {failedAt && ` · ${tx('at {step}', { step: failedAt })}`}
                          {runPolicyNote(r.lowPriority, r.waitedMs) && <span data-run-policy-note>{` · ${runPolicyNote(r.lowPriority, r.waitedMs)}`}</span>}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-2xs text-ink-faint">{relative(r.startedAt)}</span>
                    </button>
                    {r.status === 'queued' && (
                      <button
                        className="btn btn-outline shrink-0 px-2! py-0.5! text-2xs"
                        aria-label={tx('Cancel the waiting run: {name}', { name: r.triggerLabel || r.triggerKind })}
                        onClick={(e) => {
                          // This button goes away with the wait; keep the keyboard on the run's row.
                          (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                          void window.nekko.cancelWorkflowRun(r.id);
                        }}
                        data-cancel-waiting={r.id}
                      >
                        {tx('Cancel')}
                      </button>
                    )}
                  </div>
                );
              })}
              {runs.length === 0 && <p className="text-xs text-ink-faint">{tx('No runs yet.')}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const sinceWords = (at: number) => new Date(at).toLocaleString([], { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "3m ago" / "in 2h", short enough for a dense row. */
function relative(at: number): string {
  const delta = at - Date.now();
  const abs = Math.abs(delta);
  const mins = Math.round(abs / 60_000);
  if (mins < 1) return tx('just now');
  const time = mins < 60 ? tx('{n}m', { n: mins }) : abs < 86_400_000 ? tx('{n}h', { n: Math.round(mins / 60) }) : tx('{n}d', { n: Math.round(mins / 1440) });
  return delta > 0 ? tx('in {time}', { time }) : tx('{time} ago', { time });
}
