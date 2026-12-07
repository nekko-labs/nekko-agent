import type { HardwareMatch, LocalModel, RecommendedOption, Recommendations, Speed, SpeedBasis, TaskRecommendation } from '@nekko-agent/shared';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';

/**
 * The words for a recommendation. Every number says where it came from, and
 * the roughest figures say they are rough: a recommendation that over-promises
 * speed costs the user a long download for a model they will not use.
 */

/** A speed's figure, a plain-text reason, and (from daemons since 2026-12-05) the breakdown a hover shows. */
export interface SpeedText {
  text: string;
  title: string;
  tip?: SpeedTip;
}

/** What the average is made of, as a hover lays it out. */
export interface SpeedTip {
  heading: string;
  /** The reply it is the average over. */
  lead: string;
  rows: { label: string; value: string; basis?: string }[];
  /** Where the figures come from, and what they leave out. */
  notes: string[];
}

const BACKENDS: Record<string, string> = { cuda: 'CUDA', vulkan: 'Vulkan', metal: 'Metal', hip: 'ROCm', cpu: 'CPU' };
const VENDORS: Record<string, string> = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple' };
const backendName = (b: string) => BACKENDS[b] ?? b;
/** `vulkan:nvidia` (a calibration measured only on NVIDIA cards) reads "Vulkan on NVIDIA". */
const calibrationName = (b: string) => {
  const [backend, vendors] = b.split(':');
  return vendors ? `${backendName(backend)} on ${vendors.split('+').map(v => VENDORS[v] ?? v).join(' and ')}` : backendName(backend);
};
const whole = (n: number) => Math.round(n).toLocaleString('en-US');
const rate = (n: number) => (n >= 10 ? whole(n) : n.toFixed(1));
const seconds = (s: number) => (s < 1 ? `${s.toFixed(2)} s` : s < 10 ? `${s.toFixed(1)} s` : `${whole(s)} s`);

function basisWords(basis: SpeedBasis, samples?: number): string {
  switch (basis) {
    case 'measuredHere':
      return `measured here, the median of your last ${samples ?? 'few'} replies`;
    case 'measured':
      return 'measured with this file on this kind of hardware';
    case 'estimated':
      return 'estimated';
    case 'estimatedBorrowed':
      return 'estimated, rough';
  }
}

/**
 * The figure a speed shows: the average over a typical reply when the daemon
 * gave one (the time to read the prompt counted in), else decode alone. `~`
 * marks an estimate, "here" what this machine measured, "rough" a figure
 * calibrated on other hardware or a build sized from its name.
 */
export function speedFigure(s: Speed, hardware?: Pick<HardwareMatch, 'device'>): SpeedText {
  const d = s.detail;
  const n = rate(s.averageTokensPerSecond ?? s.tokensPerSecond);
  const measured = (b?: SpeedBasis) => b === 'measuredHere' || b === 'measured';
  const exact = measured(s.basis) && (s.averageTokensPerSecond == null || measured(d?.prefill?.basis));
  const rough = s.basis === 'estimatedBorrowed' || d?.prefill?.basis === 'estimatedBorrowed' || d?.build === 'name';
  const text = `${exact ? '' : '~'}${n} tok/s${s.basis === 'measuredHere' ? ' here' : ''}${rough ? ', rough' : ''}`;
  if (!d) return { text, title: legacyTitle(s) };

  const r = d.reply;
  const rows: SpeedTip['rows'] = [];
  if (s.averageTokensPerSecond != null && d.replySeconds != null) {
    rows.push({ label: 'Whole reply', value: `${seconds(d.replySeconds)}, ${n} tok/s on average` });
  }
  if (d.prefill && d.firstTokenSeconds != null) {
    rows.push({
      label: 'Reading the prompt',
      value: `${rate(d.prefill.tokensPerSecond)} tok/s, ${seconds(d.firstTokenSeconds)} to the first word`,
      basis: basisWords(d.prefill.basis, d.prefill.samples),
    });
  } else {
    rows.push({ label: 'Reading the prompt', value: 'unknown for this device, so not counted' });
  }
  const start = rate(s.tokensPerSecond), deep = rate(d.decodeAtContext);
  rows.push({
    label: 'Writing',
    value: s.basis === 'measuredHere' || start === deep
      ? `${start} tok/s`
      : `${start} tok/s at the start, ${deep} at ${formatTokens(r.contextTokens + r.promptTokens)} of conversation`,
    basis: basisWords(s.basis, s.samples),
  });

  const notes: string[] = [];
  const device = d.placement === 'cpu' ? 'System RAM' : hardware?.device ?? d.hardware ?? 'This GPU';
  const facts = [
    backendName(d.backend),
    d.bandwidthGBps ? `${whole(d.bandwidthGBps)} GB/s of memory bandwidth${d.bandwidthProbed ? ' (read from this machine)' : d.placement === 'cpu' ? ' (assumed)' : ''}` : '',
    d.tflops ? `${d.tflops} TFLOPS` : '',
  ].filter(Boolean);
  notes.push(`${device}: ${facts.join(', ')}. Writing is bound by memory bandwidth, reading by compute; both are calibrated on our llama.cpp benchmarks.`);
  if (d.cpuShare) notes.push(`Does not all fit on the graphics card: about ${Math.round(d.cpuShare * 100)}% of it runs from system RAM, which is what slows it.`);
  else if (d.placement === 'cpu' && hardware?.device) notes.push('Too big for the graphics card, so this is the speed from system RAM.');
  if (d.borrowedFrom) notes.push(`Not measured on hardware like this yet: calibrated on ${calibrationName(d.borrowedFrom)}.`);
  if (d.build === 'name') notes.push('A mixture of experts sized from its name: the experts each word uses are read from it, not from the file.');
  if (d.build === 'size') notes.push('Sized from the file: the model is not in our list, so the conversation\'s own memory reads are not counted.');
  notes.push('Without speculative decoding, which Nekko turns on by default: replies that repeat text (code edits) write several times faster.');

  const heading = `${exact ? '' : 'About '}${n} tokens a second`;
  const lead = `A typical reply: reading ${whole(r.promptTokens)} new tokens, then writing ${whole(r.replyTokens)}, ${formatTokens(r.contextTokens)} into a conversation.`;
  const title = [heading, lead, ...rows.map(x => `${x.label}: ${x.value}${x.basis ? ` (${x.basis})` : ''}`), ...notes].join('\n');
  return { text, title, tip: { heading, lead, rows, notes } };
}

