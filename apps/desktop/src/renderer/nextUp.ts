import type { ConnectorKind, ConnectorResource, MonitorsSide, Note, PendingInput, SessionSummary, Todo, TodoBook as Notebook, TodoRepeat } from '@nekko-agent/shared';
import { CONNECTOR_CATALOG } from '@nekko-agent/shared';

/**
 * Next up: the person's panel beside the Agents wall. It gathers what is
 * waiting on you (agents asking, agents that stopped, tickets assigned to you
 * in connected task tools, your own to-dos) and opens on a short brief that
 * names them. Design: nekko-brain `nekko-designs/next-up-panel-design.html`
 * (direction C, the brief, over direction A, the queue).
 */

export type NextUpTab = 'brief' | 'next' | 'did' | 'todos' | 'notes';
export const NEXT_UP_TABS: NextUpTab[] = ['brief', 'next', 'did', 'todos', 'notes'];
export const NEXT_UP_TAB_LABEL: Record<NextUpTab, string> = { brief: 'Your brief', next: 'Next up', did: 'What I did', todos: 'To-dos', notes: 'Notes' };

/** The sections of the Next up list, in the order they are read. */
export type NextUpSection = 'needs' | 'unfinished' | 'suggestions' | 'assigned' | 'todos';
export const NEXT_UP_SECTION_LABEL: Record<NextUpSection, string> = { needs: 'Needs you', unfinished: 'Unfinished', suggestions: 'Optional next steps', assigned: 'Assigned to you', todos: 'Your to-dos' };

export interface NextUpPrefs {
  show: boolean;
  side: MonitorsSide;
  tab: NextUpTab;
  /** Task connectors left out of Next up (they stay connected for chats). Absent means every connected one is in. */
  hiddenSources?: string[];
  /** The brief's sentences written by the default model (`nextUp:brief`), from `briefFacts`. Off by default. */
  modelBrief?: boolean;
  /** Task tools Next up may update (mark done, comment), each turned on by the person. Off for all by default. */
  writeBack?: string[];
}
export const DEFAULT_NEXT_UP: NextUpPrefs = { show: false, side: 'right', tab: 'brief' };

export function readNextUp(raw: unknown): NextUpPrefs {
  const p = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const side = p.side === 'left' || p.side === 'top' || p.side === 'bottom' ? p.side : 'right';
  const tab = NEXT_UP_TABS.includes(p.tab as NextUpTab) ? p.tab as NextUpTab : 'brief';
  const hidden = Array.isArray(p.hiddenSources) ? p.hiddenSources.filter((s): s is string => typeof s === 'string') : [];
  const writeBack = Array.isArray(p.writeBack) ? p.writeBack.filter((s): s is string => typeof s === 'string' && WRITABLE_SOURCES.includes(s)) : [];
  return {
    show: p.show === true, side, tab, ...(hidden.length ? { hiddenSources: hidden } : {}), ...(p.modelBrief === true ? { modelBrief: true } : {}),
    ...(writeBack.length ? { writeBack } : {}),
  };
}

/* ---------- what is waiting on you ---------- */

export interface NeedsItem {
  sessionId: string;
  title: string;
  kind: 'question' | 'approval' | 'secret';
  /** What is being asked, in a line. */
  ask: string;
  since: number;
  /** How it can be answered right from the panel, when it can. */
  quick?: QuickAnswer;
}

/**
 * An answer the panel can give without opening the chat: one plain choice
 * question (one question, one pick, 2 to 5 options, none with an action, no
 * photo or priced clip), or an approval that is not high risk, for this call
 * only. Anything else opens the chat.
 */
export type QuickAnswer =
  | { kind: 'choice'; callId: string; questionId: string; options: Array<{ label: string; description?: string }> }
  | { kind: 'approval'; callId: string; tool: string };

export function quickAnswer(input: PendingInput): QuickAnswer | undefined {
  const q = input.question;
  if (q) {
    const only = q.questions.length === 1 ? q.questions[0] : undefined;
    if (!only || only.multiSelect || q.photoReason || q.clip) return;
    if (only.options.length < 2 || only.options.length > 5 || only.options.some((o) => o.action)) return;
    return { kind: 'choice', callId: q.callId, questionId: only.id, options: only.options.map(({ label, description }) => ({ label, description })) };
  }
  const a = input.approval;
  if (a && a.severity !== 'high') return { kind: 'approval', callId: a.call.id, tool: a.call.name };
}

