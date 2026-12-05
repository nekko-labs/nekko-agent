import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Speed, SpeedDetail } from '@nekko-agent/shared';
import { SpeedFigure, SpeedTipBody } from './SpeedFigure.js';
import { speedFigure } from './recommendationText.js';
import { speedQuery } from './ModelDetail.js';

// Gemma 4 12B Q4_K_M on an RTX 5090, as `machine:speedEstimates` answers it.
const detail: SpeedDetail = {
  reply: { promptTokens: 1000, replyTokens: 500, contextTokens: 8000 },
  decodeAtContext: 138,
  prefill: { tokensPerSecond: 8812, basis: 'estimated' },
  firstTokenSeconds: 0.11,
  replySeconds: 3.7,
  placement: 'gpu',
  backend: 'cuda',
  hardware: 'nvidia-rtx-5090',
  bandwidthGBps: 1792,
  tflops: 104.8,
  bytesPerToken: 7106037248,
  activeParams: 11.7e9,
  moe: false,
  build: 'feed',
};
const speed: Speed = { tokensPerSecond: 145, basis: 'estimated', averageTokensPerSecond: 134, detail };
const gpu = { device: 'NVIDIA GeForce RTX 5090' };

describe('a speed figure', () => {
  it('shows the average over a typical reply, marked as an estimate', () => {
    const s = speedFigure(speed, gpu);
    expect(s.text).toBe('~134 tok/s');
    expect(s.tip!.heading).toBe('About 134 tokens a second');
    expect(s.tip!.lead).toBe('A typical reply: reading 1,000 new tokens, then writing 500, 8k into a conversation.');
  });

  it('breaks the average into reading and writing, each with where it came from', () => {
    const rows = speedFigure(speed, gpu).tip!.rows;
    expect(rows.map(r => r.label)).toEqual(['Whole reply', 'Reading the prompt', 'Writing']);
    expect(rows[0].value).toBe('3.7 s, 134 tok/s on average');
    expect(rows[1]).toEqual({ label: 'Reading the prompt', value: '8,812 tok/s, 0.11 s to the first word', basis: 'estimated' });
    expect(rows[2].value).toBe('145 tok/s at the start, 138 at 9k of conversation');
  });

  it('names the hardware and calibration, and what the figure leaves out', () => {
    const notes = speedFigure(speed, gpu).tip!.notes;
    expect(notes[0]).toBe('NVIDIA GeForce RTX 5090: CUDA, 1,792 GB/s of memory bandwidth, 104.8 TFLOPS. Writing is bound by memory bandwidth, reading by compute; both are calibrated on our llama.cpp benchmarks.');
    expect(notes.at(-1)).toContain('Without speculative decoding');
    expect(notes.some(n => n.includes('calibrated on'))).toBe(true);
  });

  it('says rough for a borrowed calibration or a build sized from its name', () => {
    const borrowed = speedFigure({ ...speed, basis: 'estimatedBorrowed', detail: { ...detail, borrowedFrom: 'vulkan:nvidia' } }, gpu);
    expect(borrowed.text).toBe('~134 tok/s, rough');
    expect(borrowed.tip!.notes).toContain('Not measured on hardware like this yet: calibrated on Vulkan on NVIDIA.');
    const named = speedFigure({ ...speed, detail: { ...detail, build: 'name', moe: true } }, gpu);
    expect(named.text).toBe('~134 tok/s, rough');
  });

  it("is this machine's own when both parts were measured here", () => {
    const here: Speed = {
      ...speed, tokensPerSecond: 141.6, basis: 'measuredHere', samples: 12,
      detail: { ...detail, decodeAtContext: 141.6, prefill: { tokensPerSecond: 9100, basis: 'measuredHere', samples: 5 } },
    };
    const s = speedFigure(here, gpu);
    expect(s.text).toBe('134 tok/s here');
    expect(s.tip!.rows[2]).toMatchObject({ value: '142 tok/s', basis: 'measured here, the median of your last 12 replies' });
  });

  it('falls back to writing speed where reading is unknown', () => {
    const s = speedFigure({ tokensPerSecond: 21, basis: 'estimated', detail: { ...detail, prefill: undefined, firstTokenSeconds: undefined, replySeconds: undefined } });
    expect(s.text).toBe('~21 tok/s');
    expect(s.tip!.rows.map(r => r.label)).toEqual(['Reading the prompt', 'Writing']);
    expect(s.tip!.rows[0].value).toBe('unknown for this device, so not counted');
  });

  it('keeps the plain reason for an answer without a breakdown (an older daemon)', () => {
    const s = speedFigure({ tokensPerSecond: 117, basis: 'estimated' });
    expect(s).toEqual({ text: '~117 tok/s', title: "Estimated from this hardware's memory bandwidth, calibrated on measurements with the same engine backend." });
    const html = renderToStaticMarkup(<SpeedFigure speed={s} basis="estimated" />);
    expect(html).toContain('title="Estimated from');
    expect(html).toContain('data-speed-basis="estimated"');
  });

  it('says how much of a build too big for the GPU is left in system RAM', () => {
    const s = speedFigure({ ...speed, detail: { ...detail, cpuShare: 0.37 } }, gpu);
    expect(s.tip!.notes[1]).toBe('Does not all fit on the graphics card: about 37% of it runs from system RAM, which is what slows it.');
  });

  it('says a pick that only fits system RAM runs from there', () => {
    const s = speedFigure({ ...speed, detail: { ...detail, placement: 'cpu', backend: 'cpu', bandwidthGBps: 128, bandwidthProbed: true, tflops: 2.6 } }, gpu);
    expect(s.tip!.notes[0]).toMatch(/^System RAM: CPU, 128 GB\/s of memory bandwidth \(read from this machine\), 2.6 TFLOPS/);
    expect(s.tip!.notes[1]).toBe('Too big for the graphics card, so this is the speed from system RAM.');
  });

  it('lays the breakdown out as rows', () => {
    const html = renderToStaticMarkup(<SpeedTipBody tip={speedFigure(speed, gpu).tip!} />);
    expect(html).toContain('data-speed-tip');
    expect(html).toContain('<dt class="text-ink-faint">Reading the prompt</dt>');
  });
});

