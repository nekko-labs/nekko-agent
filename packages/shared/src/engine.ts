/**
 * The Nekko engine: the model server Nekko Agent runs itself.
 *
 * Everything else in `runtimes.ts` describes a server somebody else installed.
 * This file describes the one we own, which needs three things the others do not:
 * a way to acquire the engine binary, a way to acquire models, and a server
 * configuration of its own (port, binding, key) because there is no other app to
 * configure it in.
 *
 * The engine is `llama.cpp`'s `llama-server`, one child process per loaded model,
 * behind a router that presents them all on one OpenAI-compatible address. That
 * shape is what lets several models be resident at once, which is the difference
 * between a wrapper and a model server.
 */

import type { FitVerdict, KvCacheDtype, SplitPreset, WeightLayout } from './capacity.js';
import { ENGINE_PORT_DEFAULT } from './models.js';
import type { ResidentModel } from './runtimes.js';

/** Where an engine binary came from. */
export type EngineSource = 'managed' | 'external';

/**
 * The platforms llama.cpp publishes builds for. A string union rather than
 * `NodeJS.Platform` because this package is shared with the renderer, which has
 * no Node types and must not grow a dependency on them.
 */
export type EnginePlatform = 'win32' | 'darwin' | 'linux';

/** The acceleration backend a build was compiled for. */
export type EngineBackend = 'cuda' | 'metal' | 'vulkan' | 'hip' | 'cpu';

export const ENGINE_BACKEND_LABELS: Record<EngineBackend, string> = {
  cuda: 'NVIDIA (CUDA)',
  metal: 'Apple (Metal)',
  vulkan: 'Vulkan',
  hip: 'AMD (ROCm/HIP)',
  cpu: 'CPU only',
};

/**
 * One downloadable llama.cpp build.
 *
 * `assetPattern` is matched against a release's asset names rather than being a
 * fixed filename, because llama.cpp's asset names carry the build number
 * (`llama-b7021-bin-win-cuda-x64.zip`) and pinning a filename would mean pinning
 * a build forever.
 */
export interface EngineBuild {
  id: string;
  platform: EnginePlatform;
  arch: string;
  backend: EngineBackend;
  /** Matched against release asset names, most specific first. */
  assetPattern: string;
  /** Human sentence for the picker: what hardware this build is for. */
  requires: string;
  /** Extra runtime libraries this build needs alongside the main archive. */
  companionPattern?: string;
}

/** What we know about the engine on this machine right now. */
export interface EngineInstall {
  /** Absolute path to `llama-server`, when one is usable. */
  binPath?: string;
  source?: EngineSource;
  backend?: EngineBackend;
  /** llama.cpp build tag, e.g. `b7021`. */
  version?: string;
  installedAt?: number;
  /** Why no engine is usable, when `binPath` is absent. */
  reason?: string;
  /**
   * The engine is installed and starts, but not the way it should: a managed
   * GPU build missing the libraries its backend needs, so every model runs on
   * the CPU without any error. `repairBuildId` reinstalls that build cleanly.
   */
  problem?: { message: string; repairBuildId: string };
  /**
   * A faster build this machine can run than the managed one installed: CUDA
   * on an NVIDIA GPU that is running the Vulkan build. Vulkan is the default
   * there because it is a 30 MB download against CUDA's 550 MB; this is the
   * opt-in step up, never taken without the user asking.
   */
  upgrade?: { buildId: string; message: string };
  /**
   * The managed llama.cpp build is older than the release this version of the
   * app pins. `buildId` is the build already installed, so installing it again
   * keeps the backend and brings the version up to `pinned`. Never set for an
   * engine the user pointed at or one found on PATH, or when the installed
   * version is missing or not a `b<number>` tag.
   *
   * `notify` is true only when the engine is at least 1,000 builds (about a
   * month) behind the pin. The pin moves several times a day, so being a little
   * behind is normal: the Model server card says so only when `notify` is set or
   * a model in the library needs a newer engine. The Update button on such a
   * model's row uses `buildId` whatever `notify` says.
   */
  outdated?: { buildId: string; installed: string; pinned: string; message: string; notify: boolean };
  /** Builds offered for this machine, best first. */
  available: EngineBuild[];
  /** The build we would install if asked, from the hardware probe. */
  recommended?: EngineBuild;
}

/** The engines that can run a chat model. */
export type ChatEngineId = 'llama' | 'mlx' | 'omlx' | 'basalt' | 'squid5090' | 'airllm' | 'flyx' | 'bloomery';

/**
 * One row of the Models page's Engines block, as the daemon decides it for
 * this machine (`nekko-engine`'s `engines::list`): usable engines fastest
 * first, then the ones this machine cannot run, each with the reason.
 */
export interface EngineOption {
  id: ChatEngineId;
  name: string;
  /** One line: what it is and what it runs. */
  detail: string;
  /**
   * `usable`: this machine can run it. `unsupported`: it cannot, and `reason`
   * says why in a few words ("macOS only"). `planned`: the hardware could,
   * but this version of Nekko cannot start it yet.
   */
  state: 'usable' | 'unsupported' | 'planned';
  reason?: string;
  /** Among the usable engines; absent when there is only one to pick from. */
  labels?: Array<'fastest' | 'stable'>;
  /** The install channel's runtime id, when Nekko installs this engine itself. */
  runtime?: 'llama' | 'mlx' | 'airllm' | 'flyx' | 'basalt' | 'bloomery';
  installed?: boolean;
  version?: string;
  source?: EngineSource;
  /** The engine every model it can run is loaded on. Only ever an installed one. */
  inUse?: boolean;
}

