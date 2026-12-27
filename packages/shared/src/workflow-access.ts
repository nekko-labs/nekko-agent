/**
 * What an unattended workflow run may do with tools.
 *
 * A workflow run has nobody watching it, so it can never wait on an approval
 * (an approval it would need is denied at once) and its tool access is set by
 * the workflow, not the chat defaults:
 *
 * - `none`: no tools at all; the step answers from its prompt alone.
 * - `read`: read, search and list files in the workspace, nothing else.
 * - `allowlist`: only the tools the step lists in `allowedTools`, in Claude
 *   Code's allowed-tools syntax (`Read`, `Grep`, `Bash(gh pr view:*)`). A
 *   shell call runs only when its parsed command matches a `Bash(...)` entry,
 *   whatever the chat mode; `gh` and `git` are further held to reads.
 * - `workspace` (the default, and what a workflow without the field gets):
 *   the normal tool set under the chat's mode, with approvals auto-denied.
 *
 * The daemon's port is crates/nekko-turn/src/workflow_access.rs; the shared
 * cases in crates/nekko-turn/tests/golden/workflow-access.json, checked by
 * workflow-access.golden.test.ts here and by the crate, keep the two the same.
 */

import { TOOL_CATEGORY_OF } from './tool-categories.js';

export type WorkflowToolAccess = 'none' | 'read' | 'allowlist' | 'workspace';

export const WORKFLOW_TOOL_ACCESS: ReadonlyArray<{ id: WorkflowToolAccess; label: string; hint: string }> = [
  { id: 'none', label: 'None', hint: 'No tools. Steps answer from their prompt and context only.' },
  { id: 'read', label: 'Read files', hint: 'Read, search and list files in the workspace. No writes, no commands.' },
  { id: 'allowlist', label: 'Allowlist', hint: 'Only the tools each step lists (Read, Grep, Bash(gh pr view:*)…). gh and git stay read-only.' },
  { id: 'workspace', label: 'Full workspace', hint: 'Every tool, under the default chat mode.' },
];

/** The file tools `read` access keeps. */
export const WORKFLOW_READ_TOOLS: readonly string[] = ['read_file', 'glob', 'grep', 'list_dir'];

/** Bookkeeping tools every run keeps: they touch nothing outside the run's chat. */
export const WORKFLOW_ALWAYS_TOOLS: readonly string[] = ['update_plan', 'set_chat_title'];

/** Claude Code tool names and the Nekko tool each one stands for. */
const CLAUDE_TOOL_NAMES: Readonly<Record<string, string>> = {
  Read: 'read_file',
  Write: 'write_file',
  Edit: 'edit_file',
  MultiEdit: 'edit_file',
  Glob: 'glob',
  Grep: 'grep',
  LS: 'list_dir',
  WebFetch: 'fetch_url',
  Bash: 'bash',
};

/** The reason an unattended run gives when it refuses a call. */
export function unattendedDenial(tool: string, reason: string): string {
  return `Denied: unattended automation run (${tool}: ${reason})`;
}

/**
 * Tools a run session turns off: every classified tool (TOOL_CATEGORY_OF) the
 * access does not keep, so a tool added there later is off under `none`,
 * `read` and `allowlist` until something lists it. `workspace` (or no setting)
 * turns nothing off. Under `allowlist` the step's `allowedTools` decide.
 */
export function workflowDisabledTools(access: WorkflowToolAccess | undefined, allowed?: readonly string[]): string[] {
  if (!access || access === 'workspace') return [];
  const names = Object.keys(TOOL_CATEGORY_OF);
  if (access === 'none') return names;
  return names.filter((name) => !workflowToolAllowed(access, name, allowed));
}

/** One parsed `allowedTools` entry. */
type AllowedEntry = { tool: string; bash?: { prefix: string[]; any: boolean } | null };

/**
 * Parse an allowed-tools entry: `Read`, `Bash`, `Bash(gh:*)`, `Bash(gh pr view:*)`,
 * `Bash(gh pr view *)`, `Bash(npm test)`, or an MCP tool name. Unknown names
 * yield null and allow nothing.
 */
