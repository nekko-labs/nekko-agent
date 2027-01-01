import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { EngineInstall, EngineOption } from '@nekko-agent/shared';

vi.mock('../../store.js', () => ({ useStore: (select: (s: { pushToast: () => void }) => unknown) => select({ pushToast: () => undefined }) }));
import { EngineGroups } from './Engines.js';
import { engineGroups, engineInUse, prefersMlx } from './engineRows.js';

const option = (id: EngineOption['id'], name: string, more: Partial<EngineOption> = {}): EngineOption => ({ id, name, detail: `${name} detail`, state: 'usable', ...more });
const off = (id: EngineOption['id'], name: string, reason: string, state: EngineOption['state'] = 'unsupported') => option(id, name, { state, reason });

/** An Apple Silicon Mac with MLX and llama.cpp installed, as the daemon lists it. */
const mac: EngineOption[] = [
  option('llama', 'llama.cpp', { labels: ['fastest'], runtime: 'llama', installed: true, version: 'b12532', source: 'managed', inUse: true }),
  option('mlx', 'MLX', { labels: ['stable'], runtime: 'mlx', installed: true, version: 'mlx-lm 0.31.3', source: 'managed' }),
  off('omlx', 'oMLX', 'Not in this version of Nekko yet', 'planned'),
  off('basalt', 'Basalt', 'NVIDIA RTX 50 series only'),
  off('airllm', 'AirLLM', 'Windows, Linux or Apple Silicon only'),
  off('flyx', 'flyx', 'NVIDIA RTX 30 series or newer'),
  off('squid5090', 'squid5090', 'NVIDIA RTX 5090 only'),
];
const build = { id: 'macos-arm64-metal', platform: 'darwin', arch: 'arm64', backend: 'metal', assetPattern: 'x', requires: 'An Apple Silicon Mac.' } as const;
const image = (more: Partial<EngineInstall> = {}): EngineInstall => ({ available: [build], ...more });
const chat = (engines: EngineOption[]) => engineGroups({ engines })[0].rows;
const render = (engines: EngineOption[], diffusionInstall?: EngineInstall) =>
  renderToStaticMarkup(<EngineGroups groups={engineGroups({ engines, diffusionInstall })} onChanged={() => undefined} />);

