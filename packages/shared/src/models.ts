/** Provider + model domain types. */

import type { ModelAvailability } from './model-availability.js';

export type ProviderKind =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'chatgpt'
  | 'ollama'
  | 'lmstudio'
  | 'vllm'
  /** The engine Nekko Agent runs itself (llama.cpp behind its own router). */
  | 'llamacpp'
  | 'openai-compat'
  /** Claude in Amazon Bedrock: the Messages API on the user's own Bedrock bearer token. */
  | 'bedrock'
  /** Claude on Google Cloud Vertex AI, on the user's own Google credentials. */
  | 'vertex'
  /** Claude in Microsoft Foundry, on the Foundry resource's key. */
  | 'foundry'
  /**
   * Claude Agent: the user's own installed Claude Code runs the chat, driven
   * headless by nekkod. No base URL and no key; sign-in happens in Claude Code.
   */
  | 'claude-code'
  /**
   * Another agent app (OpenCode, Hermes, Qwen Code, ...) runs the chat over ACP,
   * driven by nekkod. `acpAgent.appId` names it in the catalog (agent-apps.ts).
   * No base URL and no key; sign-in happens in the app.
   */
  | 'acp-agent';

/** A configured connection to a model server / provider. */
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  /** Base URL for the server. For cloud providers this defaults per-kind. */
  baseUrl: string;
  /** API key (cloud) or token (some local servers). Stored locally. */
  apiKey?: string;
  /** A connected computer's Model Server: its address is loopback, its requests leave this machine. */
  computerId?: string;
  /**
   * The paired computer's own id, when this machine is one of the pair. The
   * daemon's sync writes it so a picker can tell "another computer's Model
   * Server" from "this one, named for this machine", and hide the former.
   */
  ownComputerId?: string;
  /** Auth mode: 'apikey' is the default, 'subscription' pulls a fresh OAuth token. */
  auth?: 'apikey' | 'subscription';
  /** Vendor account id (decoded from ChatGPT id_token, or a stable account handle). */
  accountId?: string;
  /**
   * Anthropic workspace an organization-level API key bills to, sent as
   * `anthropic-workspace-id`. A key created inside a workspace needs none.
   */
  workspaceId?: string;
  /** Key into the host's token store. This is not the token itself. */
  tokenKey?: string;
  /** Whether this provider was auto-discovered on the local network. */
  discovered?: boolean;
  /** Free-text model id override, currently used by the ChatGPT provider. */
  customModelId?: string;
  /**
   * Claude Agent only. `account` names a second Claude Code login: nekkod runs
   * Claude Code with `CLAUDE_CONFIG_DIR=~/.claude-<account>` (see
   * `isClaudeAccountName`). Absent: the user's default Claude Code login.
   */
  claudeCode?: { authSource?: string; account?: string };
  /**
   * Agent app only (`acp-agent`): which catalog app runs the chat. The daemon
   * launches the app from its own table by this id, never from a command stored
   * here. `allowUnattended` opts this provider in to unattended turns (scheduled
   * tasks, watches) for an app whose policy row refuses them, such as Codex
   * signed in with an API key. `localModel` says the app runs on a model on
   * this computer or network (set on the Agent apps page): its chats are left
   * out of internet reachability checks and connection notices, as a Nekko
   * chat on a local model is, since Nekko cannot see which model an app uses.
   */
  acpAgent?: { appId: string; allowUnattended?: boolean; localModel?: boolean };
  /**
   * Claude Agent only, filled by `providers:list` and never saved: who the
   * Claude Code login is, from `claude auth status`. Absent until nekkod
   * has read it.
   */
  account?: ProviderAccount;
  /** Host-only assertion for a trusted managed llama.cpp endpoint. Never trust persisted input. */
  managedCachePrompt?: boolean;
  enabled: boolean;
}

/**
 * Who a Claude subscription login is. One email can have a personal plan and
 * an organization seat: each is its own login (its own Claude Code folder),
 * and `scope` says which this one is.
 */
export interface ProviderAccount {
  signedIn: boolean;
  email?: string;
  /** `personal`: the person's own plan (Pro, Max). `organization`: a Team or Enterprise seat. */
  scope?: 'personal' | 'organization';
  /** `Personal`, or the organization's name. */
  name?: string;
  /** `pro`, `max`, `team`, `enterprise`, or what a newer Claude Code prints. */
  plan?: string;
  orgId?: string;
}

/** Native effort options reported by this model's live provider catalog. */
export interface ModelEffort {
  /** API wire values, in provider order. Empty means explicitly unsupported. */
  levels: { effort: string; description?: string }[];
  /** Only present when the API publishes a default that is in levels. */
  default?: string;
}

