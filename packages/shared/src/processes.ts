/**
 * What Nekko is running and who started it (`processes:*`, issue #4008): the
 * app's window and service, and every process the daemon started, grouped by
 * the chat, terminal, model or connector it was started for. The daemon reads
 * them (crates/nekkod/src/processes.rs); these are the shapes and the wording
 * every surface shares.
 */

/** What a group of processes was started for. */
export type ProcessOwner =
  | { kind: 'chat'; sessionId: string }
  | { kind: 'terminal'; id: string; name: string }
  | { kind: 'model'; modelId: string }
  | { kind: 'connector'; id: string; name: string };

/** One process. */
export interface ProcessRow {
  pid: number;
  /** The executable without `.exe` (`esbuild`, `node`). */
  name: string;
  /** Resident memory (the working set on Windows). */
  bytes: number;
  /** Percent of the whole machine, all cores together, as Task Manager shows it. */
  cpu: number;
  /** The command line, secrets redacted and cut short. */
  command?: string;
  /** The process its owner was started as (a chat's agent app, a model server). */
  root: boolean;
}

/** Several processes counted together. */
export interface ProcessTotal {
  bytes: number;
  cpu: number;
  count: number;
}

export interface ProcessGroup extends ProcessTotal {
  owner: ProcessOwner;
  /** The agent app a chat runs in (`Claude Code`), when one is its root. */
  app?: string;
  /** Largest first. */
  processes: ProcessRow[];
}

export interface ProcessesView {
  /** The desktop window's processes; absent outside the desktop app. */
  window?: ProcessTotal;
  /** Nekko Agent Service (the daemon) and what it runs for nobody in particular. */
  service: ProcessTotal & { processes: ProcessRow[] };
  /** Largest first. */
  groups: ProcessGroup[];
}

/** `processes:list`'s answer. */
export interface ProcessesState {
  /** Epoch ms of the read. */
  at: number;
  view: ProcessesView;
}

/** What Nekko uses in all: the window, the service and every group. */
export function processesTotal(view: ProcessesView): ProcessTotal {
  const parts: ProcessTotal[] = [view.service, ...view.groups, ...(view.window ? [view.window] : [])];
  return parts.reduce((t, p) => ({ bytes: t.bytes + p.bytes, cpu: t.cpu + p.cpu, count: t.count + p.count }), { bytes: 0, cpu: 0, count: 0 });
}

/** A chat's groups, keyed by its id (the Agents section and agent cards read this). */
export function chatGroups(view: ProcessesView): Map<string, ProcessGroup> {
  const out = new Map<string, ProcessGroup>();
  for (const g of view.groups) if (g.owner.kind === 'chat') out.set(g.owner.sessionId, g);
  return out;
}

/** CPU as the monitors write it: `12%`, `0.4%`, `<0.1%`, or nothing when idle. */
export function formatProcessCpu(cpu: number): string {
  if (!(cpu > 0)) return '';
  if (cpu < 0.1) return '<0.1%';
  return cpu < 10 ? `${cpu.toFixed(1)}%` : `${Math.round(cpu)}%`;
}