describe('the Engines block', () => {
  it('lists every engine, the ones this machine cannot run last, with the reason in place of the description', () => {
    const rows = chat(mac);
    expect(rows.map((r) => r.id)).toEqual(['llama', 'mlx', 'omlx', 'basalt', 'airllm', 'flyx', 'squid5090']);
    expect(rows.filter((r) => r.disabled).map((r) => r.detail)).toEqual(['Not in this version of Nekko yet', 'NVIDIA RTX 50 series only', 'Windows, Linux or Apple Silicon only', 'NVIDIA RTX 30 series or newer', 'NVIDIA RTX 5090 only']);
    // Nothing to do on a row that cannot be picked.
    expect(rows.filter((r) => r.disabled).every((r) => r.action === null && !r.removable && !r.runtime)).toBe(true);
  });

  it('marks the fastest and the most stable, and offers Use on the installed engines that are not in use', () => {
    const [llama, mlx] = chat(mac);
    expect(llama).toMatchObject({ labels: ['Fastest'], inUse: true, action: null, removable: true, meta: 'b12532' });
    expect(mlx).toMatchObject({ labels: ['Most stable'], inUse: false, action: 'use', removable: true, meta: 'mlx-lm 0.31.3' });
    // One engine can hold both.
    expect(chat([option('llama', 'llama.cpp', { labels: ['fastest', 'stable'] })])[0].labels).toEqual(['Fastest', 'Most stable']);
  });

  it('puts the one primary Install on the fastest engine this machine can run and does not have', () => {
    // The daemon lists usable engines fastest first, so a row above the one in use is a faster engine.
    const rows = chat([
      option('mlx', 'MLX', { labels: ['fastest'], runtime: 'mlx' }),
      option('llama', 'llama.cpp', { runtime: 'llama', installed: true, source: 'managed', inUse: true }),
    ]);
    expect(rows.map((r) => [r.action, r.primary])).toEqual([['install', true], [null, false]]);
    // An engine slower than the one in use is still installable, quietly.
    const slower = chat([
      option('llama', 'llama.cpp', { runtime: 'llama', installed: true, source: 'managed', inUse: true }),
      option('mlx', 'MLX', { runtime: 'mlx' }),
    ]);
    expect(slower.map((r) => [r.action, r.primary])).toEqual([[null, false], ['install', false]]);
    // llama.cpp's own row is never the primary: the model server's install card below already is.
    const none = chat([option('llama', 'llama.cpp', { runtime: 'llama' }), option('mlx', 'MLX', { runtime: 'mlx' })]);
    expect(none.map((r) => [r.action, r.primary])).toEqual([['install', false], ['install', false]]);
  });

  it('offers flyx on an RTX machine: Install while missing, then Use and Uninstall', () => {
    const llama = option('llama', 'llama.cpp', { runtime: 'llama', installed: true, version: 'b12532', source: 'managed', inUse: true });
    const missing = chat([option('flyx', 'flyx', { labels: ['fastest'], runtime: 'flyx' }), llama]);
    expect(missing[0]).toMatchObject({ id: 'flyx', runtime: 'flyx', action: 'install', primary: true, installed: false, removable: false });
    const installed = chat([option('flyx', 'flyx', { labels: ['fastest'], runtime: 'flyx', installed: true, version: 'flyx 0.2.3', source: 'managed' }), llama]);
    expect(installed[0]).toMatchObject({ action: 'use', primary: false, installed: true, removable: true, meta: 'flyx 0.2.3' });
    // The row renders a download mark that asks before installing; the size comes from the install preview, never a number in the row.
    const html = render([option('flyx', 'flyx', { runtime: 'flyx' }), llama]);
    expect(html).toContain('data-engine="flyx"');
    expect(html).toContain('aria-label="Install flyx"');
    expect(html).not.toContain('>Install<');
  });

  it('offers Bloomery below flyx on an RTX machine, and lists it as not in this version on a Mac', () => {
    const llama = option('llama', 'llama.cpp', { labels: ['stable'], runtime: 'llama', installed: true, version: 'b13002', source: 'managed', inUse: true });
    const flyx = option('flyx', 'flyx', { labels: ['fastest'], runtime: 'flyx' });
    const missing = chat([flyx, option('bloomery', 'Bloomery', { runtime: 'bloomery' }), llama]);
    // flyx holds the one primary Install; Bloomery is installable, quietly.
    expect(missing.map((r) => [r.id, r.action, r.primary])).toEqual([['flyx', 'install', true], ['bloomery', 'install', false], ['llama', null, false]]);
    const installed = chat([flyx, option('bloomery', 'Bloomery', { runtime: 'bloomery', installed: true, version: 'bloomery 0.4.6', source: 'managed', inUse: true }), { ...llama, inUse: false }]);
    expect(installed[1]).toMatchObject({ inUse: true, action: null, removable: true, meta: 'bloomery 0.4.6' });
    expect(installed[2]).toMatchObject({ id: 'llama', action: 'use' });
    expect(render([option('bloomery', 'Bloomery', { runtime: 'bloomery' }), llama])).toContain('aria-label="Install Bloomery"');
    const onMac = chat([...mac, off('bloomery', 'Bloomery', 'Not in this version of Nekko yet', 'planned')]);
    expect(onMac.find((r) => r.id === 'bloomery')).toMatchObject({ disabled: true, action: null, detail: 'Not in this version of Nekko yet' });
  });

  it("never removes an engine that is the person's own install", () => {
    const [llama] = chat([option('llama', 'llama.cpp', { runtime: 'llama', installed: true, version: 'b12000', source: 'external', inUse: true })]);
    expect(llama).toMatchObject({ removable: false, meta: 'b12000 · your own install' });
  });

  it('offers Install, then Use and Uninstall, on Basalt on an RTX 50 series machine, and never ranks or labels it', () => {
    const llama = option('llama', 'llama.cpp', { runtime: 'llama', installed: true, version: 'b12751', source: 'managed', inUse: true });
    const rtx = (basalt: Partial<EngineOption>) => [llama, option('basalt', 'Basalt', { runtime: 'basalt', ...basalt }), off('squid5090', 'squid5090', 'NVIDIA RTX 5090 only')];
    const [, missing] = chat(rtx({}));
    expect(missing).toMatchObject({ id: 'basalt', disabled: false, runtime: 'basalt', action: 'install', installed: false, labels: [], inUse: false, removable: false });
    // Never the page's primary Install while llama.cpp is in use: it is the faster engine only by the daemon's listing order.
    const [, here] = chat(rtx({ installed: true, version: 'basalt 0.6.2', source: 'managed' }));
    expect(here).toMatchObject({ action: 'use', installed: true, meta: 'basalt 0.6.2', removable: true, runtime: 'basalt' });
    // Chosen with Use: it is in use, llama.cpp offers Use, and Basalt has nothing left to offer but Uninstall.
    const chosen = chat([{ ...llama, inUse: undefined }, option('basalt', 'Basalt', { runtime: 'basalt', installed: true, source: 'managed', inUse: true })]);
    expect(chosen.map((r) => r.action)).toEqual(['use', null]);
    const html = render(rtx({ installed: true, version: 'basalt 0.6.2', source: 'managed' }));
    expect(html).toContain('data-engine="basalt" data-engine-state="installed"');
    expect(html.match(/>Uninstall<\/button>/g)).toHaveLength(2);
    expect(html).toContain('>Use</button>');
  });

  it('gives image models their own group, hidden on a machine with no build for it', () => {
    expect(engineGroups({ engines: mac }).map((g) => g.id)).toEqual(['chat']);
    expect(engineGroups({ engines: mac, diffusionInstall: { available: [] } }).map((g) => g.id)).toEqual(['chat']);
    const groups = engineGroups({ engines: mac, diffusionInstall: image({ binPath: '/e/sd-server', version: 'master-1086', source: 'managed' }) });
    expect(groups.map((g) => g.title)).toEqual(['Chat models', 'Photo and video models']);
    expect(groups[1].rows[0]).toMatchObject({ id: 'diffusion', inUse: true, action: null, removable: true, meta: 'master-1086' });
    expect(engineGroups({ engines: mac, diffusionInstall: image() })[1].rows[0]).toMatchObject({ inUse: false, action: 'install' });
  });

  it('names the engine in use, and whether finding a model should start on MLX', () => {
    expect(engineInUse({ engines: mac })?.name).toBe('llama.cpp');
    expect(prefersMlx({ engines: mac })).toBe(false);
    expect(prefersMlx({ engines: [option('mlx', 'MLX', { inUse: true })] })).toBe(true);
    expect(prefersMlx({ engines: [option('omlx', 'oMLX', { inUse: true })] })).toBe(true);
    expect(engineInUse({})).toBeUndefined();
    expect(engineGroups(null)).toEqual([]);
  });

  it('renders the rows as the design has them', () => {
    const html = render(mac, image({ binPath: '/e/sd-server', version: 'master-1086', source: 'managed' }));
    expect(html).toContain('Chat models');
    expect(html).toContain('Photo and video models');
    expect(html).toContain('Fastest');
    expect(html).toContain('Most stable');
    expect(html.match(/In use/g)).toHaveLength(2);
    expect(html).toContain('NVIDIA RTX 5090 only');
    expect(html).toContain('data-engine="squid5090" data-engine-state="disabled"');
    expect(html).toContain('data-engine="llama" data-engine-state="in-use"');
    expect(html).toContain('data-engine="mlx" data-engine-state="installed"');
    // A row that cannot be picked is marked so, takes no wash, and has no button.
    const squid = html.slice(html.indexOf('data-engine="squid5090"') - 200, html.indexOf('data-engine="squid5090"') + 600).split('</li>')[0];
    expect(html).toMatch(/aria-disabled="true"[^>]*data-engine="squid5090"/);
    expect(squid).not.toContain('<button');
    // The engine in use offers no Use; the other installed one does.
    expect(html.match(/>Use<\/button>/g)).toHaveLength(1);
    expect(html.match(/>Uninstall<\/button>/g)).toHaveLength(3);
  });

  it('says it is checking until the first status arrives', () => {
    expect(renderToStaticMarkup(<EngineGroups groups={[]} loading onChanged={() => undefined} />)).toContain('Checking engines…');
  });
});
