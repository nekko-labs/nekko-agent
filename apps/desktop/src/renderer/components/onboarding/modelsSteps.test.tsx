import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DownloadJob, LocalModel, ModelFolderStatus, ProviderConfig, Recommendations } from '@nekko-agent/shared';
import fixture from '../engine/recommendations.fixture.json';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
});
vi.mock('../../store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store.js')>();
  return { ...actual, useStore: Object.assign((sel?: (s: unknown) => unknown) => (sel ? sel({ providers: [] }) : {}), { getState: () => ({}), setState: () => {} }) };
});

const m = await import('./modelsSetup.js');
const { LocalModelsPane, modestNote } = await import('./LocalModelsStep.js');
const { CloudModelsPane, CLOUD_LEAD, CLOUD_LEAD_MODEST } = await import('./CloudModelsStep.js');
const { ModelsSettingUp, ModelsReady, onlyCloudLeft, setupLine, readySub } = await import('./ModelsSetupStep.js');

const recs = fixture as unknown as Record<'rtx4060' | 'cpu', Recommendations>;
const prov = (kind: ProviderConfig['kind'], extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ id: kind, kind, label: kind, baseUrl: 'https://x', enabled: true, ...extra }) as ProviderConfig;
const lm = (id: string, folderId: string, extra: Partial<LocalModel> = {}): LocalModel => ({ id, name: id, path: `/m/${id}.gguf`, sizeBytes: 4.9e9, addedAt: 0, folderId, ...extra }) as LocalModel;
const folders = [
  { id: 'primary', path: '/n', provider: 'nekko', enabled: true, exists: true, modelCount: 1, sizeBytes: 1 },
  { id: 'ollama', path: '/o', provider: 'ollama', enabled: true, exists: true, modelCount: 2, sizeBytes: 1 },
  { id: 'lms', path: '/l', provider: 'lmstudio', enabled: true, exists: true, modelCount: 1, sizeBytes: 1 },
] as ModelFolderStatus[];

describe('modest machine', () => {
  it('is the engine’s own verdict: no GPU, a small budget, or an everyday pick below its target', () => {
    expect(m.isModestMachine(recs.cpu)).toBe(true);
    expect(m.isModestMachine(recs.rtx4060)).toBe(false);
    expect(m.isModestMachine({ budget: { bytes: 4 * 1024 ** 3, placement: 'unified' }, tasks: [] })).toBe(true);
    const slow = { budget: recs.rtx4060.budget, tasks: recs.rtx4060.tasks.map((t) => (t.task === 'chat' ? { ...t, belowTargetSpeed: true } : t)) };
    expect(m.isModestMachine(slow)).toBe(true);
    expect(m.isModestMachine(null)).toBe(false);
  });
});

describe('picks for this computer', () => {
  it('badges the picks for the chosen uses and defaults to everyday help', () => {
    const rows = m.localPicks(recs.rtx4060);
    expect(rows[0]).toMatchObject({ name: 'Qwen3.5 9B', forYou: true });
    expect(rows.find((r) => r.name === 'Qwen3.5 4B')?.forYou).toBe(false);
    const code = m.localPicks(recs.rtx4060, ['code']);
    expect(code[0].name).toBe('Qwen3.5 4B');
    expect(code[0].forYou).toBe(true);
  });
  it('lists a model picked for two jobs once, naming both', () => {
    const four = m.localPicks(recs.rtx4060).filter((r) => r.name === 'Qwen3.5 4B');
    expect(four).toHaveLength(1);
    expect(four[0].job).toBe('Writing code, reads images');
  });
  it('says a slow pick runs slowly', () => {
    expect(m.localPicks(recs.cpu).find((r) => r.name === 'Qwen3.5 4B')?.fit).toBe('Runs, a little slowly');
  });
  it('judges a search hit by its size against what a model may use', () => {
    const hit = (gb: number) => ({ id: 'o/r', name: 'R', owner: 'o', tags: [], quants: [{ label: 'Q4_K_M', file: 'r.gguf', sizeBytes: gb * 1e9 }] });
    expect(m.searchPick(hit(3), 7.5e9)?.fits).toBe(true);
    expect(m.searchPick(hit(3), 7.5e9)?.fit).toBe('Runs well');
    expect(m.searchPick(hit(5.7), 7.5e9)?.fit).toBe('Tight: slower replies');
    expect(m.searchPick(hit(16), 7.5e9)).toMatchObject({ fits: false, fit: 'Too big for this computer' });
  });
});

