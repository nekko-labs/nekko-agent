import { msg } from '../texts.js';


/** Plain-language picker labels; tool identifiers and host descriptions stay intact. */
export const TOOL_LABELS: Readonly<Record<string, string>> = {
  read_file: 'Read a file',
  write_file: 'Write a file',
  edit_file: 'Edit a file',
  glob: 'Find files',
  grep: 'Search file contents',
  list_dir: 'List folder contents',
  bash: 'Run a command',
  start_process: 'Start a background process',
  read_process: 'Read process output',
  kill_process: 'Stop a background process',
  fetch_url: 'Read a web page',
  browser: 'Use the browser',
  capture: 'Capture the screen',
  generate_image: 'Make a picture',
  edit_image: 'Edit a picture',
  media_models: 'List picture models',
  generate_video: 'Make a clip',
  delegation_targets: 'Find available agent models',
  spawn_agent: 'Delegate to an agent',
  ask_user: 'Ask a question',
  request_secret: 'Ask for a secret',
  request_system_permission: 'Ask to control an app',
  report_experiment: 'Report an experiment',
  update_plan: 'Update the plan',
  report_artifact: 'Report an artifact',
  decide: 'Classify or score content',
  agent_watch: 'Schedule a follow-up',
  set_chat_title: 'Name this chat',
  complete_session: 'Archive this chat',
  remember: 'Remember something about you',
  recall_memory: 'Look up what I remember about you',
  search_chats: 'Search your other chats',
  read_chat: 'Read another chat',
  todos: 'Your to-dos and reminders',
  propose_automation: 'Draft an automation',
  validate_plugin: 'Check a plugin',
  simulator: 'Reserve a simulator',
};

function humanize(name: string): string {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_./:-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Unnamed tool';
}

export function toolPickerLabel(name: string): string {
  if (name.startsWith('mcp__')) {
    const [, server, ...tool] = name.split('__');
    return `${humanize(tool.join(' '))} (${humanize(server || 'MCP')})`;
  }
  return TOOL_LABELS[name] ?? humanize(name);
}

export function toolMatchesQuery(tool: { name: string; description: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [toolPickerLabel(tool.name), tool.name, tool.description].some((text) => text.toLowerCase().includes(q));
}

/** The groups of the Tools panel, in order, by what the tools are for. */
export type ToolGroupId = 'files' | 'run' | 'web' | 'media' | 'team' | 'memory';

interface ToolInfo {
  /** What it does, for a person. Without one the description written for the model is shown. */
  about: string;
  changes: boolean;
  online?: boolean;
  /** Approvals under Always ask: every time, or only when a run calls for it. */
  asks?: 'always';
}

/** The built-in tools in a person's words, and what each can touch. */
export const TOOL_INFO: Readonly<Record<string, ToolInfo>> = {
  read_file: { about: msg('Opens a file in this chat\'s folders and reads it.'), changes: false },
  write_file: { about: msg('Creates a file, or replaces one that is there.'), changes: true, asks: 'always' },
  edit_file: { about: msg('Changes part of a file and leaves the rest as it was.'), changes: true, asks: 'always' },
  glob: { about: msg('Finds files by name. Skips what your project ignores.'), changes: false },
  grep: { about: msg('Finds text inside files.'), changes: false },
  list_dir: { about: msg('Lists what is in a folder.'), changes: false },
  bash: { about: msg('Runs a command in the terminal of the computer this chat runs on.'), changes: true, asks: 'always' },
  start_process: { about: msg('Starts something that keeps running, such as a dev server, and returns at once.'), changes: true, asks: 'always' },
  read_process: { about: msg('Reads what a background process printed.'), changes: false },
  kill_process: { about: msg('Stops a background process the agent started.'), changes: true },
  fetch_url: { about: msg('Opens a public page and reads its text. It does not sign in.'), changes: false, online: true },
  browser: { about: msg('Opens pages in a separate, hidden browser, and can click and type there.'), changes: true, online: true },
  capture: { about: msg('Takes a picture of one app window.'), changes: false, asks: 'always' },
  delegation_targets: { about: msg('Lists the models it can hand work to. It starts nothing.'), changes: false },
  spawn_agent: { about: msg('Gives part of the work to a second agent and waits for its answer.'), changes: true, asks: 'always' },
};

const GROUP_OF: Readonly<Record<string, ToolGroupId>> = {
  read_file: 'files', write_file: 'files', edit_file: 'files', glob: 'files', grep: 'files', list_dir: 'files',
  bash: 'run', start_process: 'run', read_process: 'run', kill_process: 'run', simulator: 'run',
  fetch_url: 'web', browser: 'web', capture: 'web',
  generate_image: 'media', edit_image: 'media', media_models: 'media', generate_video: 'media',
  remember: 'memory', recall_memory: 'memory', search_chats: 'memory', read_chat: 'memory', todos: 'memory',
};

export const toolGroup = (name: string): ToolGroupId => GROUP_OF[name] ?? 'team';

/** The server and tool of an `mcp__<server>__<tool>` name. */
export function mcpToolParts(name: string): { server: string; tool: string } | null {
  if (!name.startsWith('mcp__')) return null;
  const [, server = '', ...tool] = name.split('__');
  return { server, tool: tool.join('__') };
}

/** A tool's own name in words, without the server it came from. */
export const toolOwnLabel = (name: string): string => { const mcp = mcpToolParts(name); return mcp ? humanize(mcp.tool) : toolPickerLabel(name); };
