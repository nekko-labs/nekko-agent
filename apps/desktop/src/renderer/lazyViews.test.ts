import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { splitView } from './lazyViews.js';

const here = (f: string) => new URL(f, import.meta.url);

describe('code splitting of the non-default views', () => {
  it('keeps every split view out of the entry imports', () => {
    const app = readFileSync(here('./App.tsx'), 'utf8');
    for (const v of ['Artifacts', 'Skills', 'Training', 'Workflows', 'DesignBoard', 'ModelsWorkspace', 'Connectors', 'Memory', 'Settings', 'Onboarding']) {
      expect(app, v).not.toMatch(new RegExp(`from '\\./views/${v}\\w*\\.js'`));
    }
    expect(app).toMatch(/from '\.\/lazyViews\.js'/);
  });

  it('renders an idle-loaded page directly on the first visit', async () => {
    const Page = () => null;
    const load = vi.fn(async () => ({ default: Page }));
    const View = splitView(load);
    expect(load).not.toHaveBeenCalled();
    await View.preload();
    expect(View().type).toBe(Page);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('leaves the lazy path intact when prefetch fails', async () => {
    const View = splitView(async () => { throw new Error('offline'); });
    const fallback = View().type;
    await expect(View.preload()).rejects.toThrow('offline');
    expect(View().type).toBe(fallback);
  });

  it('loads qrcode on demand', () => {
    for (const f of ['./components/RemoteAccess.tsx', './components/security/SecuritySettings.tsx', './components/cloud/RecoveryKeyDialog.tsx']) {
      const src = readFileSync(here(f), 'utf8');
      expect(src, f).not.toMatch(/import QRCode from 'qrcode'/);
      expect(src, f).toMatch(/import\('qrcode'\)/);
    }
  });
});