function parseAllowed(entry: string): AllowedEntry | null {
  const text = entry.trim();
  const m = /^([A-Za-z_][\w-]*)(?:\((.*)\))?$/s.exec(text);
  if (!m) return null;
  const [, name, inner] = m;
  if (name.startsWith('mcp__')) return inner === undefined ? { tool: name } : null;
  const tool = CLAUDE_TOOL_NAMES[name];
  if (!tool) return null;
  if (tool !== 'bash') return inner === undefined ? { tool } : null;
  if (inner === undefined) return { tool, bash: null };
  let spec = inner.trim();
  let any = false;
  if (spec.endsWith(':*')) {
    spec = spec.slice(0, -2);
    any = true;
  } else if (spec === '*') {
    return { tool, bash: null };
  } else if (spec.endsWith(' *')) {
    spec = spec.slice(0, -2);
    any = true;
  }
  const prefix = tokenizeCommand(spec);
  if (!prefix || prefix.length === 0) return null;
  return { tool, bash: { prefix, any } };
}

/** The Nekko tools an allowlist offers. */
export function allowlistTools(allowed: readonly string[] | undefined): string[] {
  const out = new Set<string>();
  for (const entry of allowed ?? []) {
    const p = parseAllowed(entry);
    if (!p) continue;
    out.add(p.tool);
    // A background process runs a command too; the same Bash entries govern it.
    if (p.tool === 'bash') out.add('start_process');
  }
  return [...out];
}

/** Whether `access` offers this tool at all. */
export function workflowToolAllowed(access: WorkflowToolAccess | undefined, name: string, allowed?: readonly string[]): boolean {
  if (WORKFLOW_ALWAYS_TOOLS.includes(name)) return true;
  switch (access ?? 'workspace') {
    case 'workspace': return true;
    case 'none': return false;
    case 'read': return WORKFLOW_READ_TOOLS.includes(name);
    case 'allowlist': {
      const tools = allowlistTools(allowed);
      return tools.includes(name) || ((name === 'read_process' || name === 'kill_process') && tools.includes('start_process'));
    }
  }
  return false;
}

/**
 * Split a command line into words, or null when it is anything but one plain
 * command: chaining (`&&`, `||`, `;`, `|`, `&`), substitution (backticks,
 * `$(…)`, any `$` expansion), redirection (`<`, `>`), subshells, newlines and
 * unbalanced quotes never parse, even inside quotes, so a match can't be
 * smuggled past the check.
 */