/** The managed runtimes the model server installs: llama.cpp, stable-diffusion.cpp, MLX, AirLLM, flyx, Basalt and Bloomery. */
export type EngineRuntime = 'llama' | 'diffusion' | 'mlx' | 'airllm' | 'flyx' | 'basalt' | 'bloomery';

export interface EngineInstallPreview {
  runtime: EngineRuntime;
  version: string;
  build: EngineBuild;
  sizeBytes: number;
  files: Array<{ name: string; sizeBytes: number }>;
}

export interface ImageGenerationRequest {
  modelId: string;
  prompt: string;
  width: number;
  height: number;
  steps?: number;
  cfgScale?: number;
  seed?: number;
}

/** The companion files a diffusion model needs: text encoders, a VAE, an LLM encoder. */
export type ImageCompanionRole = 'clip_l' | 'clip_g' | 't5xxl' | 'vae' | 'llm' | 'llm_vision' | 'taesd';

/** What a diffusion model family can do: make a picture from text, change a picture it is given, or make a short video clip. */
export type ImageCapability = 'create' | 'edit' | 'video';

/** What an image model's companion set has on disk, and what fetching the rest costs. */
export interface ImageCompanionStatus {
  setId: string;
  label: string;
  files: Array<{
    role: ImageCompanionRole;
    /** `repo/path` on Hugging Face. */
    source: string;
    bytes: number;
    /** Needs a Hugging Face token with the license accepted. */
    gated: boolean;
    /** Where it is on disk, when it is. */
    path?: string;
    /** A gated VAE is standing in (or, without a token, will) with its small ungated approximation. */
    usingFallback: boolean;
  }>;
  ready: boolean;
  missingBytes: number;
  /** Optional licensed VAE, offered only while the full decoder is absent. */
  officialDecoder?: { licenseUrl: string; bytes: number };
  /** Steps and CFG scale the family is tuned for. */
  defaults: { steps: number; cfgScale: number };
  /** Whether the family creates from text, edits a given image, or both. */
  capabilities: ImageCapability[];
}

export interface ImageGenerationResult {
  created: number;
  data: Array<{ b64_json: string }>;
}

/**
 * The engine's own server configuration, which for every other runtime lives in
 * that runtime's app. Defaults are deliberately the safe ones: loopback only, no
 * key needed, nothing started until asked.
 */
export interface EngineSettings {
  port: number;
  /** `local` binds 127.0.0.1; `lan` binds 0.0.0.0 and is a deliberate act. */
  bind: 'local' | 'lan';
  /** Required as a Bearer token when set. Empty means no auth, which is fine on loopback. */
  apiKey?: string;
  /** Allowed browser origins. `*` is permitted but never the default. */
  corsOrigins?: string;
  /** Start the router when Nekko Agent starts. */
  autoStart: boolean;
  /**
   * The daemon has once queued the DFlash2 drafter for a stock Qwen3.8-27B
   * already in the library (NVIDIA only), so a head someone deletes stays gone.
   */
  dflash2HeadQueued?: boolean;
  /**
   * Model ids to load right after the router binds, in order.
   *
   * `autoStart` brings the endpoint up; this is which models are resident when
   * it does. Each loads with its saved preset (or the planner's default), and a
   * failure is recorded on the model rather than blocking the rest.
   */
  autoload?: string[];
  /** Load a model on first request rather than making the user load it first. */
  jitLoad: boolean;
  /** Evict a model after this many idle seconds. 0 keeps it resident. */
  idleTtlSeconds: number;
  /** How many models may be resident at once. */
  maxLoaded: number;
  /** Connected computers may use these models. On unless turned off; changed on this machine only. */
  shareWithComputers?: boolean;
  /** Connected devices choose model settings. Off, this server's saved presets decide. On unless turned off. */
  clientModelSettings?: boolean;
  /** Where GGUF files live. Defaults to `<dataDir>/models`. */
  modelsDir?: string;
  /**
   * Extra folders to look in, beyond the one downloads land in.
   *
   * A list rather than a second path because the models on a machine are
   * usually spread over several apps' folders at once, and because a folder
   * someone stops using should be switchable off without being retyped later.
   */
  modelFolders?: ModelFolder[];
  /**
   * Overload protection: a load that pushes free graphics memory or system
   * memory under `overloadReserveMB` is stopped and its memory released, so
   * the machine does not freeze. On unless turned off.
   */
  overloadGuard?: boolean;
  /** How much overload protection keeps free, in MB. 500 when unset. */
  overloadReserveMB?: number;
  /**
   * The engine chosen for chat models. Unset, the fastest engine this machine
   * can run and has installed is in use. A choice this machine cannot run, or
   * one that is not installed yet, waits; it never blocks a load.
   */
  chatEngine?: ChatEngineId;
  /**
   * The user's run-option preference for the first local model (and future
   * recommendations). Set by the first-local-model preference question.
   *
   * - `recommended`: the Nekko team pick for this machine's GPU.
   * - `fastest`: the combo with the highest measured decode speed.
   * - `reliable`: llama.cpp + MTP, most stable, no separate downloads.
   */
  preference?: 'recommended' | 'fastest' | 'reliable';
}

