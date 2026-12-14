/**
 * Agent apps: the coding-agent apps people already use, and how Nekko works
 * with each one (spec: `spec/agents/agent-apps.md`, decision 0132, #3773).
 *
 * This is data only. Every surface reads it: the Agent apps page (detect,
 * install, open in a terminal, point at Nekko's models, #3775), the ACP
 * integration that runs an app inside a Nekko chat (#3776), and the OpenClaw
 * connection in both directions (#3774).
 *
 * Nekko never bundles or redistributes these apps. It drives the copy the user
 * installed, with the user's own sign-in, one message at a time. Facts below were
 * read from each app's docs on 2026-12-01; `unverified` lists what was not.
 */

export type AgentAppId =
  | 'claude-code'
  | 'codex'
  | 'openclaw'
  | 'opencode'
  | 'hermes'
  | 'droid'
  | 'pi'
  | 'oh-my-pi'
  | 'cline'
  | 'copilot'
  | 'dsh'
  | 'qwen-code'
  | 'antigravity'
  | 'terminal';

/** The wire format an app speaks when it calls a model server. */
export type ModelApi = 'openai-chat' | 'openai-responses' | 'anthropic-messages';

/** How Nekko runs the app inside a chat. */
export type AgentAppChat =
  /** The existing Claude Code harness (`claude -p` stream-json). */
  | { kind: 'claude-code' }
  /** ACP over stdio. `command` is argv; `adapter` names a separate package when the app has no native ACP. */
  | { kind: 'acp'; command: readonly string[]; adapter?: { package: string; license: string } }
  /** Terminal only: no structured mode Nekko can drive. */
  | { kind: 'none' };

/** How the app can be pointed at Nekko's Model Server. */
export type AgentAppModels =
  | {
      kind: 'config-file';
      api: ModelApi;
      /** Path with `~` for the home folder; `$VAR` for an env-overridable root. */
      path: string;
      format: 'json' | 'json5' | 'jsonc' | 'yaml' | 'toml';
      /** Where in the file the provider entry goes, for the UI and the writer. */
      key: string;
    }
  | { kind: 'env'; api: ModelApi; vars: Readonly<Record<string, string>> }
  | { kind: 'none' };

/** The app can serve models (or itself, as an agent) to other apps, Nekko included. */
export interface AgentAppServes {
  /** OpenAI-compatible base URL on this machine, with its default port. */
  baseUrl: string;
  api: ModelApi;
  /** What the `model` field names: an agent, not a raw model, for OpenClaw. */
  defaultModel: string;
  /** How the user turns it on, in plain words. */
  enable: string;
}

export interface AgentAppInstall {
  /** One-liner for Windows PowerShell. */
  windows?: string;
  /** One-liner for macOS and Linux shells. */
  unix?: string;
  /** Cross-platform npm (or bun) command, when there is one. */
  npm?: string;
}

export interface AgentAppDef {
  id: AgentAppId;
  name: string;
  vendor: string;
  /** Executable name looked up on PATH. Empty for the plain terminal. */
  bin: string;
  homepage: string;
  /** SPDX id, or `proprietary`. */
  license: string;
  install: AgentAppInstall;
  /** Arguments that print the version without side effects. */
  versionArgs: readonly string[];
  chat: AgentAppChat;
  models: AgentAppModels;
  serves?: AgentAppServes;
  /** Platforms the vendor supports. Absent means all three. */
  platforms?: readonly ('win32' | 'darwin' | 'linux')[];
  /** The vendor calls it a preview, or its ACP mode is not documented well enough to rely on. */
  preview?: boolean;
  /** Icon in `public/providers/<mark>.svg` (Lobe Icons); absent uses the generic agent mark. */
  mark?: string;
  /** Facts we could not confirm from the vendor's docs on the date above. */
  unverified?: readonly string[];
  /**
   * The app is how a consumer subscription runs in Nekko (Google AI Pro/Ultra
   * through Antigravity CLI): the model picker lists it, under this name, as
   * it lists a Claude plan. Other agent apps are not models and stay out of it.
   */
  plan?: string;
}

/** What the daemon found on this computer for one app (`agentapps:metadata`). */
export interface AgentAppDetection {
  id: string;
  installed: boolean;
  /** Where the binary is. */
  path?: string;
  /** Whether this installation can run a chat, including any adapter requirement. */
  chat?: boolean;
  /** From package metadata only. */
  version?: string | null;
}

