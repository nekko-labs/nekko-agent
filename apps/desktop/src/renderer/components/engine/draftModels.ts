import type { LocalModel } from '@nekko-agent/shared';

/** `Qwen_Qwen3.8 27B` is how LM Studio's conversion names it. */
const GGUF_TARGET = /^(?:Qwen_)?Qwen3\.8[- ]27B$/i;
const GGUF_HEAD = /^Qwen3\.8[- ]27B-DFlash2$/i;
const MLX_TARGET = /^(?:mlx-community_)?Qwen3\.8-27B(?:-4bit|-8bit|-bf16|-MLX-8bit)?$/;
const MLX_HEAD = /^(?:(?:incoai|z-lab)_)?Qwen3\.8-27B-DFlash2$/;

/** A full MLX folder, a managed owner_repo folder, or a Hugging Face snapshot. */
function mlxFolderName(path: string, snapshotOwner: RegExp): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const repo = parts.at(-3);
  if (parts.at(-2) === 'snapshots' && repo && snapshotOwner.test(repo)) return repo.replace(snapshotOwner, '');
  return parts.at(-1) ?? '';
}

/** Recognition from library metadata, not a hash or a substitute for runtime validation. */
export function isStockDflash2Target(model: LocalModel): boolean {
  if (model.readable === false || model.format === 'safetensors') return false;
  if (model.format === 'mlx') {
    return model.mlxRunnable === true && model.architecture === 'qwen3_5' && model.modality === 'vision' &&
      MLX_TARGET.test(mlxFolderName(model.path, /^models--mlx-community--/));
  }
  // 64 blocks, or 65 when the conversion kept the MTP layer (LM Studio's does).
  const blocks = model.layers === 64 || (model.layers === 65 && model.mtpLayers === 1);
  return model.architecture === 'qwen35' && blocks && GGUF_TARGET.test(model.name);
}

/** The GGUF header says `dflash`; MLX can say `qwen3` and is classified from its config. */
export function dflash2DraftName(model: LocalModel): string | undefined {
  if (model.readable === false || model.format === 'safetensors') return undefined;
  if (model.format === 'mlx') {
    if (model.modality !== 'draft' || model.mlxRunnable !== true) return undefined;
    const folder = mlxFolderName(model.path, /^models--(?:incoai|z-lab)--/);
    return MLX_HEAD.test(folder) ? 'Qwen3.8-27B-DFlash2' : undefined;
  }
  return model.architecture === 'dflash' && GGUF_HEAD.test(model.name) ? model.name : undefined;
}

/** A DSpine drafter folder (safetensors, `draft` modality) made for this GGUF target: a Qwen-family file with the block count it was trained against (a conversion that kept the MTP layer counts one more). */
function dspineFits(target: LocalModel, draft: LocalModel): boolean {
  if ((target.format ?? 'gguf') !== 'gguf' || target.readable === false || draft.draftTargetLayers === undefined) return false;
  if (!['qwen35', 'qwen3', 'qwen4exp'].includes(target.architecture ?? '')) return false;
  const blocks = (target.layers ?? 0) - (target.mtpLayers ?? 0);
  return target.layers === draft.draftTargetLayers || blocks === draft.draftTargetLayers;
}

export function draftModelCandidates(target: LocalModel, models: LocalModel[]): LocalModel[] {
  const stock = isStockDflash2Target(target);
  const format = target.format ?? 'gguf';
  return models.filter((draft) => {
    // flyx reads a DSpine folder beside a GGUF it was made for, and nothing else does.
    if (draft.format === 'safetensors' && draft.modality === 'draft') return draft.id !== target.id && dspineFits(target, draft);
    if (draft.id === target.id || (draft.format ?? 'gguf') !== format) return false;
    // A head is bound to one target. Never admit it through the ordinary-draft heuristic.
    if (/dflash/i.test(draft.architecture ?? '') || (format === 'mlx' && draft.modality === 'draft')) {
      return stock && !!dflash2DraftName(draft);
    }
    // Google's Gemma 4 drafter names its target's architecture (`gemma4-assistant`).
    if (target.architecture && draft.architecture === `${target.architecture}-assistant`) return true;
    // Ordinary drafts keep the same architecture, type and quarter-size rule.
    return !!target.architecture && draft.architecture === target.architecture &&
      (draft.modality === 'draft' || draft.modality === 'chat' || !draft.modality) && draft.sizeBytes <= target.sizeBytes / 4;
  });
}
