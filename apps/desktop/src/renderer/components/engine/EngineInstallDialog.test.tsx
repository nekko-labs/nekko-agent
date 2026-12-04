// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { EngineInstallPreview, EngineOption } from '@nekko-agent/shared';

vi.mock('../../store.js', () => ({ useStore: (select: (s: { pushToast: () => void }) => unknown) => select({ pushToast: () => undefined }) }));
import { EngineGroups } from './Engines.js';
import { installSummary } from './EngineInstallDialog.js';
import { engineGroups } from './engineRows.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no SVG animation API; the download icon plays on hover.
for (const fn of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[fn] ??= () => {};

const build = { id: 'airllm', platform: 'win32', arch: 'x64', backend: 'cuda', assetPattern: 'airllm', requires: 'An NVIDIA graphics card.' } as const;
/** What the daemon's install preview said for AirLLM on an RTX 5090 under Windows. */
const airllm: EngineInstallPreview = {
  runtime: 'airllm',
  version: 'airllm 4.0.1 (uv 0.12.21)',
  build,
  sizeBytes: 2_726_297_600,
  files: [{ name: 'uv-x86_64-pc-windows-msvc.zip', sizeBytes: 17_825_792 }, { name: 'Python, PyTorch and airllm 4.0.1', sizeBytes: 2_708_471_808 }],
};
const flyx: EngineInstallPreview = { runtime: 'flyx', version: 'flyx 0.2.3', build: { ...build, id: '0.2.3' }, sizeBytes: 59_979_776, files: [{ name: 'flyx-0.2.3-windows-x86_64-cuda13.exe', sizeBytes: 59_979_776 }] };

const option = (id: EngineOption['id'], name: string, more: Partial<EngineOption> = {}): EngineOption => ({ id, name, detail: `${name} detail`, state: 'usable', ...more });
const llama = option('llama', 'llama.cpp', { runtime: 'llama', installed: true, version: 'b12658', source: 'managed', inUse: true });

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });

function mount(engines: EngineOption[], previews: Record<string, EngineInstallPreview>) {
  const api = {
    engineInstallPreview: vi.fn(async (runtime: string) => previews[runtime] ?? null),
    engineInstall: vi.fn(async () => ({ ok: true, message: 'Installing.' })),
    engineSettingsSave: vi.fn(async () => undefined),
    engineDownloads: vi.fn(async () => []),
    onDownloadsUpdated: vi.fn(() => () => undefined),
    engineCancelDownload: vi.fn(),
    engineDismissDownload: vi.fn(),
  };
  Object.assign(window, { nekko: api, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const el = document.createElement('div');
  el.id = 'root';
  document.body.append(el);
  root = createRoot(el);
  act(() => root!.render(<EngineGroups groups={engineGroups({ engines })} onChanged={() => undefined} />));
  return api;
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-engine="${id}"]`)!;
const dialog = () => document.querySelector<HTMLElement>('[data-engine-install-dialog]');

describe('installing an engine asks first', () => {
  it('says how much disk it takes and lists the dependencies that come with it', () => {
    const s = installSummary('AirLLM', airllm);
    expect(s.space).toMatch(/^About 2\.\d GB of disk space$/);
    expect(s.parts.map((p) => p.name)).toEqual(['uv-x86_64-pc-windows-msvc.zip', 'Python, PyTorch and airllm 4.0.1']);
    expect(s.note).toContain('dependencies');
    expect(installSummary('flyx', flyx).note).toBe("One download, into Nekko's own folder. Uninstall removes it.");
    // With no preview it never guesses a size.
    expect(installSummary('flyx', null)).toMatchObject({ space: null, parts: [] });
  });

  it('shows a download mark on an engine that is not installed, and selecting the row opens the confirmation', async () => {
    const api = mount([option('flyx', 'flyx', { labels: ['fastest'], runtime: 'flyx' }), llama, option('airllm', 'AirLLM', { runtime: 'airllm' })], { flyx, airllm });
    await flush();
    const icon = row('airllm').querySelector<HTMLButtonElement>('[data-engine-install]')!;
    expect(icon.getAttribute('aria-label')).toBe('Install AirLLM');
    expect(icon.querySelector('svg')).not.toBeNull();
    // The fastest missing engine carries the page's one primary button.
    expect(row('flyx').querySelector('[data-engine-install]')!.className).toContain('btn-primary');
    expect(icon.className).not.toContain('btn-primary');
    expect(row('airllm').querySelector('[data-engine-meta]')!.textContent).toMatch(/GB$/);

    act(() => row('airllm').querySelector<HTMLButtonElement>('[data-engine-select]')!.click());
    expect(dialog()!.textContent).toContain('Install AirLLM?');
    expect(dialog()!.querySelector('[data-install-space]')!.textContent).toMatch(/^About 2\.\d GB of disk space, airllm 4\.0\.1/);
    expect([...dialog()!.querySelectorAll('[data-install-part]')].map((p) => p.firstChild!.textContent)).toEqual(['uv-x86_64-pc-windows-msvc.zip', 'Python, PyTorch and airllm 4.0.1']);
    // Nothing is downloaded by opening it, or by Cancel.
    act(() => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click());
    expect(dialog()).toBeNull();
    expect(api.engineInstall).not.toHaveBeenCalled();
  });

  it('installs only when Install is pressed, through the same install channel as before', async () => {
    const api = mount([option('flyx', 'flyx', { runtime: 'flyx' }), llama], { flyx });
    await flush();
    act(() => row('flyx').querySelector<HTMLButtonElement>('[data-engine-install]')!.click());
    expect(dialog()!.textContent).toContain('flyx-0.2.3-windows-x86_64-cuda13.exe');
    await act(async () => { dialog()!.querySelector<HTMLButtonElement>('[data-install-confirm]')!.click(); });
    await flush();
    expect(api.engineInstall).toHaveBeenCalledWith(undefined, 'flyx');
    expect(dialog()).toBeNull();
  });

  it('selecting an installed engine that is not in use puts it in use', async () => {
    // MLX, not flyx: the download lock the install above took is shared across the module.
    const api = mount([llama, option('mlx', 'MLX', { runtime: 'mlx', installed: true, version: 'mlx-lm 0.31.3', source: 'managed' })], {});
    act(() => row('mlx').querySelector<HTMLButtonElement>('[data-engine-select]')!.click());
    await flush();
    expect(api.engineSettingsSave).toHaveBeenCalledWith({ chatEngine: 'mlx' });
    // The engine already in use has nothing to select.
    expect(row('llama').querySelector('[data-engine-select]')).toBeNull();
  });
});
