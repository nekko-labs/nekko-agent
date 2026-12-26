import type { ImageRecommendedOption } from '@nekko-agent/shared';
import { tx, msg } from '../../texts.js';

/** One line on what each set-up picture or video model is good at, by its id in the recommendation list. */
const BLURB: Record<string, string> = {
  'qwen-image': msg('Best quality, and good at lettering inside pictures.'),
  'z-image-turbo': msg('Fast, with natural-looking pictures.'),
  'flux2-klein-4b': msg('Small and quick, and it can also edit photos.'),
  'qwen-image-edit-2511': msg('Precise edits that follow your instructions.'),
  'wan2.2-ti2v-5b': msg('Short video clips from a description or a first picture.'),
};

/** What a set-up model is for, in words: its own line, or what its capabilities say when it has none yet. */
export function pictureModelBlurb(o: Pick<ImageRecommendedOption, 'modelId' | 'capabilities'>): string {
  if (BLURB[o.modelId]) return tx(BLURB[o.modelId]);
  if (o.capabilities.includes('video')) return tx('Makes short video clips.');
  return o.capabilities.includes('edit') ? tx('Creates and edits pictures.') : tx('Creates pictures from a description.');
}

/** "25 s", "2.5 min", "12 min": a picture takes seconds, a clip minutes. */
export function durationText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = seconds / 60;
  return tx('{n} min', { n: minutes < 10 ? Math.round(minutes * 10) / 10 : Math.round(minutes) });
}

/**
 * How long a picture or clip takes, in words, when the recommendation has a
 * measured figure. "here" is this machine's own pictures; `~` marks a run on
 * the same kind of hardware. Nothing is said when nothing was measured.
 */
export function pictureTimeText(o: Pick<ImageRecommendedOption, 'capabilities' | 'time'>): { text: string; title: string } | null {
  const t = o.time;
  if (!t || !(t.seconds > 0)) return null;
  const clip = o.capabilities.includes('video') && !o.capabilities.includes('create');
  const time = durationText(t.seconds);
  if (t.basis === 'measuredHere') {
    const n = t.samples ?? tx('few');
    return clip
      ? { text: tx('{time} a clip here', { time }), title: tx('The median of the last {n} clips this computer made with it, at the sizes and steps you used, with the model already loaded.', { n }) }
      : { text: tx('{time} a picture here', { time }), title: tx('The median of the last {n} pictures this computer made with it, at the sizes and steps you used, with the model already loaded.', { n }) };
  }
  return {
    text: clip ? tx('~{time} a clip', { time }) : tx('~{time} a picture', { time }),
    title: t.width && t.height && t.steps
      ? tx('Measured on the same kind of hardware at {width}x{height} and {steps} steps, with the model already loaded. Yours may differ.', { width: t.width, height: t.height, steps: t.steps })
      : tx('Measured on the same kind of hardware, with the model already loaded. Yours may differ.'),
  };
}
