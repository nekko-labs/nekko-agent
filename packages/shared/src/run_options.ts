/**
 * Run options catalog: a curated, pinned list of the ways to run a base model.
 *
 * Each entry has a combo id (`<model>/<engine>/<drafter>`), what to download,
 * which engine runs it, and a short label. The combo id is the key the
 * benchmarks feed uses for numbers, risks and picks.
 *
 * The catalog is pinned in the daemon (`crates/nekko-engine/src/run_options.rs`);
 * the renderer reads it through the `engine:runOptions` channel. A changed
 * benchmarks feed can never make Nekko download or run anything new.
 */

/** The key for a base model, independent of file or quantization. */
export type ModelKey = 'qwen3.8-27b';

/** The engine a combo runs on. `flyx` is the new NVIDIA-optimized engine. */
export type RunEngineId = 'llama' | 'flyx' | 'basalt' | 'mlx';

/**
 * The drafter variant for a combo.
 *
 * - `none`: no speculative decoding.
 * - `mtp`: the model's own Multi-Token Prediction layers (and n-gram lookup
 *   where the engine adds it).
 * - `dflash2`: z-lab's DFlash2 head GGUF.
 * - `dspine`: tencent's DSpine checkpoint folder.
 * - `pack`: Basalt's own integrated pack (carries its own drafters).
 */
export type DrafterId = 'none' | 'mtp' | 'dflash2' | 'dspine' | 'pack';

/**
 * A combo id: `<model>/<engine>/<drafter>` (lowercase).
 *
 * Examples: `qwen3.8-27b/flyx/dspine`, `qwen3.8-27b/llama/mtp`.
 */
export type ComboId = string;

/** One downloadable asset for a run option. */
export interface RunOptionAsset {
  /** Hugging Face `owner/repo`. */
  repo: string;
  /**
   * Pinned HF commit SHA (40-hex). The download URL uses `/resolve/<revision>/`
   * so the sha256 check is meaningful. Absent for placeholder entries.
   */
  revision?: string;
  /**
   * A specific file within the repo. Absent for folder downloads (e.g. DSpine),
   * where the entire repo folder is downloaded.
   */
  file?: string;
  /**
   * SHA-256 (LFS oid) of the file, when `file` is set and the file is an LFS
   * object. Not set for folder downloads or plain-git files.
   */
  sha256?: string;
  /** Size on disk in bytes (exact, from the LFS metadata). */
  sizeBytes: number;
}

/**
 * One way to run a base model: the base download, optionally a drafter download,
 * the engine that runs it, and a short label.
 *
 * The daemon exposes the catalog through `engine:runOptions`.
 */
export interface RunOption {
  /** `<model>/<engine>/<drafter>` (lowercase). */
  id: ComboId;
  /** Base model key (e.g. `qwen3.8-27b`). */
  model: ModelKey;
  /** The engine this option runs on. */
  engine: RunEngineId;
  /** The drafter used (or `none`). */
  drafter: DrafterId;
  /** Short label for display, e.g. "Base + DSpine". */
  label: string;
  /** What to download for the base model. */
  base: RunOptionAsset;
  /**
   * What to download for the drafter, when `drafter` is not `none`.
   * Absent when no separate drafter download is needed (e.g. `mtp` uses
   * the model's own layers).
   */
  extra?: RunOptionAsset;
  /**
   * Whether Nekko can run this combo right now. False when the engine is
   * not yet integrated (e.g. Basalt, #3495): the combo is listed so the UI
   * can show it as coming soon, but no download or load is offered.
   */
  runnable: boolean;
}

/**
 * Derive the run-options model key from a Hugging Face repo id and optional
 * display name. Returns null when neither contains a recognized model pattern.
 *
 * "lmstudio-community/Qwen3.8-27B-GGUF", "Qwen3.8-27B" -> "qwen3.8-27b"
 */
export function modelKeyOf(modelId: string, name?: string): ModelKey | null {
  const text = `${modelId} ${name ?? ''}`.toLowerCase();
  if (text.includes('qwen3.8-27b') || text.includes('qwen3.8 27b')) return 'qwen3.8-27b';
  return null;
}
