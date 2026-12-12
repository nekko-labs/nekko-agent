import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { modFrameUrl, modNavigationAllowed, modRequest } from './modPolicy';

describe('nekko-mod addresses', () => {
  it('builds a frame address from a plugin id and its entry', () => {
    expect(modFrameUrl('com.example.gpu', 'ui/panel.html')).toBe('nekko-mod://com.example.gpu/ui/panel.html');
    expect(modFrameUrl('com.example.gpu', 'a b.html')).toBe('nekko-mod://com.example.gpu/a%20b.html');
    for (const bad of ['../x.html', '/x.html', 'a//b', 'a\\b', '']) expect(modFrameUrl('com.example.gpu', bad)).toBeNull();
    expect(modFrameUrl('Not An Id', 'x.html')).toBeNull();
  });

  it('reads the plugin and path back from a request; the engine decides the rest', () => {
    expect(modRequest('nekko-mod://com.example.gpu/ui/a%20b.html')).toEqual({ plugin: 'com.example.gpu', path: 'ui/a b.html' });
    expect(modRequest('https://com.example.gpu/x.html')).toBeNull();
    expect(modRequest('nekko-mod://com.example.gpu/')).toBeNull();
    expect(modRequest('nekko-mod://bad_host/x')).toBeNull();
  });
});

describe('plugin frame navigation (#4337)', () => {
  const gpu = 'nekko-mod://com.example.gpu/ui/panel.html';
  it("keeps a plugin frame on its own plugin's files", () => {
    expect(modNavigationAllowed(gpu, 'nekko-mod://com.example.gpu/ui/other.html')).toBe(true);
    for (const away of ['https://evil.example/?d=secret', 'http://127.0.0.1:1/', 'data:text/html,x', 'about:blank', 'file:///etc/passwd', 'nekko-mod://com.example.other/x.html', 'NEKKO-MOD://com.example.other/x.html']) {
      expect(modNavigationAllowed(gpu, away), away).toBe(false);
    }
  });

  it('holds whoever starts it, and lets the app load a frame in the first place', () => {
    expect(modNavigationAllowed('about:blank', gpu)).toBe(true);
    expect(modNavigationAllowed('', gpu)).toBe(true);
    expect(modNavigationAllowed('about:blank', 'https://evil.example/', gpu)).toBe(false);
    // Not a plugin frame: not this rule's business (the Browser pane, the app's own frames).
    expect(modNavigationAllowed('https://example.com/', 'https://other.example/')).toBe(true);
  });
});

describe("the window's frame-src (#4337)", () => {
  // A data: or blob: navigation doesn't reach main's guard; the window's policy refuses it instead.
  it('lets no frame load a data: or blob: page', () => {
    const html = readFileSync(new URL('./renderer/index.html', import.meta.url), 'utf8');
    const frameSrc = /frame-src ([^;"]+)/.exec(html)?.[1] ?? '';
    expect(frameSrc).toContain('nekko-mod:');
    expect(frameSrc).not.toMatch(/data:|blob:|\*/);
  });
});
