import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CatalogModel, DownloadJob, EngineSettings } from '@nekko-agent/shared';
import { mergeCatalogs, ModelsHome, sortFact } from './ModelsHome.js';
import { downloadMatches, listedDownloads } from './DownloadsPanel.js';
import { groupDownloads } from './downloadGroups.js';
import { modelsInFolder } from './ModelFolders.js';
import type { LibraryModel } from './modelFamilies.js';

const local = (name: string, extra: Partial<LibraryModel> = {}): LibraryModel => ({ id: name, name, path: `/m/${name}`, sizeBytes: 100, addedAt: 0, loaded: false, ...extra });
const job = (over: Partial<DownloadJob>): DownloadJob => ({ id: 'x', kind: 'model', label: 'x', target: 'org/x', state: 'downloading', receivedBytes: 0, startedAt: 1, ...over });
const settings = { port: 11500, autoStart: false, bind: 'local' } as unknown as EngineSettings;

describe('the Models list', () => {
  const home = (models: LibraryModel[], jobs: DownloadJob[] = []) =>
    renderToStaticMarkup(<ModelsHome providerId="nekko-engine" models={models} jobs={jobs} canLoad resident={[]} settings={settings} onChanged={() => {}} />);

  it('has one search box for models on disk and new ones', () => {
    const html = home([local('Qwen3-8B-Q4_K_M.gguf')]);
    expect(html.match(/<input[^>]*aria-label="Search models"/g)).toHaveLength(1);
    expect(html).toContain('placeholder="Search for new models or installed ones"');
    expect(html).not.toContain('data-models-mode');
  });

  it('offers alternative model catalogs without changing the default', () => {
    const html = home([local('Qwen3-8B-Q4_K_M.gguf')]);
    expect(html).toContain('aria-label="Model source"');
    expect(html).toContain('<option value="huggingface" selected="">Hugging Face</option>');
    for (const label of ['Docker Hub', 'ModelScope', 'Kaggle Models']) expect(html).toContain(`>${label}</option>`);
    expect(html).not.toContain('Browse Docker Hub');
  });

  it('leads with a download in its downloading state, then the models on this machine', () => {
    const html = home(
      [local('Qwen3-8B-Q4_K_M.gguf'), local('gemma-4-E4B-Q4_K_M.gguf')],
      [job({ id: 'g', group: 'g', groupLabel: 'Qwen4 35B A3B · Q4_K_M', label: 'Qwen4', receivedBytes: 5, totalBytes: 20 })],
    );
    const download = html.indexOf('data-download-group="g"');
    const firstModel = html.indexOf('data-model-family-row="installed"');
    expect(download).toBeGreaterThan(-1);
    expect(download).toBeLessThan(firstModel);
    expect(html).toContain('data-download-state="downloading"');
    expect(html).toContain('Downloading 25%');
    expect(html).toContain('2 on this machine');
  });

  it('opens an empty library on the picks, with a download still leading', () => {
    const html = home([], [job({ id: 'g', label: 'Qwen4' })]);
    expect(html.indexOf('data-download-group')).toBeLessThan(html.indexOf('data-best-tab'));
    expect(html).toContain('data-empty-library');
  });
});

describe('the order of the Hugging Face results', () => {
  const repo = (id: string, downloads?: number, createdAt?: number): CatalogModel => ({ id, name: id, owner: 'o', tags: [], quants: [], downloads, createdAt });
  const gguf = [repo('a', 50, 1), repo('b', 10, 9)];
  const mlx = [repo('c', 90, 5), repo('a', 50, 1), repo('d')];
  const ids = (list: CatalogModel[]) => list.map(m => m.id);

  it('alternates the formats for best match and goes by the figure otherwise', () => {
    expect(ids(mergeCatalogs([gguf, mlx]))).toEqual(['a', 'c', 'b', 'd']);
    expect(ids(mergeCatalogs([gguf, mlx], 'newest'))).toEqual(['b', 'c', 'a', 'd']);
    expect(ids(mergeCatalogs([gguf, mlx], 'downloads'))).toEqual(['c', 'a', 'b', 'd']);
  });

  it('says the figure a row is placed by, the top one of its repositories', () => {
    expect(sortFact({ catalog: gguf }, 'downloads')).toBe('50 downloads');
    expect(sortFact({ catalog: [repo('n', 0, Date.now())] }, 'newest')).toMatch(/^added /);
    expect(sortFact({ catalog: gguf }, 'best')).toBeNull();
    expect(sortFact({ catalog: [repo('d')] }, 'downloads')).toBeNull();
  });
});

describe('downloads in the list', () => {
  it('lists what is going and what failed, never what finished or was cancelled', () => {
    const groups = listedDownloads([
      job({ id: 'a', state: 'downloading' }),
      job({ id: 'b', state: 'queued' }),
      job({ id: 'c', state: 'failed', message: 'Disk full' }),
      job({ id: 'd', state: 'done' }),
      job({ id: 'e', state: 'cancelled' }),
    ]);
    expect(groups.map((g) => g.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('matches a search on its name or its repository, every word', () => {
    const [g] = groupDownloads([job({ id: 'g', label: 'Qwen4 35B A3B · Q4_K_M', target: 'unsloth/Qwen4-35B-A3B-GGUF' })]);
    expect(downloadMatches(g, '')).toBe(true);
    expect(downloadMatches(g, 'qwen4 unsloth')).toBe(true);
    expect(downloadMatches(g, 'gemma')).toBe(false);
  });
});

describe('a folder opens to the models found in it', () => {
  const folders = [{ path: 'C:\\Users\\me\\.nekko\\models' }, { path: 'C:\\Users\\me\\.lmstudio\\models' }, { path: 'C:\\Users\\me\\.lmstudio\\models\\deep' }];
  const models = [
    local('a', { path: 'C:\\Users\\me\\.nekko\\models\\unsloth\\a.gguf' }),
    local('b', { path: 'c:/users/me/.lmstudio/models/lmstudio-community/b.gguf' }),
    local('c', { path: 'C:\\Users\\me\\.lmstudio\\models\\deep\\c.gguf' }),
    local('d', { path: 'C:\\Users\\me\\.lmstudio\\models-old\\d.gguf' }),
  ];
  it('matches by path whatever the slashes and case, and leaves a deeper folder its own models', () => {
    expect(modelsInFolder(folders[0], folders, models).map((m) => m.id)).toEqual(['a']);
    expect(modelsInFolder(folders[1], folders, models).map((m) => m.id)).toEqual(['b']);
    expect(modelsInFolder(folders[2], folders, models).map((m) => m.id)).toEqual(['c']);
  });
});
