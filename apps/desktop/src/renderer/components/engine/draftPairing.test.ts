import { describe, expect, it } from 'vitest';
import type { LocalModel } from '@nekko-agent/shared';
import { draftFitsByName, draftModelCandidates, draftStem, namedDraftsNotRunnable, stemMatches } from './draftModels.js';
import { mergeCatalogs } from './ModelsHome.js';
import { familyKind } from './modelFamilies.js';
import { draftLabel } from './ModelSetup.js';

const local = (o: Partial<LocalModel>): LocalModel => ({ id: o.name ?? 'x', name: 'x', path: '/m/x', sizeBytes: 1e9, ...o } as LocalModel);

describe('a draft and its base, by name', () => {
  it('strips the owner, draft words and build suffixes alike on both sides', () => {
    expect(draftStem('exalandru/Qwen4-35B-A3B-Dflash2-MLX-8bit')).toBe('qwen4-35b-a3b');
    expect(draftStem('Qwen4-35B-A3B-Instruct-Q4_K_M')).toBe('qwen4-35b-a3b');
    expect(stemMatches('qwen4-35b-a3b', 'Qwen4-35B-A3B-Instruct-2607')).toBe(true);
    expect(stemMatches('qwen4-35b-a3b', 'Qwen4-35B-Instruct')).toBe(false);
    // A stem with no size in it names nothing in particular.
    expect(stemMatches('qwen', 'Qwen-Chat')).toBe(false);
  });

  it('offers a GGUF DFlash head named for its base and keeps an MLX one out of the load until it can run', () => {
    const base = local({ id: 'b', name: 'Qwen4-35B-A3B-Instruct-Q4_K_M', architecture: 'qwen4moe', format: 'gguf' });
    const gguf = local({ id: 'd', name: 'Qwen4-35B-A3B-DFlash2-Q8_0', architecture: 'dflash', format: 'gguf', sizeBytes: 5e8 });
    const other = local({ id: 'o', name: 'Llama-5-8B-DFlash2', architecture: 'dflash', format: 'gguf', sizeBytes: 5e8 });
    expect(draftFitsByName(gguf, base)).toBe(true);
    expect(draftModelCandidates(base, [base, gguf, other]).map(m => m.id)).toEqual(['d']);
    const mlxBase = local({ id: 'mb', name: 'Qwen4-35B-A3B-8bit', format: 'mlx', modality: 'chat' });
    const mlxDraft = local({ id: 'md', name: 'x', sourceRepo: 'exalandru/Qwen4-35B-A3B-Dflash2-MLX-8bit', format: 'mlx', modality: 'draft', mlxRunnable: true });
    expect(draftModelCandidates(mlxBase, [mlxDraft])).toEqual([]);
    expect(namedDraftsNotRunnable(mlxBase, [mlxBase, mlxDraft]).map(m => m.id)).toEqual(['md']);
  });

  it('keeps a base a base when a search groups a drafter repo under it', () => {
    const base = local({ id: 'q', name: 'Qwen4-35B-A3B-Q4_K_M', modality: 'vision' });
    expect(familyKind({ key: 'qwen435ba3b', name: 'Qwen4-35B-A3B', local: [base], catalog: [{ id: 'loom-fun/Qwen4-35B-A3B-dflash2-GGUF', name: 'x', owner: 'o', tags: [], quants: [] }] } as never)).toBe('chat');
  });

  it('matches a base folder that kept its owner', () => {
    const stem = draftStem('exalandru/Qwen4-35B-A3B-Dflash2-MLX-8bit');
    expect(stemMatches(stem, 'alexcovo_Qwen4-35B-A3B-OBLITERATED-MLX-4bit-text')).toBe(true);
    expect(stemMatches(stem, 'Qwen4-35B-A3B2')).toBe(false);
  });

  it('tells two drafts of one name apart by their build', () => {
    const a = local({ id: 'a', name: 'Inkling 2 Mini DFlash2', quantization: 'Q8_0' });
    const b = local({ id: 'b', name: 'Inkling 2 Mini DFlash2', quantization: 'Q4_K_M' });
    expect([a, b].map(m => draftLabel(m, [a, b]))).toEqual(['Inkling 2 Mini DFlash2 · Q8_0', 'Inkling 2 Mini DFlash2 · Q4_K_M']);
    expect(draftLabel(a, [a])).toBe('Inkling 2 Mini DFlash2');
  });

  it('files a drafter under Drafts', () => {
    expect(familyKind({ key: 'k', name: 'Qwen4 35B A3B Dflash2', local: [], catalog: [{ id: 'exalandru/Qwen4-35B-A3B-Dflash2-MLX-8bit', name: 'Qwen4 35B A3B Dflash2', tags: ['chat'], quants: [] }] } as never)).toBe('draft');
  });
});

describe('a search across formats', () => {
  it('interleaves each format and keeps a repository once', () => {
    const m = (id: string) => ({ id, name: id, owner: 'o', tags: [], quants: [] });
    expect(mergeCatalogs([[m('a'), m('b')], [m('c'), m('a')]]).map(x => x.id)).toEqual(['a', 'c', 'b']);
  });
});
