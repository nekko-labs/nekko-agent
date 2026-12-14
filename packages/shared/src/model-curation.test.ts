import { describe, expect, it } from 'vitest';
import { curateProviderModels, rankProviderModels } from './model-curation.js';
import type { ModelInfo } from './models.js';

const models = (...ids: string[]): ModelInfo[] => ids.map((id) => ({ providerId: 'p', id, name: id }));
const ids = (catalog: ModelInfo[]) => catalog.map((m) => m.id);

describe('provider model curation', () => {
  it('features the newest concrete Claude per family without changing gateway IDs or aliases', () => {
    const catalog = models('opus', 'anthropic/claude-opus-5.9', 'us.anthropic.claude-opus-5-10-v1:0', 'claude-haiku-4-5', 'claude-haiku-5-5-20261001', 'claude-sonnet-5-5', 'claude-fable-5-2');
    const { featured, more } = curateProviderModels(catalog);
    expect(ids(featured)).toEqual(['claude-fable-5-2', 'us.anthropic.claude-opus-5-10-v1:0', 'claude-sonnet-5-5', 'claude-haiku-5-5-20261001']);
    expect(ids(more)).toEqual(['anthropic/claude-opus-5.9', 'opus', 'claude-haiku-4-5']);
    expect(featured[1]).toBe(catalog[2]);
    expect(catalog[0].id).toBe('opus');
  });

  it('features Gemini Hydrogen, Neon and Carbon per account, not previews of the same version', () => {
    const catalog = models('gemini-3-pro', 'models/gemini-4-hydrogen-preview', 'google/gemini-4-hydrogen', 'google/gemini-4-neon', 'gemini-4.2-neon', 'gemini-4-carbon');
    expect(ids(curateProviderModels(catalog).featured)).toEqual(['google/gemini-4-hydrogen', 'gemini-4.2-neon', 'gemini-4-carbon']);
    expect(ids(curateProviderModels(models('gemini-4-hydrogen-preview')).featured)).toEqual(['gemini-4-hydrogen-preview']);
  });

  it('orders local Qwen by latest numeric generation before size, keeping quants and older models', () => {
    const catalog = models('qwen3.9:72b', 'qwen3.10:14b', 'vision/unsloth_Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-Q4_K_M', 'qwen4:8b', 'qwen4-35b-q8', 'qwen2.5:110b');
    expect(rankProviderModels(catalog, { local: true })).toEqual([catalog[2], catalog[3], catalog[4], catalog[1], catalog[0], catalog[5]]);
    expect(curateProviderModels(catalog, { local: true })).toEqual({ featured: [catalog[2], catalog[3]], more: [catalog[4], catalog[1], catalog[0], catalog[5]] });
  });

  it('allows older and unknown entries to be pinned by original ID without replacing current releases', () => {
    const catalog = models('claude-haiku-4-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'whisper-large', 'custom', 'claude-sonnet-4-6');
    const { featured, more } = curateProviderModels(catalog, { keepIds: new Set(['claude-haiku-4-5', 'custom']) });
    expect(ids(featured)).toEqual(['claude-fable-5-2', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-haiku-4-5', 'custom']);
    expect(ids(more)).toEqual(['whisper-large']);
  });

  it('limits unrecognized long catalogs and keeps input order on ties', () => {
    const catalog = models('a', 'b', 'c', 'd', 'e', 'f');
    expect(curateProviderModels(catalog)).toEqual({ featured: catalog.slice(0, 4), more: catalog.slice(4) });
  });
});
