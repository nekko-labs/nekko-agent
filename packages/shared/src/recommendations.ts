/**
 * The hardware profile and the model recommendations made against it, as the
 * daemon answers `machine:profile` and `machine:recommendations`
 * (`crates/nekko-machine/src/profile.rs` and `recommend.rs`).
 *
 * A recommendation is made before anything is downloaded, from a feed built
 * offline (`scripts/model-feed.mjs`) and shipped with the app: the client
 * never searches or scrapes to make one. Every speed says where it came from,
 * and a GPU the feed does not know gets no speed rather than a guess.
 */

/** One GPU as the probe found it. On Apple Silicon `vramBytes` is the shared pool. */
export interface ProfileGpu {
  name: string;
  vramBytes: number;
  /** GPU core count where the OS reports one (Apple Silicon). */
  cores?: number;
}

/** What this machine has: totals, not what is free right now. */
export interface HardwareProfile {
  /** 2 since 2026-12-05 (physical cores and RAM bandwidth); a format-1 profile is probed again. */
  format: 2;
  /** When the probe ran, ms since the epoch. A saved profile is reused for a week. */
  probedAt: number;
  platform: string;
  arch: string;
  release: string;
  cpu: {
    model?: string;
    /** Logical processors. */
    cores: number;
    physicalCores?: number;
    /** Peak RAM bandwidth from the memory's own speed and width (Windows only for now). */
    memoryBandwidthGBps?: number;
  };
  ramBytes: number;
  /** One memory pool for CPU and GPU (Apple Silicon). */
  unified: boolean;
  gpus: ProfileGpu[];
  /** Compute backends the machine can run: `cuda`, `vulkan`, `metal`, `cpu`. */
  backends: string[];
  /** The engine build installed, when there is one. */
  engine: { backend: string; version?: string } | null;
  /** Free space where models are kept, read fresh on every answer. */
  diskFreeBytes?: number;
}

/** The task a pick is for. */
export type RecommendationTask = 'chat' | 'code' | 'router' | 'embedding' | 'vision';

/** Where the model runs: a discrete GPU, Apple Silicon's shared pool, or system RAM. */
export type RecommendationPlacement = 'gpu' | 'unified' | 'cpu';

/** `fits` leaves room; `tight` fits with little to spare; `tooBig` does not fit. */
export type RecommendationFit = 'fits' | 'tight' | 'tooBig';

/**
 * - `measuredHere`: the median of this machine's own recent replies with this file.
 * - `measured`: measured on this class of hardware with this exact file.
 * - `estimated`: from memory bandwidth, with this backend's measured efficiency.
 * - `estimatedBorrowed`: from memory bandwidth, with an efficiency measured on
 *   another backend; the roughest figure, and the UI should say so.
 */
export type SpeedBasis = 'measuredHere' | 'measured' | 'estimated' | 'estimatedBorrowed';

export interface RecommendedOption {
  modelId: string;
  name: string;
  owner: string;
  /** Hugging Face repo, `owner/name`. */
  repo: string;
  quant: string;
  /** The label `engineDownloadModel(repo, label)` takes: the catalog's, without prefixes such as `UD-`. */
  downloadLabel: string;
  /** Every file to download: the weights (all shards) and the image projector when the task needs one. */
  files: string[];
  downloadBytes: number;
  /** Weights + KV cache at `contextTokens` + compute buffers. */
  memoryBytes: number;
  /** Budget left after loading it. */
  headroomBytes: number;
  contextTokens: number;
  /** The model's own longest context, when the feed records one. */
  maxContextTokens?: number | null;
  /** The longest context (up to the model's own) that still fits the budget beside these weights. */
  fitContextTokens?: number;
  /** Every quant of this model on this machine, best first: what each one needs here. */
  quants?: RecommendedQuant[];
  placement: RecommendationPlacement;
  fit: RecommendationFit;
  /** How fast it runs here; absent where unknown or not what the task waits on. */
  speed: Speed | null;
  /** Slower than the task's minimum. */
  tooSlow: boolean;
}

/** One quant of a recommended model, as `RecommendedOption.quants` lists it. */
export interface RecommendedQuant {
  quant: string;
  /** The label `engineDownloadModel(repo, label)` takes. */
  downloadLabel: string;
  /** Every file to download for this quant. */
  files: string[];
  downloadBytes: number;
  /** Weights + KV cache at the task's context + compute buffers. */
  memoryBytes: number;
  fitContextTokens: number;
  fit: RecommendationFit;
}

export interface TaskRecommendation {
  task: RecommendationTask;
  label: string;
  minTokensPerSecond: number | null;
  pick: RecommendedOption | null;
  /** Nothing that fits is fast enough; `pick` is the fastest that fits. */
  belowTargetSpeed: boolean;
  /** Each candidate at the quant it would be offered at, best first. */
  options: RecommendedOption[];
}

/** The device the speeds and budget are for (`machine:recommendations`, `machine:speedEstimates`). */
export interface HardwareMatch {
  /** The device the budget is measured against; `null` on a CPU-only machine. */
  device: string | null;
  /** The feed's hardware row; `null` for a GPU it does not list. */
  classId: string | null;
  bandwidthGBps: number | null;
  /** The bandwidth is this machine's own RAM, read rather than assumed. */
  bandwidthProbed?: boolean;
  /** FP32 TFLOPS, for prefill; absent where the table has none. */
  tflops?: number;
  backend: string;
  /** The device's memory: the GPU's (unified memory on Apple Silicon), or RAM without one. */
  memoryBytes: number;
}

/**
 * What a typical reply reads and writes: the average speed is its
 * `replyTokens` over the time to read `promptTokens` and write them in a
 * conversation already `contextTokens` long.
 */
