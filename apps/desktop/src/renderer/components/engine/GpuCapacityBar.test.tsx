import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatBytes } from '../runtimes/verdict.js';
import { capacityBands, GpuCapacityBar } from './GpuCapacityBar.js';

const GB = 1024 ** 3;
const max = 262144;

/** The bar's solid segments in order, each drawn once in its own colour. */
const segments = (html: string) => [...html.matchAll(/class="gpu-capacity-fill" data-band="(\w+)"/g)].map(m => m[1]);
/** Where available VRAM ends, as a percentage of the bar, or null when everything fits. */
const edge = (html: string) => html.match(/class="gpu-capacity-edge" style="left:([\d.]+)%"/)?.[1] ?? null;

describe('GpuCapacityBar', () => {
  it('draws one bar when nothing fits: every milestone once, then red for the rest of full context', () => {
    // A 27B IQ2_XS beside other apps: 8.1 GB model, 8.0 GB free, 16 GB of context at 256k.
    const plan = { weightsBytes: 7.6 * GB, overheadBytes: 0.5 * GB, kvCacheBytes: 16 * GB };
    const html = renderToStaticMarkup(<GpuCapacityBar bands={capacityBands(plan, 8 * GB, max, 32768)} />);
    expect(segments(html)).toEqual(['model', 'min', 'rec', 'short']);
    expect(Number(edge(html))).toBeCloseTo((8 / 24.1) * 100, 3);
    expect(html).toContain('Required for full context');
    expect(html).not.toContain('Maximum');
    expect(html).toContain(`${formatBytes(8 * GB)} available</span>`);
  });

  it('marks the end of available VRAM inside the context when the model fits', () => {
    const plan = { weightsBytes: 3.6 * GB, overheadBytes: 0.5 * GB, kvCacheBytes: 3.5 * GB };
    const html = renderToStaticMarkup(<GpuCapacityBar bands={capacityBands(plan, 6 * GB, max, 32768)} />);
    expect(segments(html)).toEqual(['model', 'min', 'rec', 'short']);
    expect(Number(edge(html))).toBeCloseTo((6 / 7.6) * 100, 3);
  });

  it('keeps Maximum and draws no edge when everything fits', () => {
    const plan = { weightsBytes: 3.6 * GB, overheadBytes: 0.5 * GB, kvCacheBytes: 3.5 * GB };
    const html = renderToStaticMarkup(<GpuCapacityBar bands={capacityBands(plan, 8.2 * GB, max, max)} />);
    expect(segments(html)).toEqual(['model', 'min', 'max', 'free']);
    expect(edge(html)).toBeNull();
    expect(html).not.toContain('Required for full context');
    expect(html).not.toContain('gpu-capacity-mark');
  });
});
