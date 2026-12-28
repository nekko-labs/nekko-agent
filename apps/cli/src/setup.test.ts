import { describe, expect, it, vi } from 'vitest';
import type { AppSettings, LocalModel } from '@nekko-agent/shared';
import type { Client } from './lib.js';
import { missingCertificates, runSetup, setReports, type SetupIo, type SetupOptions } from './setup.js';

const GB = 1024 ** 3;
const pick = (repo: string, label: string, fit = 'gpu') => ({
  repo, name: repo.split('/')[1], downloadLabel: label, files: [`${label}.gguf`], downloadBytes: 2 * GB, fit, speed: { tokensPerSecond: 20 },
});

/** A computer with no engine and no models, whose downloads finish at once. */
function computer(over: { library?: Partial<LocalModel>[]; settings?: Partial<AppSettings>; picks?: unknown[]; failed?: string } = {}) {
  const library = (over.library ?? []) as LocalModel[];
  let settings = { providers: [{ id: 'nekko-engine', kind: 'llamacpp', label: 'Engine', baseUrl: '', enabled: true }], ...over.settings } as AppSettings;
  let binPath: string | undefined;
  const calls: string[] = [];
  const client = {
    getSettings: async () => settings,
    updateSettings: vi.fn(async (patch: Partial<AppSettings>) => (settings = { ...settings, ...patch })),
    machineRecommendations: async () => ({ tasks: over.picks ?? [{ task: 'chat', pick: pick('o/Small', 'Q4_K_M') }, { task: 'code', pick: pick('o/Coder', 'Q5_K_M') }] }),
    engineModels: async () => library,
    engineStatus: async () => ({ install: { binPath } }),
    engineInstall: async () => {
      calls.push('engine');
      binPath = '/engine';
      return { ok: true, message: '', jobId: 'e' };
    },
    engineCatalogModel: async (id: string) => ({ id, name: id.split('/')[1], owner: 'o', tags: [], quants: ['Q4_K_M', 'Q5_K_M'].map((label) => ({ label, file: `sub/${label}.gguf` })) }),
    engineDownloadModel: async (id: string, label: string) => {
      calls.push(`${id} ${label}`);
      library.push({ id: `${id}:${label}`, name: id, path: `C:\\models\\${label}.gguf` } as LocalModel);
      return { ok: true, message: '', jobId: 'm' };
    },
    engineDownloads: async () => ['e', 'm'].map((id) => ({ id, label: id, target: '', receivedBytes: 1, state: over.failed === id ? 'failed' : 'done', message: over.failed === id ? 'disk full' : undefined })),
  } as unknown as Client;
  return { client, calls, settings: () => settings };
}

/** Someone who types these answers, or nobody (`null`). */
function person(answers: string[] | null) {
  const said: string[] = [];
  const asked: string[] = [];
  const io: SetupIo = {
    interactive: answers !== null,
    ask: async (q) => {
      asked.push(q);
      const next = answers?.shift();
      if (next === undefined) throw new Error(`unexpected question: ${q}`);
      return next;
    },
    say: (line) => void said.push(line),
    progress: () => undefined,
  };
  return { io, asked, text: () => said.join('\n') };
}

const setup = (c: ReturnType<typeof computer>, p: ReturnType<typeof person>, opts: SetupOptions = {}) => runSetup(c.client, p.io, { askReports: true, ...opts });

