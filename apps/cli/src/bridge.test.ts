import { describe, expect, it, vi } from 'vitest';
import { WATCH_TOOL, TITLE_TOOL, GENERATE_IMAGE_TOOL, EDIT_IMAGE_TOOL, MEDIA_MODELS_TOOL, GENERATE_VIDEO_TOOL, callNekkod, handleBridgeMessage, offeredTools } from './bridge.js';

function reply(status: number, body: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

describe('handleBridgeMessage', () => {
  it('lists only the Nekko tools it was told to offer: permission prompts never come here', async () => {
    const r = (await handleBridgeMessage({ id: 1, method: 'tools/list' })) as any;
    expect(r.result.tools).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('approve');
  });

  it('refuses an unknown tool as an error and ignores notifications', async () => {
    const r = (await handleBridgeMessage({ id: 3, method: 'tools/call', params: { name: 'approve', arguments: {} } })) as any;
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('Unknown tool');
    await expect(handleBridgeMessage({ method: 'notifications/initialized' })).resolves.toBeUndefined();
  });
});

describe('the Nekko watch tool on the bridge', () => {
  it('is offered only when nekkod asks for it, and never an unknown name', () => {
    expect(offeredTools(undefined)).toEqual([]);
    expect(offeredTools('')).toEqual([]);
    expect(offeredTools('agent_watch')).toEqual([WATCH_TOOL]);
    expect(offeredTools('agent_watch, agent_watch,run_shell')).toEqual([WATCH_TOOL]);
  });

  it('lists the watch only when offered', async () => {
    const without = (await handleBridgeMessage({ id: 1, method: 'tools/list' })) as any;
    expect(without.result.tools).toEqual([]);
    const withWatch = (await handleBridgeMessage({ id: 1, method: 'tools/list' }, [WATCH_TOOL])) as any;
    expect(withWatch.result.tools.map((t: any) => t.name)).toEqual(['agent_watch']);
  });

  it('runs an offered call through nekkod and marks a refusal as an error', async () => {
    const run = vi.fn(async () => ({ ok: true as const, text: 'Watch armed: w1.' }));
    const msg = { id: 2, method: 'tools/call', params: { name: 'agent_watch', arguments: { action: 'list' } } };
    const r = (await handleBridgeMessage(msg, [WATCH_TOOL], run)) as any;
    expect(run).toHaveBeenCalledWith({ name: 'agent_watch', input: { action: 'list' } });
    expect(r.result).toEqual({ content: [{ type: 'text', text: 'Watch armed: w1.' }] });
    const refused = (await handleBridgeMessage(msg, [WATCH_TOOL], async () => ({ ok: false, error: 'Not on a Claude plan.' }))) as any;
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toBe('Not on a Claude plan.');
  });

  it('does not run the watch when it was not offered', async () => {
    const run = vi.fn(async () => ({ ok: true as const, text: 'should not run' }));
    const r = (await handleBridgeMessage({ id: 3, method: 'tools/call', params: { name: 'agent_watch', arguments: {} } }, [], run)) as any;
    expect(run).not.toHaveBeenCalled();
    expect(r.result.content[0].text).toContain('Unknown tool');
  });

  it('posts to /harness/tool with the bridge token and fails closed', async () => {
    const fetchImpl = reply(200, { ok: true, text: 'Cancelled watch w1' });
    await expect(callNekkod('http://127.0.0.1:9', 'tok', { name: 'agent_watch', input: { action: 'cancel', id: 'w1' } }, fetchImpl)).resolves.toEqual({ ok: true, text: 'Cancelled watch w1' });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('http://127.0.0.1:9/harness/tool');
    expect(init.headers.Authorization).toBe('Bearer tok');
    for (const bad of [reply(401, {}), reply(200, { ok: true }), vi.fn(async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch]) {
      expect((await callNekkod('http://x', 't', { name: 'agent_watch', input: {} }, bad)).ok).toBe(false);
    }
  });
});


describe('the in-turn title tool on the bridge', () => {
  it('registers naming only when requested, independently of watches', async () => {
    expect(offeredTools('set_chat_title,set_chat_title,unknown')).toEqual([TITLE_TOOL]);
    const tools = offeredTools('agent_watch,set_chat_title');
    expect(tools).toEqual([WATCH_TOOL, TITLE_TOOL]);
    const listed = await handleBridgeMessage({ id: 1, method: 'tools/list' }, tools) as any;
    expect(listed.result.tools).toEqual([WATCH_TOOL, TITLE_TOOL]);
    expect(TITLE_TOOL.inputSchema.required).toEqual(['title']);
  });

  it('runs only offered naming calls and surfaces daemon refusals', async () => {
    const msg = { id: 2, method: 'tools/call', params: { name: 'set_chat_title', arguments: { title: 'Fix chat naming' } } };
    const run = vi.fn(async () => ({ ok: true as const, text: 'Chat title updated.' }));
    await handleBridgeMessage(msg, [], run);
    expect(run).not.toHaveBeenCalled();
    const answer = await handleBridgeMessage(msg, [TITLE_TOOL], run) as any;
    expect(run).toHaveBeenCalledWith({ name: 'set_chat_title', input: { title: 'Fix chat naming' } });
    expect(answer.result.content[0].text).toBe('Chat title updated.');
    const refused = await handleBridgeMessage(msg, [TITLE_TOOL], async () => ({ ok: false, error: 'Title already chosen.' })) as any;
    expect(refused.result.isError).toBe(true);
  });

  it('sends naming only through the authenticated tool endpoint', async () => {
    const fetchImpl = reply(200, { ok: true, text: 'Chat title updated.' });
    const call = { name: 'set_chat_title', input: { title: 'Fix chat naming' } };
    await callNekkod('http://127.0.0.1:9', 'title-token', call, fetchImpl);
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('http://127.0.0.1:9/harness/tool');
    expect(init.headers.Authorization).toBe('Bearer title-token');
    expect(JSON.parse(init.body)).toEqual(call);
  });
});

describe('the picture tools on the bridge', () => {
  it('are offered only when nekkod names them', () => {
    expect(offeredTools('agent_watch')).toEqual([WATCH_TOOL]);
    expect(offeredTools('generate_image,edit_image,media_models')).toEqual([GENERATE_IMAGE_TOOL, EDIT_IMAGE_TOOL, MEDIA_MODELS_TOOL]);
  });

  it('match the Nekko engine chat\'s tools, without the project path the bridge leaves to Claude Code', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const catalog = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'crates', 'nekko-turn', 'src', 'catalog.json'), 'utf8'));
    const engine = Object.fromEntries(([...catalog.tools.media, catalog.tools.video] as Array<{ name: string; parameters: { properties: Record<string, unknown>; required: string[] } }>).map((t) => [t.name, t.parameters]));
    for (const tool of [GENERATE_IMAGE_TOOL, EDIT_IMAGE_TOOL, MEDIA_MODELS_TOOL, GENERATE_VIDEO_TOOL]) {
      const own = Object.keys(tool.inputSchema.properties as object);
      // The bridge leaves project paths to Claude Code, and has no cloud clips (their length, audio and resolution).
      const theirs = Object.keys(engine[tool.name]!.properties).filter((k) => !['path', 'inspect', 'duration', 'audio', 'resolution', 'format'].includes(k));
      expect(own).toEqual(theirs);
      expect((tool.inputSchema as { required?: string[] }).required ?? []).toEqual(engine[tool.name]!.required ?? []);
    }
  });

  it('answer with the text and the pictures as MCP image content', async () => {
    const run = vi.fn(async () => ({ ok: true as const, text: 'Made the picture.', images: ['iVBORw0KGgo=', '/9j/4AAQ'] }));
    const msg = { id: 9, method: 'tools/call', params: { name: 'generate_image', arguments: { prompt: 'a kite' } } };
    const r = (await handleBridgeMessage(msg, [GENERATE_IMAGE_TOOL], run)) as any;
    expect(r.result).toEqual({ content: [{ type: 'text', text: 'Made the picture.' }, { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }, { type: 'image', data: '/9j/4AAQ', mimeType: 'image/jpeg' }] });
  });

  it('carry the pictures from nekkod and drop anything that is not one', async () => {
    const fetchImpl = reply(200, { ok: true, text: 'Made the picture.', images: ['AAAA', 7, ''] });
    await expect(callNekkod('http://x', 't', { name: 'generate_image', input: { prompt: 'a kite' } }, fetchImpl)).resolves.toEqual({ ok: true, text: 'Made the picture.', images: ['AAAA'] });
  });
});
