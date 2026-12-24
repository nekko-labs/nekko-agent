import type { HardwareMatch, LocalModel, RecommendedOption, Recommendations, Speed, SpeedBasis, TaskRecommendation } from '@nekko-agent/shared';
import { formatBytes, formatTokens } from '../runtimes/verdict.js';
import { tx } from '../../texts.js';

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
  if (!vendors) return backendName(backend);
  const names = vendors.split('+').map(v => VENDORS[v] ?? v);
  return tx('{backend} on {vendors}', { backend: backendName(backend), vendors: names.reduce((all, last) => tx('{names} and {last}', { names: all, last })) });
};
const whole = (n: number) => Math.round(n).toLocaleString('en-US');
const rate = (n: number) => (n >= 10 ? whole(n) : n.toFixed(1));
const seconds = (s: number) => (s < 1 ? `${s.toFixed(2)} s` : s < 10 ? `${s.toFixed(1)} s` : `${whole(s)} s`);

function basisWords(basis: SpeedBasis, samples?: number): string {
  switch (basis) {
    case 'measuredHere':
      return tx('measured here, the median of your last {n} replies', { n: samples ?? tx('few') });
    case 'measured':
      return tx('measured with this file on this kind of hardware');
    case 'estimated':
      return tx('estimated');
    case 'estimatedBorrowed':
      return tx('estimated, rough');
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
  const text = `${exact ? '' : '~'}${n} tok/s${s.basis === 'measuredHere' ? ` ${tx('here')}` : ''}${rough ? `, ${tx('rough')}` : ''}`;
  if (!d) return { text, title: legacyTitle(s) };

  const r = d.reply;
  const rows: SpeedTip['rows'] = [];
  if (s.averageTokensPerSecond != null && d.replySeconds != null) {
    rows.push({ label: tx('Whole reply'), value: tx('{time}, {n} tok/s on average', { time: seconds(d.replySeconds), n }) });
  }
  if (d.prefill && d.firstTokenSeconds != null) {
    rows.push({
      label: tx('Reading the prompt'),
      value: tx('{n} tok/s, {time} to the first word', { n: rate(d.prefill.tokensPerSecond), time: seconds(d.firstTokenSeconds) }),
      basis: basisWords(d.prefill.basis, d.prefill.samples),
    });
  } else {
    rows.push({ label: tx('Reading the prompt'), value: tx('unknown for this device, so not counted') });
  }
  const start = rate(s.tokensPerSecond), deep = rate(d.decodeAtContext);
  rows.push({
    label: tx('Writing'),
    value: s.basis === 'measuredHere' || start === deep
      ? `${start} tok/s`
      : tx('{start} tok/s at the start, {deep} at {tokens} of conversation', { start, deep, tokens: formatTokens(r.contextTokens + r.promptTokens) }),
    basis: basisWords(s.basis, s.samples),
  });

  const notes: string[] = [];
  const device = d.placement === 'cpu' ? tx('System RAM') : hardware?.device ?? d.hardware ?? tx('This GPU');
  const facts = [
    backendName(d.backend),
    d.bandwidthGBps ? `${tx('{n} GB/s of memory bandwidth', { n: whole(d.bandwidthGBps) })}${d.bandwidthProbed ? ` ${tx('(read from this machine)')}` : d.placement === 'cpu' ? ` ${tx('(assumed)')}` : ''}` : '',
    d.tflops ? `${d.tflops} TFLOPS` : '',
  ].filter(Boolean);
  notes.push(`${device}: ${facts.join(', ')}. ${tx('Writing is bound by memory bandwidth, reading by compute; both are calibrated on our llama.cpp benchmarks.')}`);
  if (d.cpuShare) notes.push(tx('Does not all fit on the graphics card: about {n}% of it runs from system RAM, which is what slows it.', { n: Math.round(d.cpuShare * 100) }));
  else if (d.placement === 'cpu' && hardware?.device) notes.push(tx('Too big for the graphics card, so this is the speed from system RAM.'));
  if (d.borrowedFrom) notes.push(tx('Not measured on hardware like this yet: calibrated on {hardware}.', { hardware: calibrationName(d.borrowedFrom) }));
  if (d.build === 'name') notes.push(tx('A mixture of experts sized from its name: the experts each word uses are read from it, not from the file.'));
  if (d.build === 'size') notes.push(tx("Sized from the file: the model is not in our list, so the conversation's own memory reads are not counted."));
  notes.push(tx('Without speculative decoding, which Nekko turns on by default: replies that repeat text (code edits) write several times faster.'));

  const heading = exact ? tx('{n} tokens a second', { n }) : tx('About {n} tokens a second', { n });
  const lead = tx('A typical reply: reading {read} new tokens, then writing {write}, {context} into a conversation.', { read: whole(r.promptTokens), write: whole(r.replyTokens), context: formatTokens(r.contextTokens) });
  const title = [heading, lead, ...rows.map(x => `${x.label}: ${x.value}${x.basis ? ` (${x.basis})` : ''}`), ...notes].join('\n');
  return { text, title, tip: { heading, lead, rows, notes } };
}

/** The reason under a decode-only figure, as daemons before the breakdown answered. */
function legacyTitle(s: Speed): string {
  switch (s.basis) {
    case 'measuredHere':
      return tx('The median of your last {n} replies with this file on this machine.', { n: s.samples ?? tx('few') });
    case 'measured':
      return tx('Measured with this exact file on this kind of hardware.');
    case 'estimated':
      return tx("Estimated from this hardware's memory bandwidth, calibrated on measurements with the same engine backend.");
    case 'estimatedBorrowed':
      return tx("Estimated from this hardware's memory bandwidth, calibrated on a different kind of GPU. Not yet measured on hardware like this.");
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
      : { text: tx('speed unknown'), title: tx('{device} is not in the speed table yet, so no figure is guessed.', { device: hardware.device ?? tx('This GPU') }) };
  }
  if (s.detail) return speedFigure(s, hardware);
  const n = Math.round(s.tokensPerSecond);
  switch (s.basis) {
    case 'measuredHere':
      return { text: tx('{n} tok/s here', { n }), title: tx('The median of your last {n} replies with this file on this machine.', { n: s.samples ?? tx('few') }) };
    case 'measured':
      return { text: `${n} tok/s`, title: tx('Measured with this exact file on this kind of hardware.') };
    case 'estimated':
      return { text: `~${n} tok/s`, title: tx("Estimated from this hardware's memory bandwidth, calibrated on measurements with the same engine backend.") };
    case 'estimatedBorrowed':
      return { text: tx('~{n} tok/s, rough', { n }), title: tx("Estimated from this hardware's memory bandwidth, calibrated on a different kind of GPU. Not yet measured on hardware like this.") };
  }
}

/** "4.2 GB of 31 GB" with the placement the budget is measured in. */
export function memoryText(option: RecommendedOption, budget: Recommendations['budget']): string {
  return tx('{used} of {total}', { used: formatBytes(option.memoryBytes), total: formatBytes(budget.bytes) });
}

export function fitText(option: RecommendedOption): { text: string; title: string } {
  return option.fit === 'fits'
    ? { text: tx('Fits'), title: tx('Leaves {size} for longer conversations and other programs.', { size: formatBytes(option.headroomBytes) }) }
    : { text: tx('Tight fit'), title: tx('Leaves {size}: it runs, with little to spare.', { size: formatBytes(option.headroomBytes) }) };
}

/** One line on what the picks were made for. */
export function hardwareText(recs: Recommendations): string {
  const size = formatBytes(recs.budget.bytes);
  const room =
    recs.budget.placement === 'unified'
      ? tx('{size} of unified memory for models', { size })
      : recs.budget.placement === 'gpu'
        ? tx('{size} of GPU memory for models', { size })
        : tx('{size} of RAM for models', { size });
  const backend = { cuda: 'CUDA', vulkan: 'Vulkan', metal: 'Metal', hip: 'ROCm', cpu: tx('CPU only') }[recs.hardware.backend] ?? recs.hardware.backend;
  return [recs.hardware.device ?? tx('No GPU found'), backend, room].join(' · ');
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
  return recs.budget.placement === 'gpu' ? tx('{size} GPU', { size: gb }) : recs.budget.placement === 'unified' ? tx('{size} of unified memory', { size: gb }) : tx('{size} of RAM', { size: gb });
}

/** The nudge card's title: one task names it, several are "better models". */
export function nudgeTitle(recs: Recommendations): string {
  const n = recs.nudges;
  const hardware = n.some(x => x.reason === 'hardware');
  if (n.length === 1) {
    const vars = { task: n[0].label.toLowerCase(), device: deviceText(recs) };
    return hardware ? tx('A better {task} model now fits your {device}', vars) : tx("A better {task} model is in this version's list for your {device}", vars);
  }
  const vars = { device: deviceText(recs) };
  return hardware ? tx('Better models now fit your {device}', vars) : tx("Better models in this version's list for your {device}", vars);
}
