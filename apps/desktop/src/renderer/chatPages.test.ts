import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Session } from '@nekko-agent/shared';
import { keepEarlier, readNewest, uploadToChat, wholeOutput, withEarlier } from './chatPages.js';

/** Messages `from`..`to` of a chat, as a page or a read of it brings them. */
const part = (from: number, to: number, extra: Partial<Session> = {}): Session => ({
  id: '@mac:s', title: 'T', createdAt: 0, updatedAt: 0, earlierPages: true, ...(from ? { omittedMessages: from } : {}), ...extra,
  messages: Array.from({ length: to - from }, (_, i) => ({ id: `m${from + i}`, role: 'user', content: '', createdAt: 0 }) as ChatMessage),
});
const ids = (s: Session | null) => s?.messages.map((m) => Number(m.id.slice(1)));
const run = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
const bridge = (api: Record<string, unknown>) => { (globalThis as unknown as { window: unknown }).window = { nekko: api }; };
/** The computer the chat is on, holding `total` messages. */
const computer = (total: number, page = 40) => {
  const getSessionPage = vi.fn(async (_id: string, before?: string | null, limit = page) => {
    const end = before ? Number(before.slice(1)) : total;
    return part(Math.max(0, end - limit), end);
  });
  bridge({ getSessionPage });
  return getSessionPage;
};

afterEach(() => { vi.restoreAllMocks(); });

describe('keepEarlier', () => {
  it('keeps the older messages held when a newer copy starts inside them', () => {
    const next = keepEarlier(part(60, 100), part(90, 110, { title: 'New' }));
    expect(ids(next)).toEqual(run(60, 110));
    expect(next).toMatchObject({ title: 'New', omittedMessages: 60, earlierPages: true });
    expect(keepEarlier(part(0, 100), part(90, 110))).not.toHaveProperty('omittedMessages');
  });

  it('takes the newer copy alone when the two do not meet', () => {
    expect(ids(keepEarlier(part(0, 40), part(60, 100)))).toEqual(run(60, 100));
    // Cut over there: the same place holds another message now.
    const cut = part(90, 100);
    cut.messages[0] = { ...cut.messages[0], id: 'other' };
    expect(keepEarlier(part(60, 100), cut).messages).toBe(cut.messages);
    expect(keepEarlier({ ...part(60, 100), id: '@mac:x' }, part(90, 100)).messages).toHaveLength(10);
  });

  it('takes a whole chat, a copy that goes further back, and a saved copy as they are', () => {
    for (const next of [part(0, 100), part(50, 100), part(90, 100, { savedCopy: { at: 1 } })]) expect(keepEarlier(part(60, 100), next)).toBe(next);
  });

  it('remembers that pages can be read when a reply to a change does not say', () => {
    expect(keepEarlier(part(60, 100), part(20, 100, { earlierPages: undefined })).earlierPages).toBe(true);
  });
});

describe('withEarlier', () => {
  it('puts a page in front, unless the chat no longer starts there', () => {
    const chat = part(60, 100);
    const both = withEarlier(chat, part(20, 60), 'm60');
    expect(ids(both)).toEqual(run(20, 100));
    expect(both.omittedMessages).toBe(20);
    expect(withEarlier(chat, part(0, 60), 'm60')).not.toHaveProperty('omittedMessages');
    expect(withEarlier(chat, part(20, 50), 'm50')).toBe(chat);
    expect(withEarlier(chat, null, 'm60')).toBe(chat);
  });
});

describe('readNewest', () => {
  it('opens with the newest page', async () => {
    const read = computer(500);
    expect(ids(await readNewest('@mac:s', null))).toEqual(run(460, 500));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads a long reply back to what is held, leaving no gap', async () => {
    const read = computer(620);
    expect(ids(await readNewest('@mac:s', part(300, 500)))).toEqual(run(300, 620));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('starts again from the newest when what is held is far behind, or an edit removed it', async () => {
    computer(5000);
    const far = await readNewest('@mac:s', part(0, 100));
    expect(far!.messages.length).toBeLessThanOrEqual(400);
    expect(ids(far)!.at(-1)).toBe(4999);
    expect(far!.omittedMessages).toBe(ids(far)![0]);
    bridge({ getSessionPage: vi.fn().mockResolvedValueOnce(part(560, 600)).mockRejectedValue(new Error('message-gone')) });
    expect(ids(await readNewest('@mac:s', part(300, 500)))).toEqual(run(560, 600));
  });

  it('reads an older computer once, without pages', async () => {
    const getSessionPage = vi.fn(async () => part(200, 500, { earlierPages: undefined }));
    bridge({ getSessionPage });
    expect(ids(await readNewest('@mac:s', part(0, 100)))).toEqual(run(200, 500));
    expect(getSessionPage).toHaveBeenCalledTimes(1);
  });
});

describe('a cut output', () => {
  it('is read in parts to its end', async () => {
    const whole = 'x'.repeat(25);
    const readToolOutput = vi.fn(async (_c: string, _m: string, offset: number) => {
      const next = Math.min(whole.length, offset + 10);
      return { text: whole.slice(offset, next), next, total: whole.length };
    });
    bridge({ readToolOutput });
    expect(await wholeOutput('@mac:s', 'm1')).toBe(whole);
    expect(readToolOutput).toHaveBeenCalledTimes(3);
    bridge({ readToolOutput: async () => null });
    expect(await wholeOutput('@mac:s', 'm1')).toBeNull();
    bridge({ readToolOutput: async () => ({ text: '', next: 0, total: 9 }) });
    expect(await wholeOutput('@mac:s', 'm1'), 'never loops on a part that does not advance').toBe('');
  });
});

describe('uploadToChat', () => {
  it('sends a file in ordered pieces that join to the same bytes', async () => {
    const bytes = new Uint8Array(7 * 1024 * 1024).map((_, i) => i % 251);
    const pieces: string[] = [];
    let at = 0;
    bridge({ uploadAttachment: async (chat: string, _id: string, name: string, offset: number, total: number, chunk: string) => {
      expect([chat, name, offset, total]).toEqual(['@mac:s', 'clip.mp4', at, bytes.length]);
      pieces.push(chunk);
      at += atob(chunk).length;
    } });
    await uploadToChat('@mac:s', new File([bytes], 'clip.mp4'), 'clip.mp4');
    expect(pieces).toHaveLength(3);
    expect(Buffer.concat(pieces.map((p) => Buffer.from(p, 'base64'))).equals(Buffer.from(bytes))).toBe(true);
  });

  it('refuses an empty file, and one over 50 MB before reading it', async () => {
    bridge({});
    await expect(uploadToChat('@mac:s', new File([], 'a'), 'a')).rejects.toThrow('empty');
    await expect(uploadToChat('@mac:s', { size: 50_000_001 } as File, 'a')).rejects.toThrow('50 MB');
  });
});