/** A model exposed by a provider. */
export interface ModelInfo {
  id: string;
  providerId: string;
  /** Display name. */
  name: string;
  /** Context window in tokens, if known. */
  contextLength?: number;
  /** API-derived native effort options. Absent means unknown, not unsupported. */
  effort?: ModelEffort;
  /** Whether this model is currently loaded into memory (ollama/lmstudio/vllm). */
  loaded?: boolean;
  /** Approximate size on disk in bytes, if known. */
  sizeBytes?: number;
  /** VRAM currently used by this model while loaded, in bytes (ollama). */
  vramBytes?: number;
  /** Family / quantization hints. */
  details?: Record<string, string>;
  /**
   * What the model loads with when picked, as the server listed it (the Nekko
   * engine's saved load settings). `draftModelId` names the draft a base runs
   * with: a picker shows that pairing on the base's row and hides the draft's
   * own row, because a draft is only ever picked as a base's configuration.
   */
  config?: {
    contextTokens?: number;
    gpuLayers?: number;
    kvCacheDtype?: string;
    parallelSlots?: number;
    draftModelId?: string;
    speculative?: boolean;
  };
  /**
   * Real USD prices per million tokens, when the provider publishes them
   * (OpenRouter does). Preferred over the static MODEL_PRICING table because
   * they are the meter the bill actually runs on.
   */
  inputPricePerM?: number;
  outputPricePerM?: number;
  /**
   * What the provider already knows about whether this model can be run, for a
   * catalog that ships entries it can't always serve (a model gated behind a
   * bigger plan, one the vendor retired). Live usage limits are layered on top
   * by `resolveModelAvailability`; leave this unset and the model reads as ready.
   */
  availability?: ModelAvailability;
}

/**
 * Whether per-model load/unload is available for an LM Studio provider (driven
 * by its `lms` CLI). Unavailable for a remote server or when `lms` isn't
 * installed; `reason` is a UI-ready explanation for those cases.
 */
export interface LmsProbe {
  available: boolean;
  reason?: string;
}

/**
 * Local model-server kinds (on-device servers we can inspect and manage).
 * `openai-compat` is deliberately absent: the kind is dual-use (a localhost
 * server or a remote gateway), so it is grouped with the online/other
 * providers everywhere and genuinely-local behavior keys off the loopback URL
 * rather than the kind.
 */
export const LOCAL_PROVIDER_KINDS: ProviderKind[] = ['llamacpp', 'ollama', 'lmstudio', 'vllm'];

/** Whether a provider kind is an on-device local model server. */
export function isLocalProvider(kind: ProviderKind): boolean {
  return LOCAL_PROVIDER_KINDS.includes(kind);
}

/**
 * A provider's endpoint when it is one the app can call: a known kind on an
 * http(s) URL with no credentials in it. Null otherwise.
 */
