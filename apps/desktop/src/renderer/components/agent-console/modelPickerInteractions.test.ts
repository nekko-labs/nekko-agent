import { describe, expect, it } from 'vitest';
import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { loadedFirst, orderPickerGroups, pickerModels } from './modelPickerInteractions.js';

const provider = (over: Partial<ProviderConfig>): ProviderConfig => ({
  id: 'p', kind: 'openai-compat', label: 'p', baseUrl: '', enabled: true, ...over,
});

describe('orderPickerGroups', () => {
  const group = (id: string, over: Partial<ProviderConfig>) => ({ id, providers: [provider({ id, ...over })] });
  const cloud = group('claude', { kind: 'claude-code' });
  const here = group('nekko-engine', { kind: 'llamacpp' });
  const studio = group('computer:win', { computerId: 'win' });

  it('lists this computer, then connected computers, then the cloud', () => {
    expect(orderPickerGroups([cloud, studio, here], []).map((g) => g.id)).toEqual(['nekko-engine', 'computer:win', 'claude']);
  });
  it('keeps the order someone gave it inside Local and Cloud, and drops ids that are gone', () => {
    expect(orderPickerGroups([cloud, studio, here], ['claude', 'gone', 'computer:win', 'nekko-engine']).map((g) => g.id)).toEqual(['computer:win', 'nekko-engine', 'claude']);
  });
  it('puts a group it has no place for after its own kind, before the cloud', () => {
    expect(orderPickerGroups([cloud, here, studio], ['nekko-engine', 'claude']).map((g) => g.id)).toEqual(['nekko-engine', 'computer:win', 'claude']);
  });
});

describe('loadedFirst', () => {
  it('moves what is loaded up and keeps every other order', () => {
    expect(loadedFirst(['a', 'b', 'c', 'd'], (m) => m === 'c' || m === 'd')).toEqual(['c', 'd', 'a', 'b']);
  });
});

describe('pickerModels', () => {
  const model = (over: Partial<ModelInfo>): ModelInfo => ({ id: 'm', providerId: 'p', name: 'm', ...over });

  it('hides a draft a listed base runs with, on a local server', () => {
    const base = model({ id: 'base', name: 'Qwen4-35B', config: { draftModelId: 'draft' } });
    const draft = model({ id: 'draft', name: 'DFlash2' });
    expect(pickerModels([base, draft], { local: true })).toEqual([base]);
  });

  it('keeps a draft no listed base claims', () => {
    const base = model({ id: 'base', name: 'Qwen4-35B' });
    const draft = model({ id: 'draft', name: 'DFlash2' });
    expect(pickerModels([base, draft], { local: true })).toEqual([base, draft]);
  });

  it('never hides anything on a non-local server', () => {
    const base = model({ id: 'base', name: 'B', config: { draftModelId: 'draft' } });
    const draft = model({ id: 'draft', name: 'D' });
    expect(pickerModels([base, draft], { local: false })).toEqual([base, draft]);
  });
});