describe('nekko-agent setup', () => {
  it('downloads the engine and the first pick on Enter, and saves it as the default', async () => {
    const c = computer();
    const p = person(['', '']);
    expect(await setup(c, p)).toBe(true);
    expect(c.calls).toEqual(['engine', 'o/Small Q4_K_M']);
    expect(c.settings()).toMatchObject({ defaultProviderId: 'nekko-engine', defaultModelId: 'o/Small:Q4_K_M' });
    expect(p.text()).toContain('1. Small (2 GB download, about 20 tokens a second here)');
  });

  it('asks again after a wrong number, and takes the one named', async () => {
    const c = computer();
    await setup(c, person(['7', '2', 'n']));
    expect(c.calls).toEqual(['engine', 'o/Coder Q5_K_M']);
  });

  it('offers what is already downloaded, without downloading or listing an embedding model', async () => {
    const c = computer({ library: [{ id: 'e', name: 'Embedder', modality: 'embedding' }, { id: 'mine', name: 'Mine', modality: 'chat' }] });
    const p = person(['', '']);
    await setup(c, p);
    expect(c.calls).toEqual([]);
    expect(c.settings().defaultModelId).toBe('mine');
    expect(p.text()).not.toContain('Embedder');
  });

  it('downloads nothing when nobody is there to ask, and says what to run', async () => {
    const c = computer();
    const p = person(null);
    expect(await setup(c, p)).toBe(false);
    expect(c.calls).toEqual([]);
    expect(p.text()).toContain('nekko-agent setup --yes');
  });

  it('skips on s, changing nothing but the reports answer', async () => {
    const c = computer();
    const p = person(['s', '']);
    expect(await setup(c, p)).toBe(false);
    expect(c.calls).toEqual([]);
    expect(p.text()).toContain('npx nekko-agent-local-web-ui');
  });

  it('does not offer a model too big for the computer', async () => {
    const c = computer({ picks: [{ task: 'chat', pick: pick('o/Huge', 'Q4_K_M', 'tooBig') }] });
    const p = person(['']);
    expect(await setup(c, p)).toBe(false);
    expect(p.text()).toContain('No recommended model fits');
  });

  it('says why a download failed and saves no default', async () => {
    const c = computer({ failed: 'm' });
    await expect(setup(c, person(['']))).rejects.toThrow(/model download failed: disk full/);
    expect(c.settings().defaultModelId).toBeUndefined();
  });

  it('uses the model and quant a script names', async () => {
    const c = computer();
    expect(await setup(c, person(null), { model: 'o/Named', quant: 'q5_k_m' })).toBe(true);
    expect(c.calls).toEqual(['engine', 'o/Named Q5_K_M']);
  });
});

describe('missingCertificates', () => {
  it('is only a Linux system with no store and none named', () => {
    const none = () => false;
    expect(missingCertificates('linux', {}, none)).toBe(true);
    expect(missingCertificates('linux', { SSL_CERT_FILE: '/ca.pem' }, none)).toBe(false);
    expect(missingCertificates('linux', {}, (path) => path === '/etc/pki/tls/certs')).toBe(false);
    expect(missingCertificates('darwin', {}, none)).toBe(false);
  });
});

describe('the reports question', () => {
  const ready = { settings: { defaultModelId: 'm' } };

  it('is off on Enter, and never asked again', async () => {
    const c = computer(ready);
    const p = person(['']);
    await setup(c, p);
    expect(c.settings().telemetry?.enabled).toBe(false);
    await setup(c, p);
    expect(p.asked).toHaveLength(1);
  });

  it('is on only after a yes', async () => {
    const c = computer(ready);
    await setup(c, person(['y']));
    expect(c.settings().telemetry).toMatchObject({ enabled: true, installId: expect.any(String) });
  });

  it.each([
    ['with --yes', ['unused'], { yes: true }],
    ['with nobody at the terminal', null, {}],
    ['through the app or a server', ['unused'], { askReports: false }],
  ])('is not asked %s, and reports stay as they were', async (_name, answers, opts) => {
    const c = computer(ready);
    const p = person(answers as string[] | null);
    await setup(c, p, opts);
    expect(p.asked).toEqual([]);
    expect(c.settings().telemetry).toBeUndefined();
  });

  it('can be changed later', async () => {
    const c = computer(ready);
    await setReports(c.client, person(null).io, true);
    expect(c.settings().telemetry?.enabled).toBe(true);
    await setReports(c.client, person(null).io, false);
    expect(c.settings().telemetry?.enabled).toBe(false);
  });
});