/** Overload protection's reserve when the settings name none. */
export const OVERLOAD_RESERVE_MB_DEFAULT = 500;

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  port: ENGINE_PORT_DEFAULT,
  bind: 'local',
  autoStart: false,
  jitLoad: true,
  idleTtlSeconds: 900,
  maxLoaded: 2,
};

/** The engine's base URL for a given configuration. */
export function engineBaseUrl(settings: Pick<EngineSettings, 'port'>): string {
  return `http://127.0.0.1:${settings.port}/v1`;
}

/**
 * A model on its way into memory.
 *
 * Loads are serialized, so one that is not first in line sits at `queued`
 * until the one ahead of it lands. `progress` is measured rather than
 * estimated: the drop in free VRAM against the share of the file headed to
 * the GPU. Absent means the load leaves no signal we can read (a CPU load,
 * or no GPU probe), which the bar shows as indeterminate rather than fake.
 */
export interface LoadingModel {
  id: string;
  phase: 'queued' | 'loading';
  startedAt: number;
  progress?: number;
  /** The graphics memory it is filling, when a GPU probe answers and part of it goes there. */
  vram?: LoadingVram;
}

/**
 * Graphics memory during a load, in bytes: the card's total, what was free
 * when the load began, what is free now, and what the load is expected to
 * take (the planner's estimate: weights, cache and overhead on the GPU).
 */
export interface LoadingVram {
  totalBytes: number;
  beforeBytes: number;
  freeBytes: number;
  needBytes: number;
}

/** Everything the engine card needs in one read. */
export interface EngineStatus {
  install: EngineInstall;
  diffusionInstall?: EngineInstall;
  /** MLX (Apple Silicon only); `available` is empty on any other machine. */
  mlxInstall?: EngineInstall;
  /** The chat engines, for the Engines block. Absent from a daemon older than the block. */
  engines?: EngineOption[];
  /** AirLLM (NVIDIA on Windows/Linux, or Apple Silicon); `available` is empty elsewhere. */
  airllmInstall?: EngineInstall;
  /** flyx (NVIDIA RTX 30 series or newer on Windows/Linux); `available` is empty elsewhere. */
  flyxInstall?: EngineInstall;
  /** Bloomery (NVIDIA RTX 30 series or newer on Windows/Linux, or a DGX Spark); `available` is empty elsewhere. */
  bloomeryInstall?: EngineInstall;
  running: boolean;
  startedAt?: number;
  resident: ResidentModel[];
  /** Models being loaded right now, in queue order. */
  loading?: LoadingModel[];
  /** Recent router and child-process output, newest last. */
  log: string[];
  port: number;
  settings: EngineSettings;
  /** What this machine has to run models in, for "will it fit" guidance. */
  memory?: EngineMemory;
}

/**
 * The memory a downloaded model would be loaded into.
 *
 * `budgetBytes` is the pool's *total*, not the free figure: the question it
 * answers is "can this file ever be served here", not "can it be served while
 * everything else stays open", which the fit planner answers per-load.
 */
export interface EngineMemory {
  budgetBytes: number;
  /** What the number is, so the UI can name it honestly. */
  kind: 'vram' | 'unified' | 'ram';
}

/**
 * Whether a download of `sizeBytes` can run in `budgetBytes` of memory.
 *
 * Rough on purpose and marked as such: the file size plus ~20% stands in for
 * the true working set (weights + KV + runtime), which the GGUF planner only
 * computes exactly once the file is on disk. Unknown inputs return 'unknown'
 * rather than a guess wearing a verdict's clothes.
 */
export function downloadFitVerdict(
  sizeBytes: number | undefined,
  budgetBytes: number | undefined,
): FitVerdict {
  if (!sizeBytes || !budgetBytes) return 'unknown';
  const need = sizeBytes * 1.2;
  if (need <= budgetBytes * 0.55) return 'fits';
  if (need <= budgetBytes * 0.85) return 'tight';
  return 'wont-load';
}

/* ------------------------------------------------------------------ catalog */

/** One quantization of one model: the thing actually downloaded. */
export interface CatalogBaseArtifact {
  repo: string;
  quant: string;
  file: string;
  sizeBytes: number;
}

export interface CatalogQuant {
  companion?: {
    kind: 'draft' | 'lora' | 'unsupported';
    baseRepo?: string;
    base?: CatalogBaseArtifact;
    installedBase?: { id: string; name: string };
    reason?: string;
  };
  /** e.g. `Q4_K_M`. */
  label: string;
  /** Repo-relative file name. */
  file: string;
  sizeBytes?: number;
  /** Extra files the model needs (a multimodal projector, split shards). */
  extraFiles?: string[];
  /** Short note for the picker, e.g. "best balance of size and quality". */
  note?: string;
  /**
   * The release this build belongs to, when the repo publishes several of one
   * model (`v2.1`); absent on the release its file names leave unmarked and on
   * every build of a repo with one release. `label` carries it too
   * (`v2.1 Q8_0`), so no two builds of a repo share a label.
   */
  variant?: string;
  /** The quantization alone (`Q8_0`), set when `variant` is. */
  quant?: string;
  /**
   * Stock llama.cpp knows this quantization (the engine's own list), so the
   * managed engine can run it. Only on what the daemon's catalog answers give an
   * app (`engine:catalogModel`, `engine:catalogDetail`); absent elsewhere.
   */
  stock?: boolean;
  /**
   * `mlx`: the whole repo is one model folder (an MLX checkpoint), and
   * `file` plus `extraFiles` are every file it needs. `safetensors`: the same,
   * for a Hugging Face transformers folder (original weights, run by AirLLM).
   * Absent means GGUF.
   */
  format?: 'mlx' | 'safetensors';
}

