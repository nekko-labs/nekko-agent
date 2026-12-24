import { tx } from '../../texts.js';

/**
 * The catalog's own label for a pick's build. The recommender names a build by
 * its quantization alone ("Q4_K_M"), but a repo that publishes several builds
 * of one quantization labels each with its variant ("Qwen3.8-27B-UD Q4_K_M"),
 * and a download asks by exact label. Matched by file first, then by label,
 * then by a label ending in the quantization; the pick's own label otherwise.
 */
export function catalogLabelFor(pick: { quant: string; files: string[] }, quants: ReadonlyArray<{ label: string; file: string }>): string {
  const base = (f: string) => f.split('/').pop()!.toLowerCase();
  const want = new Set(pick.files.map(base));
  return (
    quants.find((q) => want.has(base(q.file)))?.label
    ?? quants.find((q) => q.label === pick.quant)?.label
    ?? quants.find((q) => q.label.toUpperCase().endsWith(` ${pick.quant.toUpperCase()}`))?.label
    ?? pick.quant
  );
}

/** `catalogLabelFor` against the live catalog: what to pass to `engineDownloadModel` for a recommendation. */
export async function resolveCatalogLabel(repo: string, quant: string, files: string[]): Promise<string> {
  const model = await window.nekko.engineCatalogModel(repo).catch(() => null);
  return catalogLabelFor({ quant, files }, model?.quants ?? []);
}

/** Why a download stopped, as a sentence: the raw network words mean nothing to a reader. */
export function stoppedReason(message: string): string {
  if (/^(terminated|fetch failed)\.?$/i.test(message.trim())) return tx('The connection was lost.');
  return /[.!?]$/.test(message.trim()) ? message.trim() : `${message.trim()}.`;
}
