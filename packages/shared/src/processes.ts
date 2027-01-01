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
  /**
   * The memory it holds on its own: the private working set on Windows (Task
   * Manager's Memory column), the physical footprint on macOS, `RssAnon` on
   * Linux. Pages shared with other processes are not counted.
   */
  bytes: number;
  /** Percent of the whole machine, all cores together, as Task Manager shows it. */
  cpu: number;
  /** Percent of the GPU (Windows: of its busiest engine; macOS: of its time); absent when idle or unread. */
  gpu?: number;
  /** The command line, secrets redacted and cut short. */
  command?: string;
  /** The process its owner was started as (a chat's agent app, a model server). */
  root: boolean;
  /** The pid of the browser this process is part of, when it is one (its first process). */
  browser?: number;
  /** What build daemon it is, when it is one (crates/nekkod/src/builds.rs). */
  build?: BuildDaemon;
  /** Seconds a build daemon has been idle. */
  idleSecs?: number;
}

/** A build's long-lived helper: a Gradle or Kotlin daemon, an MSBuild node (#4243). */
export interface BuildDaemon {
  /** The toolchain it serves: `android`, `dotnet`, `bazel`. */
  family: string;
  /** `gradle`, `gradle-worker`, `kotlin`, `aapt2`, `adb`, `msbuild`, `roslyn`, `bazel`. */
  tool: string;
  /** `Gradle daemon 9.8.1`, `Kotlin compile daemon`. */
  label: string;
  /** Whether auto stop may end it (the adb server serves emulators and phones between builds). */
  stoppable: boolean;
}

/** What the Builds section calls each family. */
export const BUILD_FAMILY_LABELS: Record<string, string> = { android: 'Android', dotnet: '.NET', bazel: 'Bazel' };

/** What a family's line says on hover. */
export const BUILD_FAMILY_TITLES: Record<string, string> = {
  android: 'Gradle and Kotlin daemons, aapt2 and the adb server: Android builds, and Java or Kotlin projects that use Gradle',
  dotnet: 'MSBuild nodes and the C# compiler server',
  bazel: 'The Bazel server',
};

/** Auto stop's choices, in minutes (0 is never); unset is 15. */
export const BUILD_AUTO_STOP_CHOICES: ReadonlyArray<readonly [number, string]> = [[5, 'After 5 min'], [15, 'After 15 min'], [30, 'After 30 min'], [60, 'After 1 hour'], [0, 'Never']];
export const BUILD_AUTO_STOP_DEFAULT_MINUTES = 15;

/** A build daemon one of Nekko's groups started (or the service, when nothing names who). */
export interface RunningBuild extends Required<Omit<ProcessTotal, 'count'>> {
  pid: number;
  build: BuildDaemon;
  idleSecs?: number;
  /** The chat, terminal or connector it was started for (a Gradle daemon names the chat that built last). */
  owner?: ProcessOwner;
  command?: string;
}

/** Every build daemon Nekko's groups started, by family (in first-seen order), largest first within each. */
export function runningBuilds(view: ProcessesView): Array<{ family: string; builds: RunningBuild[] }> {
  const all: RunningBuild[] = [];
  const add = (p: ProcessRow, owner?: ProcessOwner) => {
    if (p.build) all.push({ pid: p.pid, build: p.build, idleSecs: p.idleSecs, owner, command: p.command, bytes: p.bytes, cpu: p.cpu, gpu: p.gpu ?? 0 });
  };
  for (const g of view.groups) for (const p of g.processes) add(p, g.owner);
  for (const p of view.service.processes) add(p);
  all.sort((a, b) => b.bytes - a.bytes);
  const families = new Map<string, RunningBuild[]>();
  for (const b of all) families.set(b.build.family, [...(families.get(b.build.family) ?? []), b]);
  return [...families].map(([family, builds]) => ({ family, builds }));
}