/**
 * The order a catalog search is answered in. `best` alternates the most
 * downloaded and the trending matches; `newest` is by when the repository was
 * published; `downloads` is most downloaded first.
 */
export type CatalogSort = 'best' | 'newest' | 'downloads';

/** A model as offered for download, before it exists on disk. */
export interface CatalogModel {
  dependent?: boolean;
  /** Stable id: `<owner>/<repo>` on Hugging Face. */
  id: string;
  name: string;
  /** Publisher handle, for the "who made this" line. */
  owner: string;
  parameterSize?: string;
  /** One line about what this model is for. */
  summary?: string;
  /** Curated capability tags: `chat`, `code`, `reasoning`, `vision`, `embedding`, `tools`. */
  tags: string[];
  quants: CatalogQuant[];
  downloads?: number;
  /** Set on curated entries so the starter list can be shown before any search. */
  curated?: boolean;
  /** The curated default pick: the one to suggest when someone asks "which one". */
  recommended?: boolean;
  /** License id when the repo declares one, so a gated model can say so. */
  license?: string;
  /** The repo needs accepted terms or a token; we surface it rather than failing mid-download. */
  gated?: boolean;
  /** Hearts on Hugging Face, next to the download count. */
  likes?: number;
  /** Last commit to the repo, for the "is this maintained" question. */
  updatedAt?: number;
  createdAt?: number;
  /** The task the publisher declared, e.g. `text-generation`. */
  pipelineTag?: string;
  /** The weights this GGUF was converted from, when the repo says so. */
  baseModel?: string;
  /** Every tag the repo carries, not just the capability chips. */
  hfTags?: string[];
}

/**
 * A catalog model with the things only its own page has room for.
 *
 * The extra call this needs is the model card itself, which is a README on
 * Hugging Face and can run to thousands of words. It is fetched when a model is
 * opened rather than with the list, so browsing stays one request per search
 * instead of one per result.
 */
export interface CatalogModelDetail extends CatalogModel {
  /** The model card, as markdown, with its YAML front matter stripped. */
  readme?: string;
  /** Set when the card could not be read, so the page can say why. */
  readmeError?: string;
  /** Other repos publishing GGUF builds of the same weights. */
  related?: CatalogModel[];
}

export type DownloadState = 'queued' | 'downloading' | 'verifying' | 'done' | 'failed' | 'cancelled';

/** One file being fetched, whether it is an engine build or a model. */
export interface DownloadJob {
  id: string;
  kind: 'model' | 'engine';
  /** What the UI calls it. */
  label: string;
  /** Model id for a model job; build id for an engine job. */
  target: string;
  /** Where the file lands, so a completion hook can find it without reparsing the id. */
  dest?: string;
  /**
   * Jobs that make up one acquisition (a model's weights, its later shards,
   * projector and tokenizer files) share a group id, so the UI can show them as
   * one download with a row per file. Absent means the job stands alone.
   */
  group?: string;
  /** What the UI calls the whole group, e.g. `Qwen3 4B · Q4_K_M`. */
  groupLabel?: string;
  /** The file this job fetches (repo-relative path or basename), for the per-file row. */
  file?: string;
  /** A role the caller already knows (an image model's "VAE"); otherwise the UI infers it from `file`. */
  role?: string;
  state: DownloadState;
  receivedBytes: number;
  totalBytes?: number;
  /** Bytes per second over the last window, for the ETA. */
  bytesPerSecond?: number;
  startedAt: number;
  finishedAt?: number;
  message?: string;
}

/** What a local model file is for. This decides whether llama-server can run it at all. */
export type ModelModality = 'chat' | 'vision' | 'embedding' | 'audio' | 'image' | 'draft' | 'unknown';

/**
 * Where the planner expects a model to live under its current settings.
 *
 * `full` = every layer fits in VRAM; `partial` = some layers spill to CPU/RAM;
 * `cpu` = this machine has no GPU to offload to; `wont` = it does not fit
 * anywhere; `unknown` = the file does not publish enough geometry to tell.
 * The library row uses it to flag the models that will not run at full speed.
 */
export type GpuFit = 'full' | 'partial' | 'cpu' | 'wont' | 'unknown';

/** Short labels for the modality chips in the library. */
export const MODALITY_LABELS: Record<ModelModality, string> = {
  chat: 'chat',
  vision: 'vision',
  embedding: 'embeddings',
  audio: 'audio',
  image: 'image gen',
  draft: 'draft head',
  unknown: 'unreadable',
};

/**
 * Image-generation weights (stable-diffusion.cpp / sd.cpp territory). These are
 * GGUF files, but the graph inside is a diffusion model: llama-server cannot
 * serve them no matter which flags accompany the file.
 */
const IMAGE_GEN_ARCHS =
  /^(sd\d?|sdxl|sd[-_]?turbo|stable[-_]?diffusion.*|flux.*|wuerstchen|pixart.*|ltxv.*|hidream.*|chroma.*|qwen[-_]?image.*|z[-_]?image.*|ovis[-_]?image.*|wan\d.*|hunyuan.*(image|video).*|cogvideo.*)/i;

/** Speech-recognition and audio weights; these need a speech engine, not an LLM server. */
const AUDIO_ARCHS = /^(whisper.*|parakeet.*|moonshine.*|sense-?voice.*|wav2vec.*|hubert.*|seamless.*|zipformer.*)/i;