export const AGENT_APPS: readonly AgentAppDef[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    vendor: 'Anthropic',
    bin: 'claude',
    homepage: 'https://claude.com/product/claude-code',
    license: 'proprietary',
    install: {
      windows: 'irm https://claude.ai/install.ps1 | iex',
      unix: 'curl -fsSL https://claude.ai/install.sh | bash',
    },
    versionArgs: ['--version'],
    chat: { kind: 'claude-code' },
    models: {
      kind: 'env',
      api: 'anthropic-messages',
      vars: { ANTHROPIC_BASE_URL: '{baseUrlRoot}', ANTHROPIC_AUTH_TOKEN: '{apiKey}', ANTHROPIC_MODEL: '{model}' },
    },
    mark: 'claude',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    vendor: 'OpenAI',
    bin: 'codex',
    homepage: 'https://developers.openai.com/codex/cli',
    license: 'Apache-2.0',
    install: { npm: 'npm i -g @openai/codex' },
    versionArgs: ['--version'],
    chat: {
      kind: 'acp',
      command: ['npx', '-y', '@agentclientprotocol/codex-acp'],
      adapter: { package: '@agentclientprotocol/codex-acp', license: 'Apache-2.0' },
    },
    models: {
      kind: 'config-file',
      api: 'openai-responses',
      path: '~/.codex/config.toml',
      format: 'toml',
      key: 'model_providers.nekko',
    },
    mark: 'codex',
    unverified: ['codex-acp install command', 'a provider with no key (Nekko writes neither env_key nor a token)', 'the Windows config path (CODEX_HOME defaults to ~/.codex)'],
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    vendor: 'OpenClaw',
    bin: 'openclaw',
    homepage: 'https://openclaw.ai',
    license: 'MIT',
    install: {
      unix: 'curl -fsSL https://openclaw.ai/install.sh | bash',
      npm: 'npm i -g openclaw@latest',
    },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['openclaw', 'acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.openclaw/openclaw.json',
      format: 'json5',
      key: 'models.providers.nekko',
    },
    serves: {
      baseUrl: 'http://127.0.0.1:18789/v1',
      api: 'openai-chat',
      defaultModel: 'openclaw/default',
      enable: 'Set gateway.http.endpoints.chatCompletions.enabled to true in ~/.openclaw/openclaw.json and use the gateway token as the key.',
    },
    mark: 'openclaw',
    unverified: ['Windows PowerShell installer URL (npm is shown instead)'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    vendor: 'Anomaly',
    bin: 'opencode',
    homepage: 'https://opencode.ai',
    license: 'MIT',
    install: { unix: 'curl -fsSL https://opencode.ai/install | bash', npm: 'npm i -g opencode-ai' },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['opencode', 'acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.config/opencode/opencode.json',
      format: 'jsonc',
      key: 'provider.nekko',
    },
    mark: 'opencode',
    unverified: ['npm package name (the curl script installs V2)', 'config schema differs between OpenCode V1 and V2: Nekko writes V1 and refuses a V2 config', 'a command that tells V1 from V2', 'the Windows config path'],
  },
  {
    id: 'hermes',
    name: 'Hermes Agent',
    vendor: 'Nous Research',
    bin: 'hermes',
    homepage: 'https://hermes-agent.nousresearch.com',
    license: 'MIT',
    install: {
      windows: 'iex (irm https://hermes-agent.nousresearch.com/install.ps1)',
      unix: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
    },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['hermes', 'acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.hermes/config.yaml',
      format: 'yaml',
      key: 'model',
    },
    serves: {
      baseUrl: 'http://127.0.0.1:8642/v1',
      api: 'openai-chat',
      defaultModel: 'hermes',
      enable: 'Set API_SERVER_ENABLED=true and API_SERVER_KEY for Hermes, then use that key here.',
    },
    mark: 'hermes',
    unverified: ['hermes acp needs the optional acp extra installed'],
  },
  {
    id: 'droid',
    name: 'Droid',
    vendor: 'Factory',
    bin: 'droid',
    homepage: 'https://factory.ai',
    license: 'proprietary',
    install: { unix: 'curl -fsSL https://app.factory.ai/cli | sh' },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['droid', 'exec', '--output-format', 'acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.factory/settings.json',
      format: 'json',
      key: 'customModels[]',
    },
    preview: true,
    unverified: ['Windows install', 'ACP mode beyond the launch flag', 'license', 'how a custom model becomes the default (Nekko adds the models and leaves the default alone)'],
  },
  {
    id: 'pi',
    name: 'Pi',
    vendor: 'Earendil',
    bin: 'pi',
    homepage: 'https://pi.dev',
    license: 'MIT',
    install: { npm: 'npm i -g @earendil-works/pi-coding-agent' },
    versionArgs: ['--version'],
    chat: {
      kind: 'acp',
      command: ['npx', '-y', 'pi-acp'],
      adapter: { package: 'pi-acp', license: 'MIT' },
    },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.pi/agent/models.json',
      format: 'json',
      key: 'providers.nekko',
    },
    mark: 'pi',
  },
  {
    id: 'oh-my-pi',
    name: 'Oh My Pi',
    vendor: 'can1357',
    bin: 'omp',
    homepage: 'https://omp.sh',
    license: 'MIT',
    install: {
      unix: 'curl -fsSL https://omp.sh/install | sh',
      npm: 'bun i -g @oh-my-pi/pi-coding-agent',
    },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['omp', 'acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.omp/agent/models.yml',
      format: 'yaml',
      key: 'providers.nekko',
    },
  },
  {
    id: 'cline',
    name: 'Cline',
    vendor: 'Cline',
    bin: 'cline',
    homepage: 'https://cline.bot',
    license: 'Apache-2.0',
    install: { npm: 'npm i -g cline' },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['cline', '--acp'] },
    models: { kind: 'none' },
    mark: 'cline',
    unverified: ['provider id and providers.json schema for a custom OpenAI-compatible endpoint (`cline auth -p <id> -k <key> -m <model> -b <url>` sets one, but the id for OpenAI-compatible is not documented)'],
  },
  {
    id: 'copilot',
    name: 'Copilot CLI',
    vendor: 'GitHub',
    bin: 'copilot',
    homepage: 'https://github.com/features/copilot/cli',
    license: 'proprietary',
    install: {
      windows: 'winget install GitHub.Copilot',
      unix: 'curl -fsSL https://gh.io/copilot-install | bash',
      npm: 'npm i -g @github/copilot',
    },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['copilot', '--acp'] },
    models: {
      kind: 'env',
      api: 'openai-chat',
      // Only the two variables GitHub's docs name. The model is picked inside Copilot with /model.
      vars: {
        COPILOT_PROVIDER_BASE_URL: '{baseUrl}',
        COPILOT_PROVIDER_API_KEY: '{apiKey}',
      },
    },
    preview: true,
    mark: 'copilot',
    unverified: ['COPILOT_PROVIDER_TYPE and a model variable (GitHub documents providers.json for BYOK; the COPILOT_PROVIDER_* variables apply only when it declares none)'],
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    vendor: 'DeepSeek',
    bin: 'dsh',
    homepage: 'https://github.com/deepseek-ai/deepseek-harness',
    license: 'MIT',
    install: { npm: 'npm i -g @deepseek-ai/dsh' },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['dsh', 'acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '$DSH_HOME/profiles/default/cordis.patch.yml',
      format: 'yaml',
      key: 'llm-pi-ai.config.providers.nekko',
    },
    preview: true,
    unverified: ['native Windows support', 'default DSH_HOME (~/.dsh, %USERPROFILE%\\.dsh implied on Windows)', 'cordis.patch.yml is a list of plugin entries (`- id: llm-pi-ai`), not a mapping, and `dsh web` uses a profile named web: no writer yet'],
  },
  {
    id: 'qwen-code',
    name: 'Qwen Code',
    vendor: 'Qwen',
    bin: 'qwen',
    homepage: 'https://github.com/QwenLM/qwen-code',
    license: 'Apache-2.0',
    install: { npm: 'npm i -g @qwen-code/qwen-code@latest' },
    versionArgs: ['--version'],
    chat: { kind: 'acp', command: ['qwen', '--acp'] },
    models: {
      kind: 'config-file',
      api: 'openai-chat',
      path: '~/.qwen/settings.json',
      format: 'json',
      key: 'modelProviders.nekko',
    },
    mark: 'qwen',
  },
  {
    id: 'antigravity',
    name: 'Antigravity CLI',
    vendor: 'Google',
    bin: 'agy',
    homepage: 'https://antigravity.google/docs/cli/',
    license: 'proprietary',
    install: {
      windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
      unix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    },
    versionArgs: ['--version'],
    // Google's terms allow the unmodified CLI behind a third-party UI over ACP; reusing its OAuth login is not allowed.
    // --disable-telemetry: Nekko chats are not shared with Google as usage data, whatever the account's toggle says.
    chat: { kind: 'acp', command: ['agy', 'acp', '--disable-telemetry'] },
    // GOOGLE_GEMINI_BASE_URL points it at a Gemini-API server, which the Model Server does not speak.
    models: { kind: 'none' },
    preview: true,
    mark: 'google',
    plan: 'Google AI plan',
    unverified: ['a real `agy acp` session (not installed on the machine this was written on)', '`--disable-telemetry` (on Google\'s ACP page, not in the CLI reference)', 'that an unsigned `agy acp` answers session/new with auth_required', 'a command that prints who is signed in', 'a config-folder variable for a second Google account'],
  },
  {
    id: 'terminal',
    name: 'Terminal',
    vendor: '',
    bin: '',
    homepage: '',
    license: '',
    install: {},
    versionArgs: [],
    chat: { kind: 'none' },
    models: { kind: 'none' },
  },
];