export interface SpeedReply {
  promptTokens: number;
  replyTokens: number;
  contextTokens: number;
}

/** One part of a reply's speed, with where the figure came from. */
export interface SpeedPart {
  tokensPerSecond: number;
  basis: SpeedBasis;
  /** Replies a `measuredHere` figure is the median of. */
  samples?: number;
}

/** Where a build's size and shape came from, roughest last. */
export type SpeedBuildSource = 'feed' | 'family' | 'name' | 'size';

/** What went into a speed, for the breakdown on hover (`crates/nekko-machine/src/speed.rs`). */
export interface SpeedDetail {
  reply: SpeedReply;
  /** Writing speed at the reply's point in the conversation (the KV cache read slows it a little). */
  decodeAtContext: number;
  /** Reading speed; absent without a compute figure for this device. */
  prefill?: SpeedPart;
  /** Reading the prompt: the wait before the first word. */
  firstTokenSeconds?: number;
  /** The whole reply, reading and writing. */
  replySeconds?: number;
  placement: RecommendationPlacement;
  /** The share of the build that does not fit the GPU, left in system RAM as llama.cpp splits a load. */
  cpuShare?: number;
  backend: string;
  hardware?: string;
  bandwidthGBps?: number;
  bandwidthProbed?: boolean;
  tflops?: number;
  bytesPerToken: number;
  activeParams?: number;
  moe: boolean;
  build: SpeedBuildSource;
  /** The backend an efficiency was borrowed from, when one was. */
  borrowedFrom?: string;
}

/**
 * How fast a build runs here. `tokensPerSecond` is decode at the start of a
 * conversation (what a task's speed target is held to); `averageTokensPerSecond`
 * is the figure to show: a typical reply's tokens over its whole time.
 */
export interface Speed {
  tokensPerSecond: number;
  basis: SpeedBasis;
  /** Replies a `measuredHere` figure is the median of. */
  samples?: number;
  /** Absent when reading speed is unknown (no compute figure for this device). */
  averageTokensPerSecond?: number;
  /** Absent from daemons older than 2026-12-05. */
  detail?: SpeedDetail;
}

/** `machine:speedEstimates`' question: a repository and the builds on its page. */
export interface SpeedEstimatesQuery {
  repo: string;
  name?: string;
  builds: { file: string; quant: string; sizeBytes?: number }[];
}

/** `machine:speedEstimates`' answer: by each build's `file`; a build with nothing to estimate from is absent. */
export interface SpeedEstimates {
  hardware: HardwareMatch;
  reply: SpeedReply;
  estimates: Record<string, Speed>;
}

export interface Recommendations {
  feedVersion: string;
  /** `update`: a signed list newer than the one this version shipped, fetched with an update check. */
  feedSource?: 'bundled' | 'update';
  hardware: HardwareMatch;
  /** What a model may use: the roomiest GPU less the display's share, the GPU share of unified memory, or RAM less the OS's. */
  budget: { bytes: number; placement: RecommendationPlacement };
  tasks: TaskRecommendation[];
  /** Picture tasks: creating from text and editing a given photo. */
  imageTasks: ImageTaskRecommendation[];
  /**
   * A task whose pick moved past the model the user has for it: the machine
   * changed (`hardware`) or a newer list ranks a better one (`feed`). Only
   * upgrades, only once: dismissing one keeps its pick as seen.
   */
  nudges: UpgradeNudge[];
}

/**
 * One picture model at one quant. Picked by memory alone: no seconds-per-image
 * figure is claimed until one is measured, so there is no speed here.
 */
export interface ImageRecommendedOption {
  modelId: string;
  name: string;
  owner: string;
  /** Hugging Face repo, `owner/name`. */
  repo: string;
  /** The model's license, from its model card. */
  license: string;
  capabilities: import('./engine.js').ImageCapability[];
  /** The engine's companion set; `engineDownloadImageCompanions` fetches it once the weights are on disk. */
  companionSet: string;
  quant: string;
  /** The label `engineDownloadModel(repo, label)` takes. */
  downloadLabel: string;
  files: string[];
  weightsBytes: number;
  /** Text encoders and VAE, before counting any already on disk. */
  companionBytes: number;
  /** Weights and companions together. */
  downloadBytes: number;
  /** What the device needs: every file plus working buffers, or with offload the largest file plus working buffers. An estimate. */
  memoryBytes: number;
  headroomBytes: number;
  placement: RecommendationPlacement;
  /** Fits only with the model's `offloadToCpu` preset on: set it when installing. */
  offloadToCpu: boolean;
  fit: RecommendationFit;
  /** How long one picture or clip takes, when something measured it. Never an estimate. */
  time?: ImageTime;
}

/**
 * Seconds for one picture or clip.
 * - `measuredHere`: the median of this machine's own, at the sizes and steps they were made at.
 * - `measured`: one run on this class of hardware, at `width` x `height` and `steps`.
 */
export interface ImageTime {
  seconds: number;
  basis: 'measuredHere' | 'measured';
  /** Pictures a `measuredHere` figure is the median of. */
  samples?: number;
  width?: number;
  height?: number;
  steps?: number;
}

export interface ImageTaskRecommendation {
  task: 'imageCreate' | 'imageEdit' | 'videoCreate';
  label: string;
  capability: import('./engine.js').ImageCapability;
  /** The first candidate that fits, best first (from system RAM, the smallest that fits); `null` when none does. */
  pick: ImageRecommendedOption | null;
  /** Each candidate at the quant it would be offered at, best first. */
  options: ImageRecommendedOption[];
}

export interface UpgradeNudge {
  task: RecommendationTask;
  label: string;
  reason: 'hardware' | 'feed';
  /** The model the user has for this task now. */
  haveModelId: string;
  haveName: string;
}