/**
 * Speculative-decoding draft heads. They only run attached to a full model
 * (`--model-draft`), never as the served model itself. Google's Gemma 4
 * drafters say `gemma4-assistant`.
 */
const DRAFT_ARCHS = /draft|dflash|eagle|medusa|lookahead|speculative|-assistant$/i;

/** Embedding encoders. Loadable (`--embedding`), but they answer /v1/embeddings, not chat. */
const EMBEDDING_ARCHS = /bert|embed|bge|gte-?|roberta|xlm-?roberta|nomic|jina-?v\d/i;

/**
 * Architectures llama.cpp can serve with a multimodal projector attached.
 * A sibling `mmproj-*.gguf` is the stronger signal and is checked separately;
 * this set catches vision models whose projector was never downloaded, so they
 * can be labelled and warned about before anyone tries to run one.
 */
const VISION_ARCHS =
  /llava|qwen\d*vl|qwen35|qwen4exp|inkling2|gemma[3-9]|gemma3n|mllama|llama-?\d?.*vision|pixtral|moondream|minicpm-?v|internvl|deepseek.*(ocr|vl)|smolvlm|paligemma|idefics|phi-?\d*.*vision|kimi-?vl|glm-?\d*v|ovis|voxtral|ultravox|muse-?glimmer|nemotron.*omni/i;

/**
 * What a model file is for, from the GGUF architecture, a projector sitting
 * beside it, and (when the header could not be read) the file's own name.
 *
 * `hasProjector` is evidence rather than the question: a Gemma 4 without its
 * mmproj is still a vision model, it is just one whose eyes were never
 * downloaded, and classifying it `vision` is what lets the UI say so.
 */
export function modelModality(model: {
  architecture?: string;
  name?: string;
  hasProjector?: boolean;
  readable?: boolean;
}): ModelModality {
  // An architecture is a short GGUF key; capping it, as the name is below,
  // keeps VISION_ARCHS linear however long a header's string is.
  const arch = (model.architecture ?? '').slice(0, 256);
  if (arch) {
    if (IMAGE_GEN_ARCHS.test(arch)) return 'image';
    if (AUDIO_ARCHS.test(arch)) return 'audio';
    if (DRAFT_ARCHS.test(arch)) return 'draft';
    if (EMBEDDING_ARCHS.test(arch)) return 'embedding';
    if (VISION_ARCHS.test(arch)) return 'vision';
  }
  if (!arch && model.readable !== false) {
    // A name is a file name; capping it keeps these patterns linear however
    // long a string arrives.
    const name = (model.name ?? '').slice(0, 256);
    if (/(?:^|[ /_-])(?:sd[123](?:[. _-]|$)|sdxl|flux[. _-]|stable[-_ ]diffusion|qwen[-_ ]image|z[-_ ]image|hidream|chroma|text-to-image|image-to-image)/i.test(name)) return 'image';
    if (/embedding|feature-extraction|(?:^|[ /_-])bge[-_]/i.test(name)) return 'embedding';
    if (/whisper|parakeet|automatic-speech-recognition/i.test(name)) return 'audio';
    if (VISION_ARCHS.test(name) || /image-text-to-text|\bvision\b/i.test(name)) return 'vision';
  }
  if (model.hasProjector) return 'vision';
  if (model.readable === false) {
    // An unreadable header means we cannot trust the name either, but the
    // common case is an old GGML whisper file renamed `.gguf`, which is at
    // least worth labelling honestly rather than as a chat model.
    if (/whisper|parakeet|moonshine|sense-?voice/i.test(model.name ?? '')) return 'audio';
    return 'unknown';
  }
  return 'chat';
}

/**
 * Why a model cannot be loaded here, or undefined when it can.
 *
 * The sentence doubles as the row's explanation and the load failure, so it
 * names what the file actually is and where it does run rather than just
 * refusing. `chat`, `vision` and `embedding` models are all servable;
 * everything else llama.cpp cannot run, however the flags are set.
 */
export function unsupportedLoadReason(model: {
  modality?: ModelModality;
  name?: string;
  readable?: boolean;
  format?: LocalModelFormat;
  mlxRunnable?: boolean;
  airllmRunnable?: boolean;
  airllmNote?: string;
}): string | undefined {
  const name = model.name ?? 'This model';
  if (model.format === 'mlx') {
    return model.mlxRunnable ? undefined : `${name} is an MLX model, which runs on Apple Silicon Macs only.`;
  }
  if (model.format === 'basalt') return undefined; // Whether Basalt is here is the load's to say: it names the install.
  // A DSpine drafter folder is a safetensors folder of `draft` modality: never AirLLM's.
  if (model.format === 'safetensors' && model.modality !== 'draft') {
    return model.airllmRunnable ? undefined
      : model.airllmNote ?? `${name} needs AirLLM, which runs on an NVIDIA GPU (Windows or Linux) or an Apple Silicon Mac.`;
  }
  switch (model.modality ?? modelModality(model)) {
    case 'image':
      return `${name} is an image-generation model. The llama.cpp engine cannot serve it; it runs in stable-diffusion.cpp (the runtime LM Studio uses for image models).`;
    case 'audio':
      return `${name} is a speech-recognition model, which llama.cpp cannot serve. It needs a speech engine such as whisper.cpp or parakeet.cpp.`;
    case 'draft':
      return `${name} is a speculative-decoding draft model. It can only run attached to its full model, not on its own.`;
    case 'unknown':
      return `${name} is not a readable GGUF${model.readable === false ? ' (it may be an older GGML-format file)' : ''}, so the engine cannot serve it.`;
    default:
      return undefined;
  }
}

