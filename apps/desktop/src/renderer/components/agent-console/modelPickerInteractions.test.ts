import { describe, expect, it } from 'vitest';
import type { ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { pickerListsProvider, pickerModels } from './modelPickerInteractions.js';

const provider = (over: Partial<ProviderConfig>): ProviderConfig => ({
  id: 'p', kind: 'openai-compat', label: 'p', baseUrl: '', enabled: true, ...over,
});

describe('pickerListsProvider', () => {
  it('always lists a provider that is not another computer\u2019s Model Server', () => {
    expect(pickerListsProvider(provider({}), true)).toBe(true);
    expect(pickerListsProvider(provider({ kind: 'llamacpp' }), true)).toBe(true);
  });

  it('lists a connected computer\u2019s Model Server only when this machine has none of its own', () => {
    const other = provider({ id: 'computer:win', computerId: 'win' });
    expect(pickerListsProvider(other, false)).toBe(true);
    expect(pickerListsProvider(other, true)).toBe(false);
  });

  it('lists the connected computer whose id is this machine\u2019s own', () => {
    // A pair of machines can name each other: this machine's own Model Server,
    // recorded with the pairing, still lists when the machine runs its server.
    const own = provider({ id: 'computer:win', computerId: 'win', ownComputerId: 'win' });
    expect(pickerListsProvider(own, true)).toBe(true);
    // An older daemon records no own id: it lists as before.
    expect(pickerListsProvider(provider({ id: 'computer:win', computerId: 'win' }), false)).toBe(true);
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