describe('found on this computer', () => {
  const found = m.foundModels(
    [lm('llama3.1:8b', 'ollama'), lm('qwen:7b', 'ollama'), lm('mistral', 'lms'), lm('mine', 'primary'), lm('embed', 'ollama', { modality: 'embedding' }), lm('broken', 'lms', { readable: false })],
    folders,
  );
  it('keeps other apps’ chat models, not ours, embeddings or unreadable files', () => {
    expect(found.map((f) => f.id)).toEqual(['llama3.1:8b', 'qwen:7b', 'mistral']);
    expect(m.groupFound(found).map((g) => [g.app, g.models.length])).toEqual([['Ollama', 2], ['LM Studio', 1]]);
  });
  const pane = (over: Partial<React.ComponentProps<typeof LocalModelsPane>> = {}) =>
    renderToStaticMarkup(
      <LocalModelsPane found={found} servers={[]} foundOff={[]} serversOff={[]} onToggleFound={vi.fn()} onToggleServer={vi.fn()} picks={m.localPicks(recs.rtx4060)} ticked={[]} onTogglePick={vi.fn()} hardware={m.hardwareLabel(recs.rtx4060)} modest={false} query="" onQuery={vi.fn()} results={null} {...over} />,
    );
  it('comes first, highlighted, all ticked, used where it is', () => {
    const html = pane();
    expect(html.indexOf('Found on this computer')).toBeLessThan(html.indexOf('Recommended for you'));
    expect(html).toContain('Ready now, nothing to download');
    expect(html).toContain('3 of 3 ticked');
    expect(html).toContain('var(--success-soft)');
    expect(html).toContain('Optional');
    expect(html).not.toContain('Move them into Nekko');
    expect(html).toContain('Ollama and LM Studio keep working as before');
  });
  it('counts what is unticked', () => {
    expect(pane({ foundOff: ['mistral'] })).toContain('2 of 3 ticked');
  });
  it('with nothing found, recommends for this computer with the hardware and a For you badge', () => {
    const html = pane({ found: [] });
    expect(html).not.toContain('Found on this computer');
    expect(html).toContain('Recommended for this computer');
    expect(html).toContain('Picked for your NVIDIA GeForce RTX 4060');
    expect(html).toContain('For you');
    expect(html).not.toContain('data-modest-note');
  });
  it('on a modest machine adds the note, naming the hardware', () => {
    const html = pane({ found: [], modest: true, hardware: 'Intel Iris Xe, 16 GB', picks: m.localPicks(recs.cpu) });
    expect(html).toContain('data-modest-note');
    expect(modestNote('Intel Iris Xe, 16 GB')).toBe('Good for everyday jobs, not big ones. Your Intel Iris Xe, 16 GB runs these, but they won’t handle large tasks very well. Add a cloud model next for those.');
    expect(html).toContain('I picked small models that run on your Intel Iris Xe, 16 GB.');
  });
});

