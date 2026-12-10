import { describe, expect, it } from 'vitest';
import { modFrameUrl, modRequest } from './modPolicy';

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