export function getAgentApp(id: string): AgentAppDef | undefined {
  return AGENT_APPS.find((app) => app.id === id);
}

/** The subscription an agent-app provider stands for in the model picker, if any. */
export function agentAppPlan(provider: { kind: string; acpAgent?: { appId: string } }): string | undefined {
  return provider.kind === 'acp-agent' ? getAgentApp(provider.acpAgent?.appId ?? '')?.plan : undefined;
}

/** Apps Nekko can run inside a chat over ACP. */
export function acpAgentApps(): AgentAppDef[] {
  return AGENT_APPS.filter((app) => app.chat.kind === 'acp');
}

/** One app as `acp:apps` reports it: whether it can run in a chat on this computer right now. */
export interface AcpAppStatus {
  id: AgentAppId;
  name: string;
  /** Its binary is on PATH (and `npx`, for an app run through an adapter). */
  installed: boolean;
  path: string | null;
  /** The vendor calls its ACP mode a preview. */
  preview: boolean;
  /** False: an unattended turn (scheduled task, watch, auto-continue) is refused unless the provider opts in. */
  unattended: boolean;
}

/** `acp:signIn`: whether the app is signed in; `signedIn` is null when it could not be asked (`message` says why). */
export interface AcpSignInStatus {
  installed: boolean;
  signedIn: boolean | null;
  message?: string;
}