export function providerEndpoint(provider: Pick<ProviderConfig, 'kind' | 'baseUrl'>): URL | null {
  if (!isLocalProvider(provider.kind) && !['anthropic', 'openai', 'openrouter', 'chatgpt', 'openai-compat'].includes(provider.kind)) return null;
  try {
    const url = new URL(provider.baseUrl);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/**
 * Whether a provider is a local model server on this machine: a local kind
 * (or openai-compat, a dual-use kind allowed by name) on a loopback address.
 * Offline chats and local-only workflows run only on these.
 */
export function offlineProviderAllowed(provider: Pick<ProviderConfig, 'kind' | 'baseUrl' | 'computerId'>): boolean {
  // Loopback here, but the requests go to another machine.
  if (provider.computerId) return false;
  const url = providerEndpoint(provider);
  return !!url && (isLocalProvider(provider.kind) || provider.kind === 'openai-compat') && (
    url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
  );
}

/**
 * Whether a provider runs a local model: a local kind wherever it listens, or
 * a connected computer's Model Server (`computerId`). A chat that never chose
 * a tool approach runs code mode on one (#4764). A generic OpenAI-compatible
 * server is not counted, even on loopback: it may be a proxy to a hosted model.
 * The daemon's twin is `runs_a_local_model` (crates/nekko-turn/src/providers.rs).
 */
export function isLocalModelProvider(provider: Pick<ProviderConfig, 'kind' | 'computerId'>): boolean {
  return isLocalProvider(provider.kind) || !!provider.computerId;
}

/**
 * Whether a cloud-only chat may run on a provider: anything that is not a
 * model server on this machine. A local kind is refused wherever it listens;
 * openai-compat is refused only on a loopback address.
 */
export function cloudProviderAllowed(provider: Pick<ProviderConfig, 'kind' | 'baseUrl'>): boolean {
  return !isLocalProvider(provider.kind) && !offlineProviderAllowed(provider);
}

/**
 * A single GPU's memory snapshot (megabytes). Utilization is 0-100 when known.
 */
export interface GpuDevice {
  name: string;
  memoryTotalMB: number;
  memoryUsedMB: number;
  memoryFreeMB: number;
  utilizationPct?: number;
  /** Core temperature in °C, when the probe reports one (nvidia-smi does). */
  temperatureC?: number;
}

/**
 * Where a GPU reading came from. `nvidia-smi` is the NVIDIA driver query (Windows
 * and Linux); `ioreg` is the macOS accelerator driver's own statistics, which
 * needs no admin rights (unlike `powermetrics`); `llama-server` is the engine's
 * own `--list-devices`, the fallback where the vendor tool is missing or fails
 * (old NVIDIA drivers, AMD and Intel GPUs). It reports no utilization.
 */
export type GpuSource = 'nvidia-smi' | 'ioreg' | 'llama-server' | 'none';

/**
 * Aggregate GPU/VRAM stats, surfaced in the Chat metrics bar and Agent board.
 * `source` records where the numbers came from so the UI can label them honestly;
 * totals are summed across all devices.
 */
export interface GpuStats {
  source: GpuSource;
  devices: GpuDevice[];
  totalMB: number;
  usedMB: number;
  freeMB: number;
  /**
   * The GPU shares one memory pool with the CPU (Apple Silicon), so `totalMB` is
   * system RAM rather than a dedicated card's VRAM. The UI labels the memory
   * meter differently when this is set, so nobody reads it as discrete VRAM.
   */
  unified?: boolean;
}

/** How the memory meter should name itself for a given GPU source. */
export function gpuMemoryLabel(stats: Pick<GpuStats, 'unified'> | null): string {
  return stats?.unified ? 'GPU memory' : 'VRAM';
}

/**
 * Reasoning ("thinking") model detection by id/name. Covers the common local and
 * cloud reasoning families (DeepSeek-R1, Qwen3, QwQ, Magistral, gpt-oss,
 * phi-4-reasoning, o1/o3/o4, Gemini thinking, …). Used to decide whether to offer
 * the per-chat thinking toggle. `gpt-?[5-9]` covers the whole reasoning
 * generation: GPT-5 through the GPT-6 picker ids.
 */
const THINKING_MODEL_RE =
  /(?:^|[-_/ .])(?:r1|reason|reasoning|qwq|qwen-?3|magistral|thinking|think|o1|o3|o4|gpt-?[5-9]|gpt-oss|deepseek-?r|phi-?4-reasoning|cogito|marco-o1|sky-t1|deephermes)/i;

export function modelSupportsThinking(model: { id: string; name?: string }): boolean {
  return THINKING_MODEL_RE.test(`${model.id} ${model.name ?? ''}`);
}

/**
 * The engine's canonical port.
 *
 * One constant rather than a convention, because three places must agree: the
 * engine's own settings default, the provider entry the host keeps pointing at
 * it, and the URL a user types into another tool.
 */
export const ENGINE_PORT_DEFAULT = 11500;

/** Default base URLs per provider kind. */
export const PROVIDER_DEFAULTS: Record<ProviderKind, { baseUrl: string; needsKey: boolean; label: string }> = {
  anthropic: { baseUrl: 'https://api.anthropic.com', needsKey: true, label: 'Claude API' },
  openai: { baseUrl: 'https://api.openai.com/v1', needsKey: true, label: 'OpenAI' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', needsKey: true, label: 'OpenRouter' },
  chatgpt: { baseUrl: 'https://chatgpt.com/backend-api', needsKey: false, label: 'ChatGPT (subscription)' },
  ollama: { baseUrl: 'http://localhost:11434', needsKey: false, label: 'Ollama' },
  lmstudio: { baseUrl: 'http://localhost:1234/v1', needsKey: false, label: 'LM Studio' },
  vllm: { baseUrl: 'http://localhost:8000/v1', needsKey: false, label: 'vLLM' },
  llamacpp: { baseUrl: `http://127.0.0.1:${ENGINE_PORT_DEFAULT}/v1`, needsKey: false, label: 'Nekko Agent engine' },
  'openai-compat': { baseUrl: 'http://localhost:8080/v1', needsKey: false, label: 'OpenAI-compatible' },
  // The region is part of the host: edit it to match the Bedrock region you use.
  bedrock: { baseUrl: 'https://bedrock-mantle.us-east-1.api.aws/anthropic', needsKey: true, label: 'Claude in Amazon Bedrock' },
  // Replace YOUR_PROJECT; `global` is the recommended location. The token comes from
  // the user's own Google Application Default Credentials, so there is no key.
  vertex: { baseUrl: 'https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT/locations/global', needsKey: false, label: 'Claude on Vertex AI' },
  // Replace YOUR_RESOURCE with the Foundry resource name.
  foundry: { baseUrl: 'https://YOUR_RESOURCE.services.ai.azure.com/anthropic', needsKey: true, label: 'Claude in Microsoft Foundry' },
  'claude-code': { baseUrl: '', needsKey: false, label: 'Claude subscription' },
  'acp-agent': { baseUrl: '', needsKey: false, label: 'Agent app' },
};