describe("a model page's question", () => {
  it('asks about GGUF builds of known size only, by their quantization', () => {
    const q = speedQuery({
      id: 'unsloth/Qwen3.6-35B-A3B-GGUF', name: 'Qwen3.6 35B A3B',
      quants: [
        { label: 'Q4_K_M', file: 'Q4/Qwen3.6-Q4_K_M.gguf', sizeBytes: 22e9 },
        { label: 'v2 Q8_0', quant: 'Q8_0', variant: 'v2', file: 'Qwen3.6-v2-Q8_0.gguf', sizeBytes: 37e9 },
        { label: 'Q2_K', file: 'Qwen3.6-Q2_K.gguf' },
        { label: 'mlx', file: 'model.safetensors', sizeBytes: 20e9, format: 'mlx' },
        { label: 'draft', file: 'draft.gguf', sizeBytes: 1e9, companion: { kind: 'draft' } },
      ],
    });
    expect(q).toEqual({
      repo: 'unsloth/Qwen3.6-35B-A3B-GGUF', name: 'Qwen3.6 35B A3B',
      builds: [
        { file: 'Q4/Qwen3.6-Q4_K_M.gguf', quant: 'Q4_K_M', sizeBytes: 22e9 },
        { file: 'Qwen3.6-v2-Q8_0.gguf', quant: 'Q8_0', sizeBytes: 37e9 },
      ],
    });
    expect(speedQuery({ id: 'x', name: 'x', quants: [{ label: 'Q4_K_M', file: 'a.gguf' }] })).toBeNull();
  });
});
