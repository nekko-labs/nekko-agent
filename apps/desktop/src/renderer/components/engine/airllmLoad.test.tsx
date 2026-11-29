import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { EngineBackend, LocalModel } from '@nekko-agent/shared';
import { EngineLoadDrawer } from './EngineLoadDrawer.js';

const GiB = 1024 ** 3;
const llama: LocalModel & { loaded: boolean } = {
  id: 'safetensors/meta-llama_Llama-3.1-70B', name: 'Llama-3.1-70B', path: '/models/safetensors/meta-llama_Llama-3.1-70B',
  format: 'safetensors', airllmRunnable: true, modality: 'chat', architecture: 'llama', layers: 80, maxContext: 131072,
  sizeBytes: 140 * GiB, addedAt: 0, loaded: false,
};
const render = (model: LocalModel & { loaded: boolean }, airllmBackend?: EngineBackend) => renderToStaticMarkup(
  <EngineLoadDrawer providerId="nekko-engine" model={model} airllmBackend={airllmBackend} onDone={vi.fn()} onClose={vi.fn()} />);

describe('Load settings for a safetensors model', () => {
  it('leads with the AirLLM engine and its disk-speed caveat, and drops llama.cpp-only rows', () => {
    const html = render(llama, 'cuda');
    expect(html.indexOf('data-engine-row')).toBeLessThan(html.indexOf('data-context-control'));
    expect(html).toMatch(/data-engine-trigger[^]*?AirLLM/);
    expect(html).toContain('seconds to minutes per token');
    expect(html).toContain('The first load splits the model into layers once; it needs about the model’s size in free disk.');
    for (const gone of ['Run on', 'More controls', 'Use recommended settings', 'data-memory-bar', 'How to split it']) expect(html).not.toContain(gone);
  });

  it('offers Compression only on an NVIDIA build, never on a Mac', () => {
    expect(render(llama, 'cuda')).toMatch(/Compression[^]*?data-compression="none"[^]*?data-compression="8bit"[^]*?data-compression="4bit"/);
    expect(render(llama, 'metal')).not.toContain('Compression');
  });

  it('keeps llama.cpp’s rows for a GGUF', () => {
    const html = render({ ...llama, format: undefined, path: '/models/x.gguf' });
    expect(html).toMatch(/data-engine-trigger[^]*?llama\.cpp/);
    expect(html).toContain('More controls');
    expect(html).not.toContain('Compression');
    expect(html).not.toContain('data-airllm-note');
  });
});