/**
 * The vocab-only probe's verdict for one model, stored as `engineReads` on
 * the library row. The probe runs `llama-tokenize` against the first shard
 * after each model group finishes downloading; `version` is the engine build
 * tag at the time, so a stale verdict from an older engine is ignored.
 */
export interface EngineReads {
  /** The llama.cpp build tag this verdict was taken with, e.g. `b12969`. */
  version: string;
  /** Whether the engine could read the model's tokenizer. */
  ok: boolean;
  /** User-visible reason when `!ok`; empty string when `ok`. */
  reason: string;
}

/**
 * What the engine in use makes of a model (the engine's `load_check`): the
 * verdict that depends on which llama.cpp this is, as the model server's load
 * gate gives it. `blocked` is refused on every path that loads (the button,
 * loads on start, the phone, the CLI); `warning` is let through, and llama.cpp
 * has the last word. Apps show it and never work it out themselves.
 */
export interface ModelLoadCheck {
  level: 'blocked' | 'warning';
  /** Which rule found it: no engine update helps a weight format; one does help an engine too old for the file. */
  cause?: 'weightFormat' | 'engineAge';
  reason: string;
}

/** Blocked only because the engine is older than the file needs: updating the engine fixes it. */
export function needsNewerEngine(model: { loadCheck?: ModelLoadCheck }): boolean {
  return model.loadCheck?.level === 'blocked' && model.loadCheck.cause === 'engineAge';
}

/**
 * How many models failed the vocab-only probe at exactly `version`.
 *
 * When the managed engine is at the pinned build (`install.outdated` is
 * absent) and this count is positive, there is no standard Update path: the
 * model needs a build newer than the app ships. The Model server card shows a
 * "Get newest llama.cpp" offer for this case.
 */
export function modelsProbeFailedAtVersion(
  models: readonly { engineReads?: EngineReads }[],
  version: string,
): number {
  if (!version) return 0;
  return models.filter((m) => m.engineReads && !m.engineReads.ok && m.engineReads.version === version).length;
}

/**
 * Why this model cannot be loaded here, from either source: what no engine can
 * do (`unsupportedLoadReason`) or what the engine in use cannot (a `blocked`
 * `loadCheck`). Undefined when it can be loaded, with or without a warning.
 */
export function cannotLoadReason(
  model: Parameters<typeof unsupportedLoadReason>[0] & { loadCheck?: ModelLoadCheck },
): string | undefined {
  return unsupportedLoadReason(model) ?? (model.loadCheck?.level === 'blocked' ? model.loadCheck.reason : undefined);
}

/* ------------------------------------------------------------- engines */

/** AirLLM's layer compression: `none` keeps the original weights. 8-bit and 4-bit need an NVIDIA GPU. */
export type AirllmCompression = 'none' | '8bit' | '4bit';

/** The text-model engines a Load settings picker lists, in its order. */
export type EngineId = 'llamacpp' | 'mlx' | 'airllm';

/** One engine as the picker and its compare panel describe it, in plain words. */
export interface EngineInfo {
  id: EngineId;
  name: string;
  /** The files it runs, short: the compare panel's first line. */
  files: string;
  /** What it needs, as the picker's detail line ("Runs GGUF files"). */
  runs: string;
  where: string;
  /** How it works in Nekko, one or two sentences. */
  how: string;
  bestFor: string;
  speed: string;
  memory: string;
  disk: string;
  setup: string;
  docsUrl: string;
}

export const ENGINES: readonly EngineInfo[] = [
  {
    id: 'llamacpp',
    name: 'llama.cpp',
    files: 'GGUF quantized files',
    runs: 'Runs GGUF files',
    where: 'Every OS: CPU, NVIDIA (CUDA), Vulkan, Apple (Metal) and AMD (HIP)',
    how: 'The engine Nekko installs and manages by default. When graphics memory is short it splits the layers between the GPU and the CPU.',
    bestFor: 'Most models on most machines: the fastest general choice',
    speed: 'Fast; fastest with the whole model on the GPU',
    memory: 'The quantized file plus its context, split across GPU and RAM as needed',
    disk: 'The GGUF file only',
    setup: 'Installed for you',
    docsUrl: 'https://nekkoagent.com/docs/engines#llamacpp',
  },
  {
    id: 'mlx',
    name: 'MLX-LM',
    files: 'MLX folders',
    runs: 'Runs MLX folders on Apple Silicon',
    where: 'Apple Silicon Macs only',
    how: 'Apple’s framework, installed with uv into its own Python. It uses the Mac’s unified memory, shared by the GPU and the CPU.',
    bestFor: 'MLX models on a Mac',
    speed: 'Fast on Apple Silicon',
    memory: 'Unified memory; the context cache is f16 only',
    disk: 'The MLX folder, plus its own Python',
    setup: 'Optional install; no LoRA adapters here',
    docsUrl: 'https://nekkoagent.com/docs/engines#mlx-lm',
  },
  {
    id: 'airllm',
    name: 'AirLLM',
    files: 'Hugging Face safetensors (original weights)',
    runs: 'Runs safetensors folders',
    where: 'An NVIDIA GPU on Windows or Linux, or an Apple Silicon Mac (Llama and Mistral-style models only)',
    how: 'Streams one layer at a time from disk, so a 70B model fits in about 4 GB of graphics memory. Every token re-reads the whole model from disk.',
    bestFor: 'Background and batch work with models too big for this machine, not live chat',
    speed: 'Slow: seconds to minutes per token',
    memory: 'One layer at a time: a 70B model in about 4 GB of graphics memory',
    disk: 'A one-time layer split per model needs up to the model’s size again (less with 4-bit or 8-bit compression, NVIDIA only)',
    setup: 'Optional install, about 2.6 GB with PyTorch (600 MB on a Mac)',
    docsUrl: 'https://nekkoagent.com/docs/engines#airllm',
  },
];