const chatTitle = (s: SessionSummary | undefined) => s?.title?.trim() || 'Untitled chat';

/**
 * Every chat waiting on a person, the longest wait first. Archived chats are
 * left out, and so is a chat the window does not list (one made through the API
 * server): the wall closes a window whose chat it does not know.
 */
export function needsYou(pending: Record<string, PendingInput>, sessions: SessionSummary[], now = Date.now()): NeedsItem[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const out: NeedsItem[] = [];
  for (const input of Object.values(pending)) {
    const session = byId.get(input.sessionId);
    if (!session || session.archivedAt) continue;
    const title = chatTitle(session);
    if (input.question) {
      const q = input.question.questions[0];
      out.push({ sessionId: input.sessionId, title, kind: 'question', ask: q?.question ?? 'It has a question for you.', since: input.question.askedAt || now, quick: quickAnswer(input) });
    } else if (input.approval) {
      out.push({ sessionId: input.sessionId, title, kind: 'approval', ask: input.approval.reason || `Wants to run ${input.approval.call.name}.`, since: input.approval.requestedAt || now, quick: quickAnswer(input) });
    } else if (input.secret) {
      out.push({ sessionId: input.sessionId, title, kind: 'secret', ask: input.secret.reason || `Needs ${input.secret.name}.`, since: input.secret.requestedAt || now });
    }
  }
  return out.sort((a, b) => a.since - b.since);
}

export interface UnfinishedItem {
  sessionId: string;
  title: string;
  why: string;
  at: number;
}

/** How far back a stopped chat still counts as unfinished work. */
export const UNFINISHED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface ReviewChat extends UnfinishedItem {
  stopped: boolean;
  steps: string[];
  suggestions: string[];
}

/** One row per idle chat. A stopped turn alone ages out; explicit work stays until
 * the plan/reply changes or the person completes the chat. No inference from PR links. */