/** The saved provider id for an app's chats: stable, so every surface that creates it agrees. */
export function acpProviderId(appId: string): string {
  return `acp-${appId}`;
}

/** The `acp-agent` provider that runs an app's chats. */
export function acpAgentProvider(app: { id: string; name: string }): import('./models.js').ProviderConfig {
  return {
    id: acpProviderId(app.id),
    kind: 'acp-agent',
    label: app.name,
    baseUrl: '',
    enabled: true,
    acpAgent: { appId: app.id },
  };
}

/** Apps that can serve models to Nekko (shown as provider presets). */
export function servingAgentApps(): AgentAppDef[] {
  return AGENT_APPS.filter((app) => app.serves);
}

/**
 * The install command to show on this platform, preferring the vendor's own
 * script over npm. Undefined when the vendor publishes nothing for it.
 */
export function agentAppInstallCommand(app: AgentAppDef, platform: string): string | undefined {
  if (app.platforms && !app.platforms.includes(platform as 'win32' | 'darwin' | 'linux')) return undefined;
  const native = /^win/i.test(platform) ? app.install.windows : app.install.unix;
  return native ?? app.install.npm;
}

/** The wire formats the Model Server serves: chat completions, plus Responses and Messages translated onto the same models. */
export const MODEL_SERVER_APIS: readonly ModelApi[] = ['openai-chat', 'openai-responses', 'anthropic-messages'];

/** Whether Nekko's Model Server can back this app, given the APIs it serves. */
export function modelServerCanBack(app: AgentAppDef, served: readonly ModelApi[] = MODEL_SERVER_APIS): boolean {
  return app.models.kind !== 'none' && served.includes(app.models.api);
}
