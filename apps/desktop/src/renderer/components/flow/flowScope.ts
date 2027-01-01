import { create } from 'zustand';
import type { AutomationAnswer, AutomationProposal, NewWorkflow, Workflow } from '@nekko-agent/shared';
import { tx } from '../../texts.js';
import type { Camera } from './flowLayout.js';
import { hits, readScope, tagged, tapTag, type FlowItem, type FlowPage, type Names, type TagKind, type Tags } from './flowModel.js';

/*
 * What the person is looking at on the flow map, and the one place Kitt joins
 * it (spec/automation/flow-map.md, "The join with Kitt"). The page keeps this
 * current. Kitt reads `page`, `tags`, `open`, `step` and `draft`, and may call
 * `show`, `openItem`, `pickStep`, `say` and `propose`. Saving is not here: a
 * draft is saved, turned on or undone only by the person's own press.
 */

/** Something Kitt says, beside a stop of the open automation when `at` names one. */
export interface Saying {
  text: string;
  at?: string;
  busy?: boolean;
  /** The chat it is from, to carry on there. */
  chat?: string;
  /** It cannot go on until something is answered in its chat. */
  asks?: boolean;
  undo?: boolean;
}
export interface FlowDraft {
  proposal: AutomationProposal;
  callId: string;
  sessionId: string;
  /** The automation it changes, as it was when this was drafted. */
  before?: Workflow;
}
export interface FlowUndo { chat: string; id: string; name: string; back: Partial<NewWorkflow>; kept: string }

/** The key of the item a new automation is drawn as until it is turned on. */
export const DRAFT_KEY = 'draft';

interface Look { tags: Tags; open: string | null; step: string | null; /** An earlier run shown on the line, in place of the latest. */ run: string | null; saying: Saying | null; draft: FlowDraft | null; camera: Camera | null }
const REST: Look = { tags: {}, open: null, step: null, run: null, saying: null, draft: null, camera: null };

interface FlowScope extends Look {
  page: FlowPage;
  undo: FlowUndo | null;
  /** Steps run from left to right (as set, on this computer), not from top to bottom. */
  across: boolean;
  setAcross: (across: boolean) => void;
  enter: (page: FlowPage) => void;
  tap: <K extends TagKind>(kind: K, value: NonNullable<Tags[K]>, items: readonly FlowItem[]) => void;
  drop: (what: TagKind | 'open' | 'step') => void;
  /** Set the tags, replacing what was there. */
  show: (tags: Tags) => void;
  openItem: (key: string | null) => void;
  pickStep: (key: string | null) => void;
  pickRun: (id: string | null) => void;
  /** One level out: the draft, the step, an earlier run, the automation, then the tags. */
  out: () => void;
  fit: () => void;
  look: (camera: Camera | null) => void;
  say: (saying: Saying | null) => void;
  propose: (draft: FlowDraft, open: string) => void;
  /** Move the map by words that only name things on it; false when they say more. */
  read: (text: string, names: Names, matches: (n: number) => string) => boolean;
}

const DIRECTION = 'nekko.flowDirection';
function savedAcross(): boolean { try { return localStorage.getItem(DIRECTION) !== 'down'; } catch { return true; } }