/** The reason under a decode-only figure, as daemons before the breakdown answered. */
function legacyTitle(s: Speed): string {
  switch (s.basis) {
    case 'measuredHere':
      return `The median of your last ${s.samples ?? 'few'} replies with this file on this machine.`;
    case 'measured':
      return 'Measured with this exact file on this kind of hardware.';
    case 'estimated':
      return "Estimated from this hardware's memory bandwidth, calibrated on measurements with the same engine backend.";
    case 'estimatedBorrowed':
      return "Estimated from this hardware's memory bandwidth, calibrated on a different kind of GPU. Not yet measured on hardware like this.";
  }
}

/** "~117 tok/s" and why the reader should believe it, or nothing to show. */
export function speedText(
  option: RecommendedOption,
  task: TaskRecommendation,
  hardware: Recommendations['hardware'],
): SpeedText | null {
  if (task.minTokensPerSecond == null) return null;
  const s = option.speed;
  if (!s) {
    return hardware.classId
      ? null
      : { text: 'speed unknown', title: `${hardware.device ?? 'This GPU'} is not in the speed table yet, so no figure is guessed.` };
  }
  if (s.detail) return speedFigure(s, hardware);
  const n = Math.round(s.tokensPerSecond);
  switch (s.basis) {
    case 'measuredHere':
      return { text: `${n} tok/s here`, title: `The median of your last ${s.samples ?? 'few'} replies with this file on this machine.` };
    case 'measured':
      return { text: `${n} tok/s`, title: 'Measured with this exact file on this kind of hardware.' };
    case 'estimated':
      return { text: `~${n} tok/s`, title: "Estimated from this hardware's memory bandwidth, calibrated on measurements with the same engine backend." };
    case 'estimatedBorrowed':
      return { text: `~${n} tok/s, rough`, title: "Estimated from this hardware's memory bandwidth, calibrated on a different kind of GPU. Not yet measured on hardware like this." };
  }
}

/** "4.2 GB of 31 GB" with the placement the budget is measured in. */
export function memoryText(option: RecommendedOption, budget: Recommendations['budget']): string {
  return `${formatBytes(option.memoryBytes)} of ${formatBytes(budget.bytes)}`;
}

export function fitText(option: RecommendedOption): { text: string; title: string } {
  return option.fit === 'fits'
    ? { text: 'Fits', title: `Leaves ${formatBytes(option.headroomBytes)} for longer conversations and other programs.` }
    : { text: 'Tight fit', title: `Leaves ${formatBytes(option.headroomBytes)}: it runs, with little to spare.` };
}

/** One line on what the picks were made for. */
export function hardwareText(recs: Recommendations): string {
  const where =
    recs.budget.placement === 'unified'
      ? 'of unified memory'
      : recs.budget.placement === 'gpu'
        ? 'of GPU memory'
        : 'of RAM';
  const backend = { cuda: 'CUDA', vulkan: 'Vulkan', metal: 'Metal', hip: 'ROCm', cpu: 'CPU only' }[recs.hardware.backend] ?? recs.hardware.backend;
  return [recs.hardware.device ?? 'No GPU found', backend, `${formatBytes(recs.budget.bytes)} ${where} for models`].join(' · ');
}

const base = (p: string) => p.split(/[\\/]/).pop()?.toLowerCase() ?? '';

/** Already on this machine: its weights file is in the library. */
export function isDownloaded(option: Pick<RecommendedOption, 'files'>, models: Pick<LocalModel, 'path'>[]): boolean {
  const weights = base(option.files[0] ?? '');
  return !!weights && models.some(m => base(m.path) === weights);
}

/** "16 GB GPU", "96 GB of unified memory", "64 GB of RAM": the machine as a nudge names it. */
export function deviceText(recs: Recommendations): string {
  const gb = `${Math.round(recs.hardware.memoryBytes / 1024 ** 3)} GB`;
  return recs.budget.placement === 'gpu' ? `${gb} GPU` : recs.budget.placement === 'unified' ? `${gb} of unified memory` : `${gb} of RAM`;
}

/** The nudge card's title: one task names it, several are "better models". */
export function nudgeTitle(recs: Recommendations): string {
  const n = recs.nudges;
  const hardware = n.some(x => x.reason === 'hardware');
  if (n.length === 1) {
    const what = `A better ${n[0].label.toLowerCase()} model`;
    return hardware ? `${what} now fits your ${deviceText(recs)}` : `${what} is in this version's list for your ${deviceText(recs)}`;
  }
  return hardware ? `Better models now fit your ${deviceText(recs)}` : `Better models in this version's list for your ${deviceText(recs)}`;
}
