/**
 * Fit-planning types: what we know about a model, what the machine has, and the
 * projection that answers "will this fit, where will it run, and why".
 *
 * The math lives in the engine (crates/nekko-engine/src/capacity.rs). These are
 * the contracts that travel between it, what gathers the facts, and the renderer
 * that draws the result.
 *
 * Every optional field is optional on purpose. A missing field means the planner
 * answers `unknown` rather than inventing a number, which matters more here than
 * anywhere else in the app: a confident wrong VRAM figure costs the user a long
 * load and their trust in every figure after it.
 */

/** KV-cache element type. Halving the element halves the cache. */
export type KvCacheDtype = 'f16' | 'q8_0' | 'q4_0' | 'fp8';

/**
 * The KV cache the built-in engine (llama.cpp) loads with unless told
 * otherwise, on every backend but CUDA; mirrors `ENGINE_KV_CACHE_DTYPE` in
 * crates/nekko-engine/src/capacity.rs. Half the memory of f16 and the same
 * answers in our measurements (#3325, Metal). Read it through `engineKvDefault`.
 * Other runtimes set their cache server-wide and keep `DEFAULT_FIT_REQUEST`'s f16.
 */
export const ENGINE_KV_CACHE_DTYPE: KvCacheDtype = 'q8_0';

let engineBackend: string | undefined;

/**
 * Record the installed engine's backend (`EngineStatus.install.backend`), which
 * its defaults follow. Set wherever the renderer reads the engine status.
 */
export function setEngineBackend(backend: string | undefined): void {
  engineBackend = backend;
}

/**
 * The KV cache the built-in engine loads with on `backend` unless told
 * otherwise: f16 on CUDA, where q8_0 cost up to 7% of decode speed (#3825), else
 * `ENGINE_KV_CACHE_DTYPE`. Mirrors `engine_kv_default_for` in capacity.rs.
 */
export function engineKvDefault(backend: string | undefined = engineBackend): KvCacheDtype {
  return backend === 'cuda' ? 'f16' : ENGINE_KV_CACHE_DTYPE;
}

/**
 * Whether the built-in engine attaches a stock model's DFlash2 drafter when a
 * load names no draft: on CUDA only (`crates/nekko-engine/src/drafters.rs`).
 */
export function engineDraftsByDefault(backend: string | undefined = engineBackend): boolean {
  return backend === 'cuda';
}

/** What we know about a model, normalized across runtimes. */
export interface ModelFacts {
  id: string;
  providerId: string;
  /** Weights on disk / as loaded. The honest number, never paramCount x bits. */
  weightsBytes?: number;
  /** Transformer block count. */
  layers?: number;
  /** KV head count. Grouped-query models have fewer of these than attention heads. */
  kvHeads?: number;
  /** Per-head dimension, embeddingLength / attentionHeadCount. */
  headDim?: number;
  /** The model's own maximum context. */
  maxContext?: number;
  /** e.g. "Q4_K_M", "fp8". Display only, never used to infer size. */
  quantization?: string;
  /** e.g. "8B". Display only. */
  parameterSize?: string;
  /** Currently resident in memory. */
  loaded?: boolean;
  /** Measured VRAM while resident, when the runtime reports it. */
  vramBytes?: number;
  /** Context it was actually loaded with. */
  loadedContext?: number;
}

/**
 * What the weights are made of, as shares of every tensor byte in the GGUF.
 * Experts are most of a mixture-of-experts model's bytes and few of its reads
 * per token, which is why they are the part worth moving to RAM.
 */
export interface WeightLayout {
  expertShare: number;
  ffnShare: number;
  /** Lookup tables llama.cpp can page from the file (`--lazy-mode`). */
  tableShare: number;
  experts?: number;
  expertsUsed?: number;
}

/** The load drawer's Hybrid presets. */
export type SplitPreset = 'custom' | 'fill' | 'experts' | 'coding' | 'context-ram';

/** One load in the load drawer's terms, for the placement planner. */
export interface PlacementRequest {
  runOn: 'gpu' | 'hybrid' | 'cpu';
  /** Context each session gets; the launch asks for this times `sessions`. */
  contextTokens: number;
  sessions: number;
  kvCacheDtype: KvCacheDtype;
  gpuLayers?: number;
  cpuMoeLayers?: number;
  cpuFfnLayers?: number;
  kvOnGpu?: boolean;
  mmap?: boolean;
  pin?: boolean;
  tablesOnDisk?: boolean;
  moeCacheBytes?: number;
}