export const useFlowScope = create<FlowScope>((set, get) => ({
  ...REST, page: 'fleet', undo: null, across: savedAcross(),
  setAcross: (across) => {
    try { localStorage.setItem(DIRECTION, across ? 'across' : 'down'); } catch { /* kept for this visit */ }
    set({ across, camera: null });
  },
  enter: (page) => { if (get().page !== page) set({ ...REST, page }); },
  tap: (kind, value, items) => set((s) => ({ ...REST, tags: tapTag(s.tags, kind, value, items) })),
  drop: (what) => set((s) => {
    if (what === 'open') return { open: null, step: null, run: null, saying: null, draft: null, camera: null };
    if (what === 'step') return { step: null, saying: null };
    const tags = { ...s.tags }; delete tags[what];
    return { tags, saying: null, camera: null };
  }),
  show: (tags) => set({ ...REST, tags }),
  openItem: (open) => set((s) => ({ open: s.open === open ? null : open, step: null, run: null, saying: null, draft: null, camera: null })),
  pickStep: (step) => set((s) => ({ step: s.step === step ? null : step, saying: null })),
  pickRun: (run) => set({ run, step: null, saying: null }),
  out: () => set((s) => (s.saying && !s.draft ? { saying: null, camera: null } : s.draft ? { draft: null, saying: null, camera: null, ...(s.open === DRAFT_KEY ? { open: null } : {}) }
    : s.step ? { step: null } : s.run ? { run: null } : s.open ? { open: null, camera: null } : tagged(s.tags) ? { tags: {}, camera: null } : { camera: null })),
  fit: () => set({ ...REST }),
  look: (camera) => set({ camera }),
  say: (saying) => set({ saying }),
  propose: (draft, open) => set({ draft, open, step: null, run: null, camera: null }),
  read: (text, names, matches) => {
    const said = readScope(text, names);
    if (!said) return false;
    if (said.do === 'open') { set({ ...REST, open: said.key }); return true; }
    get().show(said.tags);
    set({ saying: { text: tagged(said.tags) ? matches(names.items.filter((i) => hits(i, said.tags)).length) : tx('Here is everything.') } });
    return true;
  },
}));

/** Chats whose last change the person did not want. The next message says so, or the agent would draft it again. */
export const takenBack = new Set<string>();

/** What puts an automation back as it was before a kept change: only the fields that change touched. */
export function undoOf(before: Workflow, patch: object): Partial<NewWorkflow> {
  const was = before as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.keys(patch).map((k) => [k, was[k] ?? null])) as Partial<NewWorkflow>;
}
const picked = (wf: Workflow, keys: string[]) => JSON.stringify(keys.map((k) => (wf as unknown as Record<string, unknown>)[k] ?? null));

/** The person answered a draft on the map: note a way back, or put the map as it was. */
export async function answeredDraft(draft: FlowDraft, answer: AutomationAnswer, itemKey: (workflowId: string) => string): Promise<void> {
  const { proposal, before, sessionId } = draft;
  if (answer.did === 'dismissed') {
    takenBack.add(sessionId);
    useFlowScope.setState((s) => ({ draft: null, saying: null, open: s.open === DRAFT_KEY ? null : s.open, camera: null }));
    return;
  }
  const saved = answer.workflowId ? (await window.nekko.listWorkflows()).workflows.find((w) => w.id === answer.workflowId) : undefined;
  if (answer.did === 'on') {
    useFlowScope.setState({ draft: null, open: answer.workflowId ? itemKey(answer.workflowId) : null, step: null, camera: null, undo: null, saying: { text: tx('It is on.'), chat: sessionId } });
    return;
  }
  const back = proposal.kind === 'change' && before && saved ? undoOf(before, proposal.patch) : null;
  useFlowScope.setState({
    draft: null, step: null,
    undo: back && saved ? { chat: sessionId, id: saved.id, name: saved.name, back, kept: picked(saved, Object.keys(back)) } : null,
    saying: { text: tx('Saved. The next run uses it.'), chat: sessionId, undo: !!back },
  });
}

/** Put a kept change back, unless something else has changed the same parts since. */
export async function undoKept(): Promise<void> {
  const undo = useFlowScope.getState().undo;
  if (!undo) return;
  const live = (await window.nekko.listWorkflows()).workflows.find((w) => w.id === undo.id);
  if (!live || picked(live, Object.keys(undo.back)) !== undo.kept) {
    useFlowScope.setState({ undo: null, saying: { text: tx('It was changed again since, so it stays as it is.') } });
    return;
  }
  const saved = await window.nekko.updateWorkflow(undo.id, undo.back as Partial<Workflow>);
  if (saved) takenBack.add(undo.chat);
  useFlowScope.setState(saved ? { undo: null, saying: { text: tx('Back to how it was.') } } : { saying: { text: tx('It was not saved. Try again.') } });
}