describe('cloud models', () => {
  it('lists every provider in the three groups the Models page offers', () => {
    const html = renderToStaticMarkup(<CloudModelsPane ticked={[]} connected={[]} onToggle={vi.fn()} modest={false} needed={false} />);
    for (const g of ['Plans you pay for', 'API keys', 'Your cloud account']) expect(html).toContain(g);
    expect(html.match(/data-cloud="/g)).toHaveLength(11);
    expect(html).toContain(CLOUD_LEAD);
  });
  it('recommends them on a modest machine and asks for a model when none is picked', () => {
    const html = renderToStaticMarkup(<CloudModelsPane ticked={[]} connected={[]} onToggle={vi.fn()} modest needed />);
    expect(html).toContain(CLOUD_LEAD_MODEST);
    expect(html).toContain('data-cloud-needed');
  });
  it('shows a connected account as connected and not pickable', () => {
    const html = renderToStaticMarkup(<CloudModelsPane ticked={[]} connected={['chatgpt']} onToggle={vi.fn()} modest={false} needed={false} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*data-cloud="chatgpt"/);
  });
  it('knows which saved provider is which', () => {
    expect(m.cloudConnected('claude-code', [prov('claude-code', { enabled: false })])).toBe(false);
    const ollama = prov('openai-compat', { baseUrl: 'https://ollama.com/v1' });
    expect(m.cloudConnected('ollama-cloud', [ollama])).toBe(true);
    expect(m.cloudConnected('ollama-cloud', [{ ...ollama, enabled: false }])).toBe(false);
    expect(m.cloudConnected('anthropic', [prov('anthropic')])).toBe(true);
    expect(m.cloudConnected('openai', [prov('chatgpt')])).toBe(false);
    expect(m.cloudConnected('gemini', [prov('openai-compat', { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' })])).toBe(true);
    expect(m.cloudConnected('openai-compat', [prov('openai-compat', { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' })])).toBe(false);
  });
});

describe('what will be set up', () => {
  const base = { foundOff: [], serversOff: [], picks: [], cloud: [] as string[] };
  const found = m.foundModels([lm('a', 'ollama'), lm('b', 'lms')], folders);
  const pick = m.localPicks(recs.rtx4060)[0];
  it('names the button by what will be set up, and is disabled with nothing', () => {
    expect(m.setupLabel(m.chosen(base, [], [], []))).toBe('Pick at least one');
    expect(m.hasAnyModel(m.chosen(base, [], [], []))).toBe(false);
    expect(m.setupLabel(m.chosen({ ...base, cloud: ['claude-code'] }, [], [], []))).toBe('Set up Claude');
    expect(m.setupLabel(m.chosen({ ...base, picks: [pick], cloud: ['chatgpt'] }, [], [], []))).toBe('Set up Qwen3.5 9B and ChatGPT');
    expect(m.setupLabel(m.chosen({ ...base, picks: [pick], cloud: ['claude-code', 'chatgpt'] }, found, [], []))).toBe('Set up 5 models');
    expect(m.setupLabel(m.chosen({ ...base, picks: [pick], cloud: ['claude-code', 'chatgpt'] }, found.slice(0, 1), [], []))).toBe('Set up 4 models');
  });
  it('counts a cloud account already connected as a model, and asks nothing more of it', () => {
    const c = m.chosen({ ...base, cloud: ['anthropic'] }, [], [], [prov('anthropic')]);
    expect(m.hasAnyModel(c)).toBe(true);
    expect(m.setupLabel(c)).toBe('Continue');
  });
});

const job = (j: Partial<DownloadJob>): DownloadJob => ({ id: 'j', kind: 'model', label: 'x', target: 'x', state: 'downloading', receivedBytes: 0, startedAt: 0, ...j });

describe('setting up', () => {
  const pick = m.localPicks(recs.rtx4060)[0];
  const found = m.foundModels([lm('a', 'ollama')], folders);
  const c = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: ['claude-code', 'anthropic'] }, found, [], []);
  const inputs = (over: Partial<Parameters<typeof m.setupRows>[0]> = {}) => ({ chosen: c, cloudIds: ['claude-code', 'anthropic'], providers: [], jobs: [], models: [], engineReady: true, serversSaved: [], failures: {}, ...over });

  it('shows real progress from the engine’s download, never a spinner alone', () => {
    const g = job({ id: `model:${pick.repo}:${pick.quant}`, group: `model:${pick.repo}:${pick.quant}`, receivedBytes: 2.8e9, totalBytes: 5.6e9 });
    const rows = m.setupRows(inputs({ jobs: [g] }));
    const dl = rows.find((r) => r.key.startsWith('dl:'))!;
    expect(dl.status).toEqual({ kind: 'progress', percent: 50, label: '50%' });
    const html = renderToStaticMarkup(<ModelsSettingUp line="x" rows={rows} onKeepGoing={vi.fn()} />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="50"');
    expect(html).toContain('2.6 GB of 5.2 GB');
  });
  it('connects found models, finishes a download, and leaves cloud rows to sign in', () => {
    const done = job({ id: `model:${pick.repo}:${pick.quant}`, state: 'done', receivedBytes: 5, totalBytes: 5 });
    const rows = m.setupRows(inputs({ jobs: [done] }));
    expect(rows.map((r) => [r.key, r.status.kind])).toEqual([['found:ollama', 'done'], [`dl:${pick.key}`, 'done'], ['cloud:claude-code', 'action'], ['cloud:anthropic', 'action']]);
    expect(rows[2].status).toMatchObject({ label: 'Sign in' });
    expect(rows[3].status).toMatchObject({ label: 'Add key' });
    expect(m.allDone(rows)).toBe(false);
    const after = m.setupRows(inputs({ jobs: [done], providers: [prov('claude-code'), prov('anthropic')] }));
    expect(m.allDone(after)).toBe(true);
  });
  it('accepts an imported model despite a previous download failure', () => {
    const failed = job({ id: `model:${pick.repo}:${pick.quant}`, state: 'failed' });
    const models = [lm('copy', 'local', { path: pick.files[0] })];
    const rows = m.setupRows(inputs({ jobs: [failed], models, failures: { [`dl:${pick.key}`]: 'No space' } }));
    expect(rows[1].status.kind).toBe('done');
  });
  it('keeps a saved server pending until the connection test succeeds', () => {
    const config = prov('ollama');
    const server = { id: 'box', baseUrl: 'http://localhost:11434', label: 'Box', config };
    const input = inputs({ chosen: { ...c, servers: [server] }, providers: [config] });
    const status = (serversSaved: string[]) => m.setupRows({ ...input, serversSaved }).find(r => r.key === 'server:box')?.status.kind;
    expect(status([])).toBe('working');
    expect(status(['box'])).toBe('done');
  });
  it('waits on the engine, and says why a download failed', () => {
    const rows = m.setupRows(inputs({ engineReady: false, failures: { [`dl:${pick.key}`]: 'No space left' } }));
    expect(rows[0].status).toEqual({ kind: 'working', label: 'Connecting…' });
    expect(rows[1].status).toEqual({ kind: 'failed', message: 'No space left' });
  });
  it('says what is happening, both kinds side by side', () => {
    expect(setupLine(c)).toBe('Downloading Qwen3.5 9B. Sign in to Claude and Claude API meanwhile.');
  });
});

describe('ready to run', () => {
  const pick = m.localPicks(recs.rtx4060)[0];
  const claude = [{ id: 'c1', kind: 'claude-code' }] as unknown as ProviderConfig[];
  const both = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: [] }, [], [], claude);
  it('names each model and offers what new chats start on when there are both kinds', () => {
    const html = renderToStaticMarkup(<ModelsReady c={both} pending={{}} startOn="local" onStartOn={vi.fn()} />);
    expect(html).toContain('Qwen3.5 9B');
    expect(html).toContain('Claude');
    expect(html).toContain('New chats start on');
    expect(html.match(/data-start-on-option=/g)).toHaveLength(2);
    expect(html).toContain('Qwen3.5 9B runs on this computer, so what you send it stays here. Claude takes the bigger jobs.');
  });
  it('promises nothing from a cloud account that was ticked but never signed in', () => {
    const ticked = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: ['claude-code'] }, [], [], []);
    const html = renderToStaticMarkup(<ModelsReady c={ticked} pending={{}} startOn="local" onStartOn={vi.fn()} />);
    expect(html).not.toContain('New chats start on');
    expect(html).not.toContain('bigger jobs');
  });
  it('says nothing is set up when nothing was', () => {
    const none = m.chosen({ foundOff: [], serversOff: [], picks: [], cloud: [] }, [], [], []);
    const html = renderToStaticMarkup(<ModelsReady c={none} pending={{}} startOn="local" onStartOn={vi.fn()} />);
    expect(html).toContain('Almost there');
    expect(html).toContain('Nothing is set up yet');
    expect(html).not.toContain('cloud');
  });
  it('offers no choice with one kind', () => {
    const local = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: [] }, [], [], []);
    expect(renderToStaticMarkup(<ModelsReady c={local} pending={{}} startOn="auto" onStartOn={vi.fn()} />)).not.toContain('New chats start on');
    expect(readySub(local)).toContain('Nothing you send leaves it');
  });
  it('says what is still downloading', () => {
    expect(renderToStaticMarkup(<ModelsReady c={both} pending={{ 'Qwen3.5 9B': 45 }} startOn="auto" onStartOn={vi.fn()} />)).toContain('still downloading, 45%');
  });
  it('is not ready while the only model is still downloading', () => {
    const local = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: ['claude-code', 'chatgpt'] }, [], [], []);
    const html = renderToStaticMarkup(<ModelsReady c={local} pending={{ 'Qwen3.5 9B': 1 }} startOn="local" onStartOn={vi.fn()} />);
    expect(html).toContain('Almost there');
    expect(html).toContain('Qwen3.5 9B is still downloading.');
    expect(html).not.toContain('ready to run');
    expect(html).not.toContain('<svg');
    expect(html).toContain('Claude and ChatGPT aren’t signed in yet.');
  });
});

describe('what could not be set up', () => {
  const pick = m.localPicks(recs.rtx4060)[0];
  const claude = [{ id: 'c1', kind: 'claude-code' }] as unknown as ProviderConfig[];
  const local = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: [] }, [], [], []);
  const both = m.chosen({ foundOff: [], serversOff: [], picks: [pick], cloud: [] }, [], [], claude);
  const failed = { [`dl:${pick.key}`]: 'Not enough disk space.' };
  const ready = (c: typeof local, pending = {}) => renderToStaticMarkup(<ModelsReady c={c} pending={pending} failed={failed} startOn="local" onStartOn={vi.fn()} />);

  it('says a failed model failed and why, never that it is ready or downloading', () => {
    const html = ready(local);
    expect(html).toContain('Almost there');
    expect(html).toContain('Qwen3.5 9B couldn’t be set up. Try again any time in Models.');
    expect(html).toContain('Not enough disk space.');
    expect(html).not.toContain('still downloading');
    expect(html).not.toContain('runs on this computer');
  });
  it('still promises what did work, and asks before new chats move to the cloud', () => {
    const html = ready(both);
    expect(html).toContain('Almost there');
    expect(html).toContain('Claude is connected, but not used yet.');
    expect(html).toContain('Start new chats on Claude?');
    expect(html).not.toContain('data-start-on-option="local"');
    expect(onlyCloudLeft(m.withoutFailed(both, failed), {}, 'local')).toBe(true);
    expect(onlyCloudLeft(both, failed, 'local')).toBe(true);
    expect(onlyCloudLeft(both, failed, 'cloud')).toBe(false);
    expect(onlyCloudLeft(both, {}, 'local')).toBe(false);
  });
  it('counts a model with no engine to run it as failed, until the engine is there', () => {
    const done = job({ id: `model:${pick.repo}:${pick.quant}`, state: 'done', receivedBytes: 5, totalBytes: 5 });
    const rows = (engineReady: boolean) => m.setupRows({ chosen: local, cloudIds: [], providers: [], jobs: [done], models: [], engineReady, serversSaved: [], failures: { engine: 'No engine for this computer.' } });
    expect(m.failedRows(rows(false))).toEqual({ [`dl:${pick.key}`]: 'No engine for this computer.' });
    const pending = { chosen: local, cloudIds: [], providers: [], jobs: [done], models: [], engineReady: false, serversSaved: [], failures: {} };
    expect(m.allDone(m.setupRows(pending))).toBe(false);
    const stopped = m.setupRows({ ...pending, engineReady: true, jobs: [{ ...done, state: 'cancelled' }] });
    expect(m.failedRows(stopped)).toHaveProperty('dl:' + pick.key);
    const cancelled = job({ kind: 'engine', id: 'install', state: 'cancelled' });
    expect(m.failedRows(m.setupRows({ ...pending, engineJobId: 'install', jobs: [done, cancelled] }))).toHaveProperty('dl:' + pick.key);
    expect(m.allDone(rows(true))).toBe(true);
  });
});

describe('catalogLabelFor', () => {
  it('asks for the catalog build the recommendation means, variant and all', async () => {
    const { catalogLabelFor } = await import('../engine/catalogLabel.js');
    const quants = [
      { label: 'Qwen3.8-27B Q4_K_M', file: 'Qwen3.8-27B-Q4_K_M.gguf' },
      { label: 'Qwen3.8-27B-UD Q4_K_M', file: 'Qwen3.8-27B-UD-Q4_K_M.gguf' },
    ];
    expect(catalogLabelFor({ quant: 'Q4_K_M', files: ['Qwen3.8-27B-UD-Q4_K_M.gguf'] }, quants)).toBe('Qwen3.8-27B-UD Q4_K_M');
    expect(catalogLabelFor({ quant: 'Q4_K_M', files: [] }, quants)).toBe('Qwen3.8-27B Q4_K_M');
    expect(catalogLabelFor({ quant: 'Q8_0', files: [] }, [{ label: 'Q8_0', file: 'm-Q8_0.gguf' }])).toBe('Q8_0');
    expect(catalogLabelFor({ quant: 'Q8_0', files: [] }, [])).toBe('Q8_0');
  });
});

describe('one model picked for several jobs', () => {
  it('shows the full download and the worst fit of the jobs it covers', async () => {
    const { localPicks } = await import('./modelsSetup.js');
    const opt = (files: string[], bytes: number) => ({ repo: 'q/4b', name: 'Qwen3.5 4B', downloadLabel: 'Q4_K_M', downloadBytes: bytes, fit: 'fits', files });
    const recs = { tasks: [
      { task: 'chat', pick: opt(['m.gguf'], 2.7e9), belowTargetSpeed: false },
      { task: 'code', pick: opt(['m.gguf'], 2.7e9), belowTargetSpeed: true },
      { task: 'vision', pick: opt(['m.gguf', 'mmproj-F16.gguf'], 3.4e9), belowTargetSpeed: false },
    ] } as unknown as Recommendations;
    const rows = localPicks(recs);
    expect(rows).toHaveLength(1);
    expect(rows[0].files).toEqual(['m.gguf', 'mmproj-F16.gguf']);
    expect(rows[0].bytes).toBe(3.4e9);
    expect(rows[0].tight).toBe(true);
  });
});

it('does not pass an email-less API login off as a Claude plan', () => {
  expect(m.cloudConnected('claude-code', [{ ...prov('claude-code'), account: { signedIn: true } }])).toBe(false);
});

it('does not hide a failed second shard behind the first library entry', () => {
  const split = { files: ['model-00001-of-00002.gguf', 'model-00002-of-00002.gguf'] };
  const models = split.files.map(path => ({ path }));
  expect(m.inLibrary(split, models.slice(0, 1))).toBe(false);
  expect(m.inLibrary(split, models)).toBe(true);
});