export interface PlacementShare {
  weightsBytes: number;
  kvCacheBytes: number;
  overheadBytes: number;
  /** RAM only: the GPU-resident part of a pinned file, held a second time. */
  pinnedBytes: number;
}

export interface PlacementPool {
  totalBytes: number;
  /** In use by everything else right now. */
  otherBytes: number;
  /** What this model may use (RAM keeps 2 GB back for the system). */
  availBytes: number;
  model: PlacementShare;
}

/** Where every byte of a load lands: graphics memory, system memory or the SSD. */
export interface PlacementPlan {
  /** `disk`: it works, reading some weights from the SSD as needed. */
  verdict: 'fits' | 'tight' | 'disk' | 'wont-load' | 'unknown';
  reason?: 'vram' | 'ram' | 'context-over-max' | 'missing-metadata';
  shortByBytes?: number;
  /** One pool (Apple Silicon): `vram` is the whole of it and `ram` holds only paged tables. */
  unified: boolean;
  deviceName: string | null;
  vram: PlacementPool;
  ram: PlacementPool;
  disk: { tableBytes: number; overflowBytes: number };
  /** VRAM left after the load and its margin, for the expert cache. */
  spareVramBytes: number;
}

export type RecommendGoal = 'speed' | 'context' | 'fill';

/** The solver's pick, with one plain sentence per choice. */
export interface Recommendation {
  request: Required<PlacementRequest>;
  plan: PlacementPlan;
  why: Array<{ field: string; value: string; sentence: string }>;
}


export interface FitRequest {
  contextTokens: number;
  parallelSlots: number;
  kvCacheDtype: KvCacheDtype;
  /** 0..1 share of layers placed on the GPU. 1 means all of them. */
  gpuLayerFraction: number;
}

export const DEFAULT_FIT_REQUEST: FitRequest = {
  contextTokens: 8192,
  parallelSlots: 1,
  kvCacheDtype: 'f16',
  gpuLayerFraction: 1,
};

export type FitVerdict = 'fits' | 'tight' | 'spills' | 'wont-load' | 'unknown';

export type FitReasonCode =
  | 'missing-metadata'
  | 'context-over-max'
  | 'kv-cache-dominates'
  | 'weights-exceed-device'
  | 'exceeds-total-memory'
  | 'headroom-thin'
  | 'unified-memory'
  | 'multi-device-not-pooled'
  | 'no-gpu'
  | 'partial-offload';

/**
 * A structured reason. The UI writes the sentence; we supply the numbers, so the
 * wording can change without touching the planner and the numbers can't drift
 * from the prose describing them.
 */
export interface FitReason {
  code: FitReasonCode;
  /** Bytes the reason is about, when it is about bytes. */
  bytes?: number;
  /** Share of the budget, 0-100. */
  sharePct?: number;
  /** Detail for codes that need one (a device name, a missing field name). */
  detail?: string;
}

/** A one-click fix. `apply` is a partial FitRequest to merge into the current one. */
export interface FitSuggestion {
  label: string;
  savesBytes?: number;
  apply?: Partial<FitRequest>;
  /** Suggests loading a different model id instead (usually a smaller quant). */
  alternateModelId?: string;
}

export interface FitPlan {
  verdict: FitVerdict;
  weightsBytes: number;
  kvCacheBytes: number;
  overheadBytes: number;
  requiredBytes: number;
  /** The device the plan is measured against; null when there is no GPU. */
  deviceName: string | null;
  deviceTotalBytes: number;
  deviceFreeBytes: number;
  /** Estimated layers resident on the GPU, and the model's total. */
  gpuLayers?: number;
  totalLayers?: number;
  /** Bytes expected to land in system RAM instead of VRAM. */
  spillBytes: number;
  reasons: FitReason[];
  suggestions: FitSuggestion[];
}

/**
 * The simple surface's answer.
 *
 * `request` is what to load with, `plan` is the projection those settings
 * produce, and the two sentences are what the user reads instead of the numbers.
 * The prose deliberately names memory rather than tokens per second: we can
 * measure the first and would be inventing the second.
 */
export interface AutoFitSummary {
  request: FitRequest;
  plan: FitPlan;
  /** One sentence naming what was chosen. */
  headline: string;
  /** One sentence naming what it costs, in memory left over. */
  tradeoff: string;
  /** Why not something larger, when something had to be given up. */
  compromises: string[];
}