export function tokenizeCommand(command: string): string[] | null {
  if (/[;&|<>`$\n\r()\\]/.test(command)) return null;
  const words: string[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (inWord) words.push(cur);
      cur = '';
      inWord = false;
      continue;
    }
    cur += ch;
    inWord = true;
  }
  if (quote) return null;
  if (inWord) words.push(cur);
  return words;
}

/**
 * An unquoted wildcard or `{a,b}` the shell could turn into an option that is
 * not in the command as written.
 */
function gluesOptions(command: string): boolean {
  let quote: string | null = null;
  let word = '';
  let brace = false;
  const chars = [...command];
  for (const [i, ch] of chars.entries()) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ' ' || ch === '\t') {
      word = '';
      brace = false;
    } else if ('*?['.includes(ch) && (word === '' || word.startsWith('-'))) {
      return true;
    } else if (brace && (ch === ',' || (ch === '.' && chars[i + 1] === '.'))) {
      return true;
    } else {
      brace ||= ch === '{';
      word += ch;
    }
  }
  return false;
}

/**
 * The command split at every blank, quotes dropped. `cmd.exe` does not group
 * words with `'`, so an option may hide in one.
 */
function plainPieces(command: string): string[] {
  return command.replace(/["']/g, '').split(/[ \t]/).filter(Boolean);
}

const GIT_REFUSED = ['--output', '--upload-pack', '--exec', '--receive-pack', '--ext-diff', '--textconv'];

/**
 * An option that writes a file or runs a program, shortened or not (git
 * accepts any clear beginning of a name). `--text` is an option of its own.
 */
function gitOptionViolation(words: readonly string[]): boolean {
  return words.some((w) => {
    const name = w.split('=')[0];
    return name.length > 2 && name !== '--text' && GIT_REFUSED.some((r) => name.startsWith(r) || r.startsWith(name));
  });
}

/** A remote's name or a refspec, not an address: no scheme, no `host:path`, no path on this computer. */
function fetchesFromRemote(word: string): boolean {
  if (word.includes('::') || word.includes('://') || word.includes('@') || /^[./~]/.test(word)) return false;
  const colon = word.indexOf(':');
  return colon < 0 || /^(refs\/|pull\/|$)/.test(word.slice(0, colon).replace(/^\++/, ''));
}

/** A jq filter that names the environment. */
function readsEnvironment(filter: string): boolean {
  return filter.split(/[^A-Za-z0-9_.]/).some((w) => /^(env|ENV)(\.|$)/.test(w));
}

/** `HOST/OWNER/REPO` or an address, for a host that is not github.com. */
function otherHost(repo: string): boolean {
  const scheme = repo.indexOf('://');
  if (scheme < 0 && !repo.includes('@') && repo.split('/').length <= 2) return false;
  return !(scheme < 0 ? repo : repo.slice(scheme + 3)).startsWith('github.com/');
}

/**
 * For `gh pr view|diff|checks`, `gh repo view` and `gh api`: another host, an
 * environment read or, for `api`, an option not known to only read.
 */
function ghOptionViolation(words: readonly string[]): string | null {
  const HOST = 'gh may only read from github.com';
  const OPTION = 'gh option not allowed';
  const api = words[1] === 'api';
  const repoView = words[1] === 'repo';
  let i = api ? 2 : 3;
  while (i < words.length) {
    const w = words[i++];
    let name: string;
    let attached: string | undefined;
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      name = eq < 0 ? w.slice(2) : w.slice(2, eq);
      attached = eq < 0 ? undefined : w.slice(eq + 1);
    } else if (w.length > 1 && w.startsWith('-')) {
      // A cluster: letters without a value, then maybe one with it.
      const [c, ...rest] = [...w.slice(1).replace(api ? /^i+/ : /^[cw]+/, '')];
      if (c === undefined) continue;
      name = c;
      attached = rest.join('').replace(/^=/, '') || undefined;
    } else {
      if (api ? w.includes('://') : (repoView || w.includes('://')) && otherHost(w)) return HOST;
      continue;
    }
    if (api && ['include', 'paginate', 'slurp', 'silent'].includes(name) && attached === undefined) continue;
    const value = attached ?? words[i] ?? '';
    if ((name === 'q' || name === 'jq') && readsEnvironment(value)) return OPTION;
    if (!api) {
      if ((name === 'R' || name === 'repo') && otherHost(value)) return HOST;
      continue;
    }
    const reads = ['q', 'jq', 't', 'template', 'cache', 'p', 'preview'].includes(name)
      // Any other method was refused before.
      || ((name === 'X' || name === 'method') && value.toLowerCase() === 'get')
      || ((name === 'H' || name === 'header') && value.toLowerCase().startsWith('accept:'));
    if (!reads) return OPTION;
    if (attached === undefined) i++;
  }
  return null;
}

const GIT_READ = new Set(['diff', 'log', 'show', 'status', 'rev-parse', 'fetch']);

/** Why a `gh` or `git` command is not a read, or null when it is one (or is neither). */
export function readOnlyViolation(words: readonly string[]): string | null {
  const bin = words[0]?.split('/').pop();
  if (bin === 'gh') {
    const [, group, sub] = words;
    if (group === 'pr' && ['view', 'diff', 'checks'].includes(sub ?? '')) return ghOptionViolation(words);
    if (group === 'repo' && sub === 'view') return ghOptionViolation(words);
    if (group === 'api') {
      for (let i = 2; i < words.length; i++) {
        const w = words[i];
        const method = w === '-X' || w === '--method' ? words[i + 1]
          : w.startsWith('--method=') ? w.slice(9)
          : w.startsWith('-X') && w.length > 2 ? w.slice(2)
          : undefined;
        if (method !== undefined && method.toUpperCase() !== 'GET') return 'gh api may only GET';
        if (['-f', '-F', '--field', '--raw-field', '--input'].includes(w) || /^(-f|-F).|^--(field|raw-field|input)=/.test(w)) return 'gh api may not send fields or input';
      }
      return ghOptionViolation(words);
    }
    return 'gh is limited to pr view|diff|checks, repo view and api GETs';
  }
  if (bin === 'git') {
    const sub = words[1];
    if (!sub || !GIT_READ.has(sub)) return 'git is limited to diff, log, show, status, rev-parse and fetch';
    if (gitOptionViolation(words)) return 'git option not allowed';
    // Git also takes an address where it expects a remote's name.
    if (sub === 'fetch' && !words.slice(2).filter((w) => !w.startsWith('-')).every(fetchesFromRemote)) return 'git may only fetch from a named remote';
    return null;
  }
  return null;
}

/** Whether a command line matches one of the `Bash(...)` entries and stays a read for gh/git. */
export function commandAllowed(command: string, allowed: readonly string[] | undefined): { ok: true } | { ok: false; reason: string } {
  const words = tokenizeCommand(command);
  if (!words || words.length === 0) return { ok: false, reason: 'only a single plain command can match the allowlist (no chaining, substitution or redirection)' };
  const violation = readOnlyViolation(words);
  if (violation) return { ok: false, reason: violation };
  const bin = words[0].split('/').pop();
  if (bin === 'gh' || bin === 'git') {
    if (gluesOptions(command)) return { ok: false, reason: 'gh and git may not use wildcards or braces that could add an option' };
    if (bin === 'git' && gitOptionViolation(plainPieces(command))) return { ok: false, reason: 'git option not allowed' };
  }
  for (const entry of allowed ?? []) {
    const p = parseAllowed(entry);
    if (!p || p.tool !== 'bash') continue;
    if (p.bash === null || p.bash === undefined) return { ok: true };
    const { prefix, any } = p.bash;
    if (words.length < prefix.length || (!any && words.length !== prefix.length)) continue;
    if (prefix.every((w, i) => words[i] === w)) return { ok: true };
  }
  return { ok: false, reason: 'command does not match the step\'s allowed tools' };
}

/** The workflow fields a run session carries. */
export interface WorkflowSessionPolicy {
  unattended?: boolean;
  workflowRunId?: string;
  toolAccess?: WorkflowToolAccess;
  allowedTools?: string[];
}

/**
 * How a tool call in a run session is to be handled, before it runs:
 * `allow` (the normal path: guardrails and approvals apply, and an approval
 * an unattended run would need is denied), `auto` (the allowlist names it: run
 * without asking), or `deny` with the reason the tool result gives.
 */
export type WorkflowToolDecision = { kind: 'allow' } | { kind: 'auto' } | { kind: 'deny'; reason: string };

export function workflowToolDecision(session: WorkflowSessionPolicy, call: { name: string; input?: unknown }): WorkflowToolDecision {
  const access = session.toolAccess;
  if (!access || access === 'workspace') return { kind: 'allow' };
  if (WORKFLOW_ALWAYS_TOOLS.includes(call.name)) return { kind: 'allow' };
  if (!workflowToolAllowed(access, call.name, session.allowedTools)) {
    const label = access === 'allowlist' ? 'not in the step\'s allowed tools' : `not available with ${access === 'none' ? 'no' : 'read-only'} tool access`;
    return { kind: 'deny', reason: unattendedDenial(call.name, label) };
  }
  if (access === 'read') return { kind: 'allow' };
  if (call.name === 'bash' || call.name === 'start_process') {
    const command = (call.input as { command?: unknown } | undefined)?.command;
    const verdict = commandAllowed(typeof command === 'string' ? command : '', session.allowedTools);
    return verdict.ok ? { kind: 'auto' } : { kind: 'deny', reason: unattendedDenial(call.name, verdict.reason) };
  }
  return { kind: 'auto' };
}