/** The engine that runs a model's file: the engine follows the format. */
export function engineForFormat(format: ModelFormat | undefined): EngineId {
  return format === 'mlx' ? 'mlx' : format === 'safetensors' ? 'airllm' : 'llamacpp';
}

/** What a model in the catalog is: a GGUF file, an MLX folder, or a Hugging Face safetensors folder. */
export type ModelFormat = 'gguf' | 'mlx' | 'safetensors';

/** What a model on disk can be: a catalog format, or a Basalt pack (one `.basalt` file, run only by Basalt). */
export type LocalModelFormat = ModelFormat | 'basalt';

/** A model on disk (a GGUF file, or an MLX or safetensors model folder), with whatever it told us. */
export interface LocalModel {
  companion?: { kind: 'lora'; baseRepo?: string };
  dependentWeights?: boolean;
  loraBaseRepo?: string;
  /** `<owner>/<repo>/<file>` for a downloaded model; the file name for an imported one. */
  id: string;
  name: string;
  /** The GGUF file, or for an MLX or safetensors model its folder. */
  path: string;
  /** Absent means GGUF, which every row was before MLX. `basalt` is a single `.basalt` pack: only Basalt runs it, and its header is not a GGUF's. */
  format?: LocalModelFormat;
  /** For an MLX model: whether this machine can run it (Apple Silicon). */
  mlxRunnable?: boolean;
  /** For a safetensors model: whether this machine can run it with AirLLM. */
  airllmRunnable?: boolean;
  /** For a safetensors model AirLLM cannot run here: why, in a sentence. */
  airllmNote?: string;
  /** Cache payload per token for a supported dense MLX config, not total runtime memory. */
  mlxKvBytesPerToken?: number;
  sizeBytes: number;
  quantization?: string;
  parameterSize?: string;
  architecture?: string;
  /** What the file is for, classified from the architecture and its companions. */
  modality?: ModelModality;
  /** The file parsed as GGUF v2/v3; false means the header would not read at all. */
  readable?: boolean;
  /** A vision model's projector was found beside the weights or in the companions dir. */
  hasProjector?: boolean;
  /**
   * A tensor type past llama.cpp's own (a fork's format, such as PrismML's 1-bit
   * type 143), from the header. Stock llama.cpp refuses such a file; `loadCheck`
   * is what the engine in use makes of it.
   */
  unknownWeightType?: number;
  /** The oldest llama.cpp build that reads this file correctly, from header keys it carries. */
  minEngineBuild?: number;
  /**
   * What the engine in use makes of this file, when anything: filled in by the
   * server with each listing, since it depends on the engine, not the file.
   */
  loadCheck?: ModelLoadCheck;
  /**
   * The vocab-only probe verdict for this model, stored after every install.
   * The daemon's `load_check` already derives `loadCheck` from it, so the UI
   * uses `loadCheck` for blocking logic and `engineReads` only when it needs
   * to distinguish the at-pin case (probe failed, no update available).
   */
  engineReads?: EngineReads;
  /**
   * Whether the engine in use is new enough for `minEngineBuild`, when both are
   * known. `loadCheck` names only the weight format when that also blocks a
   * managed engine, so this is how the row learns the engine is too old as well.
   */
  engineMeetsMinBuild?: boolean;
  /**
   * The last load attempt's reason for failing, kept until a load succeeds.
   * Runtime state, filled in by the server rather than stored in the index.
   */
  lastLoadError?: string;
  layers?: number;
  /** Multi-token-prediction layers in the GGUF (`<arch>.nextn_predict_layers`), counted in `layers`. */
  mtpLayers?: number;
  /** A DSpine drafter folder: the block count of the target it was made for. */
  draftTargetLayers?: number;
  kvHeads?: number;
  headDim?: number;
  maxContext?: number;
  /** What the weights are made of, read from the tensor table. */
  weightLayout?: WeightLayout;
  /**
   * The GGUF embeds `tokenizer.chat_template`, so llama.cpp can prompt it with
   * no sidecar. Absent templates fall back to a template file beside the model.
   */
  hasChatTemplate?: boolean;
  /** Set when the file came from the catalog rather than an import. */
  sourceRepo?: string;
  /** The folder this file was found in, or `primary` for our own models dir. */
  folderId?: string;
  /** The app whose layout that folder belongs to, when we recognised one. */
  folderProvider?: ModelFolderProviderId;
  /** False for a folder owned by another app or added by the user. */
  managed?: boolean;
  addedAt: number;
  /** Per-model saved load settings, applied when it is loaded. */
  preset?: EngineLoadPreset;
}

/**
 * Saved load settings for one model.
 *
 * Kept separate from `LoadParams` because this is the persisted form: every field
 * optional, absent meaning "decide from the budget" rather than "use zero".
 */
