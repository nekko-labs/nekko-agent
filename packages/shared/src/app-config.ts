/**
 * Writing Nekko's entries into another app's own config file (spec
 * `spec/agents/agent-apps.md`, #3774). The daemon does the reading, the diff,
 * the backup and the write (`crates/nekko-appconfig`); these are the shapes it
 * sends. A plan is shown before anything is written, and the key a config
 * would hold is masked in it.
 */

/** What an app's config writer can do. OpenClaw's actions come first (#3774); other apps follow (#3775). */
export type AppConfigAction = 'use-nekko' | 'enable-gateway' | `undo:${'use-nekko' | 'enable-gateway'}`;

export interface AppConfigDiffLine {
  t: 'ctx' | 'add' | 'del';
  s: string;
}

export interface AppConfigHunk {
  oldStart: number;
  newStart: number;
  lines: AppConfigDiffLine[];
}

export interface AppConfigPlan {
  app: string;
  label: string;
  action: AppConfigAction;
  undo: boolean;
  /** The config file that would change. */
  file: string;
  exists: boolean;
  /** False when the file already says what Nekko would write. */
  changed: boolean;
  /** Plain sentences: what changes, and what does not. */
  summary: string[];
  /** Things to know before writing, such as "the Model Server is not running". */
  notes?: string[];
  /** A copy of the file is made beside it first. */
  backup: boolean;
  diff: { added: number; removed: number; hunks: AppConfigHunk[] };
  /** Pass it back to apply so only the reviewed change is written. */
  fingerprint: string;
}

export interface AppConfigApplied {
  ok: true;
  changed: boolean;
  file: string;
  /** The copy made first, absent when the file did not exist. */
  backup: string | null;
}

/** What Nekko knows about OpenClaw's config. A gateway token is never read. */
export interface OpenClawFacts {
  /** Nekko's `models.providers.nekko` is in the file. */
  providerPresent: boolean;
  providerBaseUrl: string | null;
  defaultModel: string | null;
  gatewayPort: number;
  /** `gateway.http.endpoints.chatCompletions.enabled`. */
  chatCompletionsEnabled: boolean;
  gatewayAuthMode: string | null;
}

export interface AppConfigStatus {
  app: string;
  label: string;
  file: string;
  exists: boolean;
  actions: string[];
  facts?: OpenClawFacts;
  /** The file did not read or parse: Nekko left it alone, and says why. */
  error?: string;
  /** Each action Nekko has applied and not undone. */
  applied: Record<string, { at: string; backup: string | null; file: string }>;
  modelServer: { running: boolean; models: number };
}

/** The Model Server section's options for `use-nekko`. */
export interface UseNekkoOptions {
  makeDefault?: boolean;
  defaultModel?: string;
}