/** How long a build daemon has idled, as its row says it: `idle 12 min`, `idle 1 h 5 min`, or `in use` (busy in the last minute). */
export function buildIdleLabel(idleSecs: number | undefined): string {
  if (idleSecs == null) return '';
  const m = Math.floor(idleSecs / 60);
  if (m < 1) return 'in use';
  if (m < 60) return `idle ${m} min`;
  return `idle ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** Several processes counted together. */
export interface ProcessTotal {
  bytes: number;
  cpu: number;
  gpu?: number;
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

/** Several totals (or processes, each counting one) added up. */
export function sumTotals(parts: ReadonlyArray<{ bytes: number; cpu: number; gpu?: number; count?: number }>): Required<ProcessTotal> {
  return parts.reduce<Required<ProcessTotal>>((t, p) => ({ bytes: t.bytes + p.bytes, cpu: t.cpu + p.cpu, gpu: t.gpu + (p.gpu ?? 0), count: t.count + (p.count ?? 1) }), { bytes: 0, cpu: 0, gpu: 0, count: 0 });
}

/** What Nekko uses in all: the window, the service and every group. */
export function processesTotal(view: ProcessesView): Required<ProcessTotal> {
  return sumTotals([view.service, ...view.groups, ...(view.window ? [view.window] : [])]);
}

/** The app itself: the window, the service, terminals and connectors, without what agents and models run. */
export function appTotal(view: ProcessesView): Required<ProcessTotal> {
  return sumTotals([view.service, ...(view.window ? [view.window] : []), ...view.groups.filter((g) => g.owner.kind === 'terminal' || g.owner.kind === 'connector')]);
}

/** A chat's groups, keyed by its id (the Agents section and agent cards read this). */
export function chatGroups(view: ProcessesView): Map<string, ProcessGroup> {
  const out = new Map<string, ProcessGroup>();
  for (const g of view.groups) if (g.owner.kind === 'chat') out.set(g.owner.sessionId, g);
  return out;
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'fish', 'dash', 'pwsh', 'powershell', 'cmd', 'conhost', 'nu']);

/** A shell, which agents start by the handful and nobody needs one by one. */
export function isShell(name: string): boolean {
  return SHELLS.has(name.toLowerCase());
}

/** A browser by what it is: `Chromium (Playwright)`, `Chrome for Testing`, `Edge`, with `, headless` when it draws no window. */
export function browserName(root: Pick<ProcessRow, 'name' | 'command'>): string {
  const n = root.name.toLowerCase();
  const cmd = root.command ?? '';
  const base = /ms-playwright/i.test(cmd) ? 'Chromium (Playwright)'
    : /chrome[- ]for[- ]testing/i.test(cmd) ? 'Chrome for Testing'
    : n.includes('headless') ? 'Chrome'
    : n.startsWith('msedge') || n.startsWith('microsoft edge') ? 'Edge'
    : n.startsWith('firefox') ? 'Firefox'
    : n.startsWith('brave') ? 'Brave'
    : n.startsWith('chromium') ? 'Chromium'
    : 'Chrome';
  return /--headless\b/.test(cmd) || n.includes('headless') ? `${base}, headless` : base;
}

/** A browser one of Nekko's groups started: its first process and its helpers. */
export interface RunningBrowser extends Required<ProcessTotal> {
  /** Its first process; Stop ends it and everything under it. */
  pid: number;
  name: string;
  owner: ProcessOwner;
}

/** Every browser Nekko's groups started, largest first. */
export function runningBrowsers(view: ProcessesView): RunningBrowser[] {
  const out: RunningBrowser[] = [];
  for (const g of view.groups) {
    const by = new Map<number, ProcessRow[]>();
    for (const p of g.processes) if (p.browser != null) by.set(p.browser, [...(by.get(p.browser) ?? []), p]);
    for (const [pid, rows] of by) {
      const root = rows.find((r) => r.pid === pid) ?? rows[0];
      out.push({ pid, name: browserName(root), owner: g.owner, ...sumTotals(rows) });
    }
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

const runners = new Map([
  ['vitest', 'Vitest'], ['jest', 'Jest'], ['mocha', 'Mocha'], ['pytest', 'pytest'],
  ['xctest', 'XCTest'], ['playwright', 'Playwright'], ['cypress', 'Cypress'],
]);

/** Match the executable or runner entry point, never arbitrary shell text, paths in arguments or browser helpers. */
function harnessName(p: ProcessRow): string | undefined {
  if (p.browser != null || p.build) return;
  const name = p.name.toLowerCase().replace(/\.exe$/, '');
  const args = (p.command ?? '').match(/"[^"]*"|'[^']*'|\S+/g)?.slice(1).map((s) => s.replace(/^["']|["']$/g, '')) ?? [];
  if (/^python[\d.]*$/.test(name) && args[0] === '-m' && args[1] === 'pytest') return 'pytest';
  if (name === 'cargo' && args[0] === 'test') return 'Cargo test';
  if (name === 'go' && args[0] === 'test') return 'Go test';
  if (name === 'node' && args[0] === '--test') return 'Node test';
  const node = name === 'node' || name === 'bun';
  const entry = node ? args[0]?.split(/[\\/]/).pop()?.toLowerCase() : name;
  if (!entry) return;
  if (node && /(?:^|[-_.])(?:integration|sandbox|test-harness)\.[cm]?js$/.test(entry)) return 'Test harness';
  const runner = entry.replace(/\.[cm]?js$/, '');
  const action = args[node ? 1 : 0];
  if (runner === 'cli' && action === 'test' && /[\\/]playwright[\\/]/i.test(args[0])) return 'Playwright';
  if (runner === 'playwright' && action !== 'test') return;
  return runners.get(runner);
}

/** Like browsers, a second view of the same PIDs. Never include model servers or infer chat IDs. */
export function runningHarnesses(view: ProcessesView) {
  const out: Array<ProcessRow & { owner?: ProcessOwner }> = [];
  const add = (p: ProcessRow, owner?: ProcessOwner) => {
    const name = harnessName(p);
    if (name) out.push({ ...p, name, owner });
  };
  for (const p of view.service.processes) add(p);
  for (const g of view.groups) if (g.owner.kind !== 'model') for (const p of g.processes) add(p, g.owner);
  return out.sort((a, b) => b.bytes - a.bytes);
}

/** One line of an agent's processes, named for what it is. */
export interface ProcessLine extends Required<ProcessTotal> {
  key: string;
  /** `Claude Code`, `Nekko MCP server`, `Shells · 3`, `Chromium (Playwright)`, `esbuild`. */
  label: string;
  kind: 'app' | 'mcp' | 'shells' | 'browser' | 'build' | 'harness' | 'process';
  /** The one process Stop ends; absent where Stop does not apply (the agent app, shells together). */
  pid?: number;
  /** The command line, or the names counted together. */
  title?: string;
}

const isMcp = (p: ProcessRow) => /(^|[\s/\\-])mcp(\b|$)/i.test(p.command ?? '') || /mcp/i.test(p.name);
const isNekko = (p: ProcessRow) => /nekko/i.test(p.name) || /nekko/i.test(p.command ?? '');

/**
 * A chat's processes as lines: the agent app it runs in (with its launcher
 * shell), the MCP servers it started, its shells counted together, each
 * browser as one line, build daemons by what they are (`Gradle daemon
 * 9.8.1`, not `java`), then everything else one by one. The agent app
 * first, the rest largest first.
 */
export function processLines(group: ProcessGroup): ProcessLine[] {
  const app = group.app;
  const appWord = app?.split(/\s+/)[0]?.toLowerCase();
  const merged = new Map<string, { key: string; label: string; kind: ProcessLine['kind']; rows: ProcessRow[] }>();
  const add = (key: string, label: string, kind: ProcessLine['kind'], p: ProcessRow) => {
    const line = merged.get(key) ?? { key, label, kind, rows: [] };
    line.rows.push(p);
    merged.set(key, line);
  };
  for (const p of group.processes) {
    const name = p.name.toLowerCase();
    const harness = harnessName(p);
    if (app && (name === appWord || (p.root && isShell(p.name)))) add('app', app, 'app', p);
    else if (p.browser != null) add(`browser:${p.browser}`, '', 'browser', p);
    else if (p.build) add(`pid:${p.pid}`, p.build.label, 'build', p);
    else if (harness) add(`pid:${p.pid}`, harness, 'harness', p);
    else if (isMcp(p) || (isNekko(p) && !p.root)) add(isNekko(p) ? 'mcp:nekko' : `mcp:${p.pid}`, isNekko(p) ? 'Nekko MCP server' : `${p.name} MCP server`, 'mcp', p);
    else if (isShell(p.name)) add('shells', 'Shells', 'shells', p);
    else add(`pid:${p.pid}`, p.name, 'process', p);
  }
  const lines: ProcessLine[] = [...merged.values()].map(({ rows, ...line }) => {
    const total = sumTotals(rows);
    if (line.kind === 'browser') {
      const root = rows.find((r) => r.pid === rows[0].browser) ?? rows[0];
      return { ...line, ...total, label: browserName(root), pid: root.pid, title: root.command ?? root.name };
    }
    const one = rows.length === 1 ? rows[0] : undefined;
    return {
      ...line,
      ...total,
      label: line.kind === 'shells' || (line.kind === 'mcp' && rows.length > 1) ? `${line.label} · ${rows.length}` : line.label,
      pid: line.kind === 'app' || line.kind === 'shells' || !one ? undefined : one.pid,
      title: one ? one.command ?? one.name : rows.map((r) => r.name).join(', '),
    };
  });
  return lines.sort((a, b) => (a.kind === 'app' ? -1 : b.kind === 'app' ? 1 : b.bytes - a.bytes));
}

/** GPU as the monitors write it: `GPU 12%`, `GPU <1%`, or nothing when idle. */
export function formatProcessGpu(gpu: number | undefined): string {
  if (!(gpu && gpu > 0)) return '';
  return gpu < 1 ? 'GPU <1%' : `GPU ${Math.round(gpu)}%`;
}

/** CPU as the monitors write it: `CPU 12%`, `CPU 0.4%`, `CPU <0.1%`, or nothing when idle. */
export function formatProcessCpu(cpu: number): string {
  if (!(cpu > 0)) return '';
  if (cpu < 0.1) return 'CPU <0.1%';
  return `CPU ${cpu < 10 ? cpu.toFixed(1) : Math.round(cpu)}%`;
}
