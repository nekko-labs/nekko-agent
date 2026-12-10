import { describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ protocol: {} }));
import { modResponse } from './modProtocol';

describe('nekko-mod protocol', () => {
  it("serves what the engine returns, under the engine's policy", async () => {
    const call = vi.fn(async () => ({ mime: 'text/html; charset=utf-8', csp: "default-src 'none'", data: Buffer.from('<p>hi</p>').toString('base64') }));
    const res = await modResponse({ url: 'nekko-mod://com.example.gpu/ui/panel.html', method: 'GET' }, call);
    expect(call).toHaveBeenCalledWith('plugins:asset', 'com.example.gpu', 'ui/panel.html');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'");
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.text()).toBe('<p>hi</p>');
  });

  it('answers 404 for anything the engine refuses, a bad address or a non-GET', async () => {
    const refuse = vi.fn(async () => { throw new Error('com.example.gpu is not on'); });
    expect((await modResponse({ url: 'nekko-mod://com.example.gpu/x.html', method: 'GET' }, refuse)).status).toBe(404);
    const call = vi.fn(async () => ({}));
    expect((await modResponse({ url: 'nekko-mod://com.example.gpu/x.html', method: 'POST' }, call)).status).toBe(404);
    expect((await modResponse({ url: 'https://example.com/x', method: 'GET' }, call)).status).toBe(404);
    expect(call).not.toHaveBeenCalled();
  });
});