export function unfinishedWork(sessions: SessionSummary[], running: ReadonlySet<string>, needs: NeedsItem[], now = Date.now()): ReviewChat[] {
  const waiting = new Set(needs.map((n) => n.sessionId));
  const rows: ReviewChat[] = [];
  for (const s of sessions) {
    if (s.archivedAt || s.parentSessionId || s.unattended || s.taskId || running.has(s.id) || waiting.has(s.id)) continue;
    if (!s.messageCount || s.queue?.length || s.activeWatchCount || s.backgroundWatchCount || (s.turnFailure?.continueAt ?? 0) > now) continue;
    const stopped = !!(s.stalled || s.turnFailure) && now - s.updatedAt <= UNFINISHED_WINDOW_MS;
    const plan = (s.agentPlan ?? []).filter((p) => p.status === 'active' || p.status === 'pending' ||
      (p.status !== 'skipped' && (p.verification?.status === 'blocked' || p.verification?.status === 'failed')));
    plan.sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'));
    const steps = new Set(plan.map((p) => p.title.trim()).filter(Boolean));
    const suggestions: string[] = [];
    for (const item of s.replyFollowUps ?? []) {
      if (item.kind === 'unfinished') steps.add(item.text);
      else if (!steps.has(item.text)) suggestions.push(item.text);
    }
    if (!stopped && !steps.size && !suggestions.length) continue;
    const why = stopped ? (s.turnFailure ? 'stopped on an error' : 'stopped part-way through a reply')
      : steps.size ? (plan.length ? 'open plan' : 'reported unfinished work') : 'suggested by the agent';
    rows.push({ sessionId: s.id, title: chatTitle(s), why, at: s.updatedAt, stopped, steps: [...steps], suggestions });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** Use only a fixed request in the draft. An agent excerpt is data, not a new instruction. */
export function reviewDraft(chat: ReviewChat): string {
  if (chat.stopped) return 'Check where this stopped, explain the cause and suggest how to resume safely. Do not retry yet.';
  if (chat.steps.length) return 'Check the remaining work against what is already done. What is still open, and what should we do next?';
  return 'Review the suggested next steps in your last reply. Which would help most, and why?';
}

export interface AssignedItem {
  source: ConnectorKind;
  task: ConnectorResource;
}

export const sourceLabel = (kind: string) => CONNECTOR_CATALOG.find((c) => c.kind === kind)?.label ?? kind;

/** Task tools Next up can update when the person turns it on (the daemon's `my_tasks::WRITABLE`). */
export const WRITABLE_SOURCES: string[] = ['linear', 'floop'];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Local midnight of a `YYYY-MM-DD` day, or undefined for anything else. */
function dayStart(due: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : undefined;
}

export type DueTone = 'overdue' | 'soon' | 'later';
/** Whole days from today to a due day: negative is overdue, 0 is today. */
export function daysUntil(due: string, now = Date.now()): number | undefined {
  const at = dayStart(due);
  if (at === undefined) return undefined;
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  return Math.round((at - today.getTime()) / DAY_MS);
}

/** A due day in words, for a sentence: "overdue", "due today", "due tomorrow", "due Friday", "due Jan 3". */
export function dueWords(due: string, now = Date.now()): { words: string; tone: DueTone } | undefined {
  const days = daysUntil(due, now);
  if (days === undefined) return undefined;
  if (days < 0) return { words: 'overdue', tone: 'overdue' };
  if (days === 0) return { words: 'due today', tone: 'soon' };
  if (days === 1) return { words: 'due tomorrow', tone: 'soon' };
  const at = dayStart(due)!;
  if (days < 7) return { words: `due ${new Date(at).toLocaleDateString('en-US', { weekday: 'long' })}`, tone: 'later' };
  return { words: `due ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`, tone: 'later' };
}

/** Dated tickets first, soonest due first; the rest keep the tool's order. */
export function sortAssigned(items: AssignedItem[]): AssignedItem[] {
  const at = (a: AssignedItem) => (a.task.due ? dayStart(a.task.due) : undefined) ?? Infinity;
  return items.map((a, i) => ({ a, i })).sort((x, y) => (at(x.a) - at(y.a)) || (x.i - y.i)).map((x) => x.a);
}

/* ---------- to-dos and notes ---------- */

/**
 * The daemon keeps them (`todos.json`, crates/nekkod/src/todos.rs), so an
 * agent's reminder shows here and fires with the panel closed. The old
 * browser-storage lists are read once to bring them in.
 */
export type { Note, Todo, TodoBook as Notebook, TodoRepeat, TodoEvery } from '@nekko-agent/shared';

/** Where the panel kept them before the daemon did: read once, brought in, then removed. */
export const NOTEBOOK_KEY = 'nekko.nextUp.notebook.v1';

export function readNotebook(storage: Pick<Storage, 'getItem'> | undefined, strict = false): Notebook {
  try {
    const raw = JSON.parse(storage?.getItem(NOTEBOOK_KEY) ?? 'null') as Partial<Notebook> | null;
    if (strict && (!Array.isArray(raw?.todos) || !Array.isArray(raw?.notes) ||
      [...raw.todos, ...raw.notes].some((row) => !row || typeof row.id !== 'string' || !row.id || typeof row.text !== 'string' || !row.text.trim()))) {
      throw new Error('Could not read the older Next up lists. The original was kept.');
    }
    const todos = Array.isArray(raw?.todos) ? raw!.todos.filter((t): t is Todo => !!t && typeof t.id === 'string' && typeof t.text === 'string')
      .map((t) => ({ ...t, done: t.done === true, createdAt: Number(t.createdAt) || 0 })) : [];
    const notes = Array.isArray(raw?.notes) ? raw!.notes.filter((n): n is Note => !!n && typeof n.id === 'string' && typeof n.text === 'string')
      .map((n) => ({ id: n.id, text: n.text, createdAt: Number(n.createdAt) || 0, updatedAt: Number(n.updatedAt) || Number(n.createdAt) || 0 })) : [];
    return { rev: Number(raw?.rev) || 0, todos, notes };
  } catch {
    if (strict) throw new Error('Could not read the older Next up lists. The original was kept.');
    return { rev: 0, todos: [], notes: [] };
  }
}

export function writeNotebook(storage: Pick<Storage, 'setItem'> | undefined, book: Notebook): void {
  try { storage?.setItem(NOTEBOOK_KEY, JSON.stringify(book)); } catch { /* storage full or unavailable: the panel keeps working in memory */ }
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Levels of nesting, as the daemon keeps them (`MAX_DEPTH`). */
export const MAX_TODO_DEPTH = 3;

export interface TodoRow { todo: Todo; depth: number }

/** A to-do's sub-to-dos, all the way down. */
export function descendants(todos: Todo[], id: string): Set<string> {
  const out = new Set<string>();
  const frontier = [id];
  while (frontier.length) {
    const p = frontier.pop()!;
    for (const t of todos) if (t.parentId === p && !out.has(t.id)) { out.add(t.id); frontier.push(t.id); }
  }
  return out;
}

const topLevel = (todos: Todo[], t: Todo) => !t.parentId || !todos.some((p) => p.id === t.parentId);

/** The rows under `root` (or the top level), each followed by its own, in the order they are kept. */
function rowsOf(todos: Todo[], roots: Todo[], depth = 0, seen = new Set<string>()): TodoRow[] {
  const out: TodoRow[] = [];
  for (const t of roots) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({ todo: t, depth });
    out.push(...rowsOf(todos, todos.filter((c) => c.parentId === t.id), depth + 1, seen));
  }
  return out;
}

/**
 * The To-dos tab's rows: open to-dos in their order, each with its
 * sub-to-dos under it (done ones stay in place, struck through); then the
 * done ones, the newest done first, with theirs.
 */
export function todoRows(todos: Todo[]): { open: TodoRow[]; done: TodoRow[] } {
  const tops = todos.filter((t) => topLevel(todos, t));
  const done = tops.filter((t) => t.done).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  return { open: rowsOf(todos, tops.filter((t) => !t.done)), done: rowsOf(todos, done) };
}

/** Open to-dos in their order, sub-to-dos after their parent: what Next up's list and the brief read. */
export function sortTodos(todos: Todo[]): Todo[] {
  const { open, done } = todoRows(todos);
  return [...open, ...done].map((r) => r.todo);
}

function depthOf(todos: Todo[], id: string | undefined): number {
  let d = 0;
  const seen = new Set<string>();
  for (let at = todos.find((t) => t.id === id); at && !seen.has(at.id); at = todos.find((t) => t.id === at!.parentId)) { seen.add(at.id); d++; }
  return d;
}

function heightOf(todos: Todo[], id: string): number {
  const kids = todos.filter((t) => t.parentId === id);
  return 1 + Math.max(0, ...kids.map((k) => heightOf(todos, k.id)));
}

export type DropWhere = 'before' | 'after' | 'inside';

/** Whether `id` (with its sub-to-dos) can go `where` `target`: not into itself, and no deeper than three levels. */
export function canMoveTodo(todos: Todo[], id: string, target: string, where: DropWhere): boolean {
  if (id === target || descendants(todos, id).has(target)) return false;
  const t = todos.find((x) => x.id === target);
  if (!t) return false;
  const parentDepth = where === 'inside' ? depthOf(todos, target) : depthOf(todos, t.parentId);
  return parentDepth + heightOf(todos, id) <= MAX_TODO_DEPTH;
}

/**
 * Moves a to-do and its sub-to-dos before or after another (as its sibling)
 * or inside it (as its last sub-to-do). The list is unchanged when the move
 * cannot be made.
 */
export function moveTodo(todos: Todo[], id: string, target: string, where: DropWhere): Todo[] {
  if (!canMoveTodo(todos, id, target, where)) return todos;
  const block = new Set([id, ...descendants(todos, id)]);
  const moving = todos.filter((t) => block.has(t.id));
  const rest = todos.filter((t) => !block.has(t.id));
  const t = rest.find((x) => x.id === target)!;
  const parentId = where === 'inside' ? target : t.parentId;
  const head = { ...moving.find((m) => m.id === id)!, parentId };
  if (!parentId) delete head.parentId;
  const block2 = moving.map((m) => (m.id === id ? head : m));
  const under = descendants(rest, target);
  let at: number;
  if (where === 'before') at = rest.findIndex((x) => x.id === target);
  else {
    // After the target's own block (it and everything under it).
    let last = rest.findIndex((x) => x.id === target);
    rest.forEach((x, i) => { if (under.has(x.id)) last = Math.max(last, i); });
    at = last + 1;
  }
  return [...rest.slice(0, at), ...block2, ...rest.slice(at)];
}

const siblingsOf = (todos: Todo[], t: Todo) => todos.filter((x) => (x.parentId ?? null) === (t.parentId ?? null) && x.done === t.done);

/** Alt+Up / Alt+Down: one place among its siblings. */
export function shiftTodo(todos: Todo[], id: string, dir: -1 | 1): Todo[] {
  const t = todos.find((x) => x.id === id);
  if (!t) return todos;
  const sibs = siblingsOf(todos, t);
  const other = sibs[sibs.findIndex((x) => x.id === id) + dir];
  return other ? moveTodo(todos, id, other.id, dir < 0 ? 'before' : 'after') : todos;
}

/** Alt+Right: under the sibling above it, as its last sub-to-do. */
export function indentTodo(todos: Todo[], id: string): Todo[] {
  const t = todos.find((x) => x.id === id);
  if (!t) return todos;
  const sibs = siblingsOf(todos, t);
  const above = sibs[sibs.findIndex((x) => x.id === id) - 1];
  return above ? moveTodo(todos, id, above.id, 'inside') : todos;
}

/** Alt+Left: out of its parent, just after it. */
export function outdentTodo(todos: Todo[], id: string): Todo[] {
  const t = todos.find((x) => x.id === id);
  return t?.parentId ? moveTodo(todos, id, t.parentId, 'after') : todos;
}

/** Moves a note before or after another. */
export function moveNote(notes: Note[], id: string, target: string, where: 'before' | 'after'): Note[] {
  if (id === target) return notes;
  const note = notes.find((n) => n.id === id);
  if (!note) return notes;
  const rest = notes.filter((n) => n.id !== id);
  const at = rest.findIndex((n) => n.id === target);
  if (at < 0) return notes;
  const i = where === 'before' ? at : at + 1;
  return [...rest.slice(0, i), note, ...rest.slice(i)];
}

/** "every day", "every weekday", "every 2 weeks". */
export function repeatWords(r: TodoRepeat): string {
  if (r.every === 'weekday') return 'every weekday';
  const n = Math.max(1, Math.min(99, Math.round(r.interval || 1)));
  return n === 1 ? `every ${r.every}` : `every ${n} ${r.every}s`;
}

/** When a reminder is, short: "9:00", "tomorrow 9:00", "Mon 9:00", "21 Dec 9:00". */
export function reminderWords(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(new Date(now))) / DAY_MS);
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
}