export interface EngineLoadPreset {
  /** Local model reasoning. Default on; configurable only under Expert. */
  thinking?: boolean;
  contextTokens?: number;
  gpuLayers?: number;
  kvCacheDtype?: KvCacheDtype;
  batchSize?: number;
  ubatchSize?: number;
  threads?: number;
  parallelSlots?: number;
  flashAttention?: boolean;
  mmap?: boolean;
  mlock?: boolean;
  ropeFreqBase?: number;
  ropeFreqScale?: number;
  seed?: number;
  speculative?: boolean;
  draftModelId?: string;
  adapterModelId?: string;
  /** The engine this model loads on, chosen in its setup. Unset, the engine in use decides. */
  engine?: ChatEngineId;
  ttlSeconds?: number;
  cpuMoeLayers?: number;
  cpuFfnLayers?: number;
  moeCacheMiB?: number;
  kvOnGpu?: boolean;
  lazyTables?: boolean;
  threadsBatch?: number;
  /** AirLLM only: how the one-time layer split stores the weights. 8-bit and 4-bit need an NVIDIA GPU. */
  airllmCompression?: AirllmCompression;
  /**
   * The run-option combo that produced these load settings.
   *
   * Set by `engine:downloadRunOption` when the user selects a way to run from
   * the model's Ways to run section. The load drawer shows this combo as the
   * active selection. Format: `<model>/<engine>/<drafter>`.
   */
  runOption?: import('./run_options.js').ComboId;
  /** Which Hybrid preset produced these settings, so the drawer reopens on it. */
  splitPreset?: SplitPreset;
  /** The old simple slider's position. Read for presets saved before the meter. */
  budgetFraction?: number;
  diffusion?: { clip_l?: string; clip_g?: string; t5xxl?: string; vae?: string; llm?: string; taesd?: string; standalone?: boolean; offloadToCpu?: boolean; clipOnCpu?: boolean };
}

/* ------------------------------------------------------- model folders */

/**
 * The apps whose model folders we know how to find.
 *
 * A GGUF on this machine is a GGUF whoever downloaded it, so a model already
 * pulled through Ollama or LM Studio should not have to be downloaded a second
 * time to be run here. Each id is a layout we know the default path of and, for
 * Ollama, a naming scheme we know how to read.
 */
export type ModelFolderProviderId =
  | 'nekko'
  | 'ollama'
  | 'lmstudio'
  | 'jan'
  | 'gpt4all'
  | 'llamacpp'
  | 'huggingface'
  | 'koboldcpp'
  | 'textgenwebui'
  | 'localai'
  | 'bionic'
  | 'vllm';

export interface ModelFolderProvider {
  label: string;
  /** One line for the folder list: what put models here. */
  hint: string;
}

export const MODEL_FOLDER_PROVIDERS: Record<ModelFolderProviderId, ModelFolderProvider> = {
  nekko: { label: 'Nekko Agent', hint: 'Models downloaded here.' },
  ollama: { label: 'Ollama', hint: 'Ollama stores models as hashed blobs; names come from its manifests.' },
  lmstudio: { label: 'LM Studio', hint: 'LM Studio keeps GGUF files under publisher/repo.' },
  jan: { label: 'Jan', hint: 'Jan keeps one folder per model.' },
  gpt4all: { label: 'GPT4All', hint: 'GPT4All keeps every GGUF in one folder.' },
  llamacpp: { label: 'llama.cpp', hint: "llama.cpp's own models folder." },
  huggingface: { label: 'Hugging Face cache', hint: 'Anything pulled with huggingface-cli or the Python libraries.' },
  koboldcpp: { label: 'KoboldCpp', hint: 'KoboldCpp model folder.' },
  textgenwebui: { label: 'Text generation web UI', hint: "oobabooga's models folder." },
  localai: { label: 'LocalAI', hint: 'LocalAI model folder.' },
  bionic: { label: 'Bionic', hint: 'Bionic GPT model folder.' },
  vllm: { label: 'vLLM', hint: 'vLLM serves from the Hugging Face cache by default.' },
};

/** Where the library looks for models, beyond the folder we download into. */
export interface ModelFolder {
  /** Stable id, also the prefix of every model id found here. */
  id: string;
  path: string;
  /** Set when this folder matches a layout we know. */
  provider?: ModelFolderProviderId;
  /** Off without being forgotten: kept in the list, skipped on a scan. */
  enabled: boolean;
  /** The user typed this one in rather than us finding it. */
  custom?: boolean;
}

/**
 * A folder as the settings page shows it: what we have configured, plus what the
 * last scan actually found there.
 *
 * `primary` is the one folder downloads land in. It is always present, always
 * enabled, and cannot be removed, which is why it is a flag rather than another
 * row the user could delete out from under a download.
 */
export interface ModelFolderStatus extends ModelFolder {
  primary?: boolean;
  exists: boolean;
  modelCount: number;
  sizeBytes: number;
  /** Why nothing was read, when something went wrong rather than nothing being there. */
  error?: string;
}

/** A known folder we found on this machine that is not in the list yet. */
export interface ModelFolderSuggestion {
  provider: ModelFolderProviderId;
  path: string;
  modelCount: number;
  sizeBytes: number;
}

export interface ModelFolderReport {
  folders: ModelFolderStatus[];
  /** Known layouts present on disk that nobody has added yet. */
  suggestions: ModelFolderSuggestion[];
}