/** `YYYY-MM-DD` for a date input, in local time. */
export function dayInput(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** `YYYY-MM-DDTHH:MM` for a datetime-local input, in local time. */
export function momentInput(at: number): string {
  const d = new Date(at);
  return `${dayInput(at)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/* ---------- the brief ---------- */

/** Where a link in the brief shifts the panel: a section of Next up, and the item in it. */
export interface BriefTarget { section: NextUpSection; id?: string }
export type BriefPart = string | { text: string; to: BriefTarget };
export interface Brief {
  greeting: string;
  /** The counts at the top; each one is a link to its section. */
  pills: Array<{ text: string; to: BriefTarget; tone: 'attention' | 'neutral' }>;
  paragraphs: BriefPart[][];
}

/** "42 minutes", "3 hours", "2 days": how long something has been so. */
export function waited(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** "today 17:40", "yesterday", "Wednesday", "12 Dec": when something happened. */
export function when(at: number, now = Date.now()): string {
  const d = new Date(at), n = new Date(now);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(n) - day(d)) / 86400000);
  if (days <= 0) return `today at ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'yesterday';
  if (days < 7) return `on ${d.toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `on ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

export function greeting(now = Date.now(), name?: string): string {
  const h = new Date(now).getHours();
  const part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}.` : `${part}.`;
}

/**
 * What a model-written brief is written from: what waits on you, what
 * stopped and what is assigned to you, a few of each, longest wait first.
 * No times (so it does not change every minute) and no to-dos or notes,
 * which stay on this computer.
 */
export function briefFacts(input: { needs: NeedsItem[]; unfinished: UnfinishedItem[]; assigned: AssignedItem[] }): string {
  const lines: string[] = [];
  const section = (head: string, total: number, rows: string[]) => {
    if (!total) return;
    lines.push(`${head} (${total}):`, ...rows.slice(0, 5).map((r) => `- ${r}`));
    if (total > 5) lines.push(`- and ${total - 5} more`);
  };
  section('Agents waiting on you, longest first', input.needs.length, input.needs.map((n) => `"${n.title}" needs ${ASKED[n.kind]}: ${n.ask}`));
  section('Chats that stopped before finishing', input.unfinished.length, input.unfinished.map((u) => `"${u.title}": ${u.why}`));
  section('Tickets assigned to you', input.assigned.length, input.assigned.map((a) => `${a.task.title} (${[sourceLabel(a.source), a.task.due && dueWords(a.task.due)?.words].filter(Boolean).join(', ')})`));
  return lines.join('\n');
}

const ASKED: Record<NeedsItem['kind'], string> = { question: 'an answer', approval: 'your approval', secret: 'a secret' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (items: string[]) => items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * The brief: three or four sentences naming what is waiting, written from the
 * same lists the Next up tab shows. Every name in it links to its row there.
 * Composed here, not by a model, so it costs nothing and never makes things up.
 */
export function composeBrief(input: { needs: NeedsItem[]; unfinished: UnfinishedItem[]; suggestions?: ReviewChat[]; assigned: AssignedItem[]; todos: Todo[]; now?: number; name?: string }): Brief {
  const now = input.now ?? Date.now();
  const { needs, unfinished, assigned } = input;
  const open = input.todos.filter((t) => !t.done);
  const pills: Brief['pills'] = [];
  if (needs.length) pills.push({ text: `${needs.length} waiting on you`, to: { section: 'needs' }, tone: 'attention' });
  if (unfinished.length) pills.push({ text: `${unfinished.length} unfinished`, to: { section: 'unfinished' }, tone: 'neutral' });
  if (input.suggestions?.length) pills.push({ text: plural(input.suggestions.length, 'suggestion'), to: { section: 'suggestions' }, tone: 'neutral' });
  const overdue = assigned.filter((a) => a.task.due && (daysUntil(a.task.due, now) ?? 0) < 0).length;
  if (overdue) pills.push({ text: `${overdue} overdue`, to: { section: 'assigned' }, tone: 'attention' });
  if (assigned.length) pills.push({ text: `${plural(assigned.length, 'ticket')} yours`, to: { section: 'assigned' }, tone: 'neutral' });
  if (open.length) pills.push({ text: `${plural(open.length, 'to-do')}`, to: { section: 'todos' }, tone: 'neutral' });

  const paragraphs: BriefPart[][] = [];
  if (needs.length) {
    const first = needs[0];
    const link = { text: first.title, to: { section: 'needs' as const, id: first.sessionId } };
    const p: BriefPart[] = [link, ` has been waiting ${waited(now - first.since)} for ${ASKED[first.kind]}: ${first.ask.replace(/\s+/g, ' ').slice(0, 160)}`];
    if (!/[.?!]$/.test(String(p[1]))) p.push('.');
    if (needs.length > 1) {
      p.push(' ');
      p.push({ text: needs.length === 2 ? 'One more agent' : `${needs.length - 1} more agents`, to: { section: 'needs' } });
      p.push(needs.length === 2 ? ' is waiting too.' : ' are waiting too.');
    } else {
      p.push(' Answer that and it carries on by itself.');
    }
    paragraphs.push(p);
  }
  const yours: BriefPart[] = [];
  if (assigned.length) {
    const sources = [...new Set(assigned.map((a) => sourceLabel(a.source)))];
    const first = assigned[0];
    yours.push('Yours: ', { text: first.task.title, to: { section: 'assigned', id: `${first.source}:${first.task.id}` } });
    const due = first.task.due && dueWords(first.task.due, now);
    yours.push(assigned.length > 1
      ? `${due ? `, ${due.words},` : ','} and ${plural(assigned.length - 1, 'more ticket')} in ${list(sources)}.`
      : ` in ${sources[0]}${due ? `, ${due.words}` : ''}.`);
  }
  if (open.length) {
    if (yours.length) yours.push(' ');
    yours.push(open.length === 1 ? 'On your list: ' : `${open.length} to-dos on your list, starting with `, { text: open[0].text, to: { section: 'todos', id: open[0].id } }, '.');
  }
  if (yours.length) paragraphs.push(yours);
  if (!paragraphs.length && !pills.length) paragraphs.push(['Nothing is waiting on you. Your agents are working or done, and your list is clear.']);
  return { greeting: greeting(now, input.name), pills, paragraphs };
}

/** The panel's count: what is waiting on you right now. The toolbar's badge shows it while the panel is closed. */
export function nextUpCount(pending: Record<string, PendingInput>, sessions: SessionSummary[]): number {
  return needsYou(pending, sessions).length;
}
