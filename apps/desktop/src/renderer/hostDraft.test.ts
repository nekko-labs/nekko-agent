import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerDraft } from '@nekko-agent/shared';
import { draftSessionIds, loadDraft, saveDraft } from './composerDrafts.js';
import { attachHostDraft, liveDraft, pauseHostDraft, seedHostDraft, type LiveDraft } from './hostDraft.js';

type HostState = { revision: string; draft: ComposerDraft | null };
const picture = 'data:image/png;base64,AAAA';
const clip = 'data:video/mp4;base64,AAAA';
const contents = (text: string, rest: Partial<LiveDraft> = {}): LiveDraft => ({ text, images: [], videos: [], paths: [], ...rest });
const portable = (text: string): ComposerDraft => ({ text, images: [], videos: [] });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let host: HostState;
const get = vi.fn(async (_id: string) => host);
const set = vi.fn(async (_id: string, expected: string, draft: ComposerDraft | null) => {
  if (expected !== host.revision) throw new Error('composer-draft-conflict');
  host = { revision: `rev-${set.mock.calls.length}`, draft };
  return { revision: host.revision };
});
const unmount: Array<() => void> = [];
function mount(id: string, allowed: boolean | undefined = true) {
  const apply = vi.fn<(draft: LiveDraft) => void>();
  const composer = attachHostDraft(id, apply);
  composer.allowedOnHost(allowed);
  const detach = () => composer.detach(apply);
  unmount.push(detach);
  return { apply, composer, detach };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  host = { revision: '', draft: null };
  const storage = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) }, nekko: { getComposerDraft: get, setComposerDraft: set } });
});
afterEach(async () => {
  for (const detach of unmount.splice(0)) detach();
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('host composer draft lifecycle', () => {
  it('parks private frames locally through autosave, reload and a mode change', async () => {
    const id = '@paired:video';
    const first = mount(id);
    first.composer.videoDraft(true);
    await first.composer.pending;
    const draft = contents('animate', { images: [picture] });
    first.composer.update(draft);
    await vi.advanceTimersByTimeAsync(500);
    expect(host.draft).toEqual(portable('animate'));
    first.detach();
    expect(loadDraft(id)).toMatchObject({ images: [picture], localFrames: true });
    const reopened = mount(id);
    await reopened.composer.pending;
    expect(liveDraft(id)).toEqual(draft);
    reopened.composer.update({ ...draft, text: 'edited' });
    reopened.composer.flush();
    await reopened.composer.pending;
    expect(host.draft).toEqual(portable('edited'));
    expect(JSON.stringify(set.mock.calls)).not.toContain(picture);
  });
  it('parks a first send, retries its id after a remount, and clears only on its receipt', async () => {
    const id = 'a'.repeat(32);
    const draft = contents('first', { images: [picture], videos: [clip], paths: ['/tmp/file'] });
    const first = mount('first');
    first.composer.update(draft);
    expect(first.composer.prepareFirstSend(draft, id)).toBe(id);
    await first.composer.pending;
    expect(host.draft).toEqual({ text: draft.text, images: draft.images, videos: draft.videos });
    first.detach();
    const retry = mount('first');
    await retry.composer.pending;
    expect(loadDraft('first')).toMatchObject({ ...draft, firstSendId: id });
    expect(retry.composer.prepareFirstSend(draft, 'b'.repeat(32))).toBe(id);
    expect(retry.composer.confirmFirstSend(['b'.repeat(32)])).toBe(false);
    expect(retry.composer.confirmFirstSend([id])).toBe(true);
    await retry.composer.pending;
    expect(host.draft).toBeNull();
    expect(liveDraft('first')).toEqual(contents(''));
    expect(draftSessionIds().has('first')).toBe(false);
  });

  it('skips idle image progress and checks a pending receipt only once at a time', async () => {
    const { composer } = mount('progress', false);
    let reads = 0;
    const read = async () => { reads++; return ['a'.repeat(32)]; };
    await composer.checkPhotoReceipt(read);
    expect(reads).toBe(0);
    const draft = contents('animate');
    composer.update(draft);
    composer.prepareFirstSend(draft, 'a'.repeat(32), true);
    await Promise.all([composer.checkPhotoReceipt(read), composer.checkPhotoReceipt(read)]);
    await composer.checkPhotoReceipt(read);
    expect(reads).toBe(1);
  });

  it('keeps unsent attachments when a parked Photo receipt arrives after switching modes', () => {
    const first = mount('photo', false);
    const draft = contents('edit', { images: [picture], videos: [clip], paths: ['/tmp/file'] });
    first.composer.update(draft);
    const id = first.composer.prepareFirstSend(draft, 'a'.repeat(32), true);
    first.detach();
    const reopened = mount('photo', false);
    expect(reopened.composer.confirmFirstSend([id])).toBe(true);
    expect(liveDraft('photo')).toEqual(contents('', { videos: [clip], paths: ['/tmp/file'] }));
  });

  it('does not clear a newer edit when the old first send lands', async () => {
    const { composer } = mount('edited', false);
    const draft = contents('first');
    composer.update(draft);
    const id = composer.prepareFirstSend(draft, 'a'.repeat(32));
    composer.update(contents('newer'));
    composer.flush();
    expect(composer.confirmFirstSend([id])).toBe(false);
    expect(loadDraft('edited')?.text).toBe('newer');
    expect(set).not.toHaveBeenCalled();
  });

  it('can clear a confirmed first draft after its composer unmounts', async () => {
    const { composer, detach } = mount('closed');
    const draft = contents('first');
    composer.update(draft);
    const id = composer.prepareFirstSend(draft, 'a'.repeat(32));
    await composer.pending;
    detach();
    expect(composer.confirmFirstSend([id])).toBe(true);
    await composer.pending;
    expect(host.draft).toBeNull();
    expect(draftSessionIds().has('closed')).toBe(false);
  });

  it('migrates legacy text and portable media only when the host is new', async () => {
    saveDraft('new', contents('legacy', { images: [picture, '/tmp/local.png'], videos: [clip], paths: ['/tmp/file.txt'] }));
    const { composer } = mount('new');
    await composer.pending;
    expect(set).toHaveBeenCalledExactlyOnceWith('new', '', { text: 'legacy', images: [picture], videos: [clip] });
    expect(liveDraft('new')?.paths).toEqual(['/tmp/file.txt']);
  });

  it('hydrates on mount and focus, adopting changes and clear revisions without writing them back', async () => {
    saveDraft('focus', contents('stale', { paths: ['/tmp/local'] }), { revision: 'old', dirty: false });
    host = { revision: 'current', draft: { ...portable('another device'), images: [picture] } };
    const { composer, apply } = mount('focus');
    composer.refresh(); // mount and focus may coincide
    await composer.pending;
    expect(get).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenLastCalledWith(contents('another device', { images: [picture], paths: ['/tmp/local'] }));
    host = { revision: 'clear', draft: null };
    composer.refresh();
    await composer.pending;
    expect(liveDraft('focus')).toEqual(contents('', { paths: ['/tmp/local'] }));
    expect(set).not.toHaveBeenCalled();
  });

  it('does not poll, debounces typing, and flushes the latest edit on detach', async () => {
    const { composer, detach } = mount('flush');
    await composer.pending;
    composer.update(contents('first'));
    await vi.advanceTimersByTimeAsync(350);
    composer.update(contents('last'));
    await vi.advanceTimersByTimeAsync(399);
    expect(set).not.toHaveBeenCalled();
    expect(liveDraft('flush')?.text).toBe('last');
    detach();
    expect(liveDraft('flush')).toBeUndefined();
    await composer.pending;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledExactlyOnceWith('flush', '', portable('last'));
  });

  it('does not let late hydration replace edits or use their new host revision', async () => {
    const response = deferred<HostState>();
    get.mockReturnValueOnce(response.promise);
    const { composer } = mount('late');
    composer.update(contents('local keystrokes'));
    response.resolve({ revision: 'other', draft: portable('remote keystrokes') });
    await composer.pending;
    expect(liveDraft('late')?.text).toBe('local keystrokes');
    expect(set).not.toHaveBeenCalled();
    expect(loadDraft('late')?.sync?.dirty).toBe(true);
  });

  it('keeps the conflicting local edit across refocus and remount without clobbering the host', async () => {
    host = { revision: 'base', draft: portable('old') };
    const first = mount('conflict');
    await first.composer.pending;
    first.composer.update(contents('my edit'));
    host = { revision: 'remote-changed', draft: portable('someone else') };
    await vi.advanceTimersByTimeAsync(400);
    expect(set).toHaveBeenCalledExactlyOnceWith('conflict', 'base', portable('my edit'));
    first.composer.refresh();
    await first.composer.pending;
    first.detach();
    const next = mount('conflict');
    await next.composer.pending;
    expect(liveDraft('conflict')?.text).toBe('my edit');
    expect(host.draft).toEqual(portable('someone else'));
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('sends a clear after an in-flight write and cannot resurrect from stale teardown', async () => {
    const first = mount('send');
    await first.composer.pending;
    const reply = deferred<{ revision: string }>();
    set.mockImplementationOnce(async (_id, _revision, draft) => {
      host = { revision: 'saving', draft };
      return reply.promise;
    });
    const outgoing = contents('send me');
    first.composer.update(outgoing);
    first.composer.flush();
    first.composer.update(contents(''), outgoing);
    first.composer.flush();
    first.detach();
    reply.resolve({ revision: 'saving' });
    await first.composer.pending;
    expect(set.mock.calls).toEqual([['send', '', portable('send me')], ['send', 'saving', null]]);
    expect(draftSessionIds().has('send')).toBe(false);
    const second = mount('send');
    await second.composer.pending;
    expect(liveDraft('send')).toEqual(contents(''));
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('does not clear an unseen different host draft when sending before hydration', async () => {
    saveDraft('unseen', contents('parked'));
    host = { revision: 'unseen', draft: portable('remote text') };
    const { composer } = mount('unseen');
    composer.update(contents(''), contents('parked'));
    composer.flush();
    await composer.pending;
    expect(set).not.toHaveBeenCalled();
    expect(liveDraft('unseen')).toEqual(contents(''));
  });

  it('does not read or write for private chats and ignores an in-flight read after opting out', async () => {
    const privateChat = mount('private', false);
    privateChat.composer.update(contents('kept here'));
    privateChat.composer.flush();
    privateChat.composer.refresh();
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(loadDraft('private')?.text).toBe('kept here');
    const response = deferred<HostState>();
    get.mockReturnValueOnce(response.promise);
    const { composer } = mount('turned-private');
    composer.update(contents('only here'));
    composer.allowedOnHost(false);
    response.resolve({ revision: 'other', draft: portable('remote') });
    await composer.pending;
    expect(liveDraft('turned-private')?.text).toBe('only here');
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps the typed draft when a mode turns incognito on and then off again', async () => {
    const { composer } = mount('mode-switch');
    await composer.pending;
    composer.update(contents('half a thought'));
    await vi.advanceTimersByTimeAsync(400);
    expect(host.draft).toEqual(portable('half a thought'));
    // Private mode: the engine drops the stored payload under a fresh revision.
    composer.allowedOnHost(false);
    host = { revision: 'discarded', draft: null };
    // Back to Everyday: draft sync comes back on.
    composer.allowedOnHost(true);
    await composer.pending;
    expect(liveDraft('mode-switch')?.text).toBe('half a thought');
    expect(loadDraft('mode-switch')?.text).toBe('half a thought');
    expect(host.draft).toEqual(portable('half a thought'));
  });

  it('keeps text typed while incognito when draft sync comes back on', async () => {
    const { composer } = mount('typed-private');
    await composer.pending;
    composer.allowedOnHost(false);
    host = { revision: 'discarded', draft: null };
    composer.update(contents('typed while private'));
    await vi.advanceTimersByTimeAsync(400);
    composer.allowedOnHost(true);
    await composer.pending;
    expect(liveDraft('typed-private')?.text).toBe('typed while private');
    expect(host.draft).toEqual(portable('typed while private'));
  });

  it('shows a handed-over draft at once when the host read is left for later', async () => {
    seedHostDraft('later', 'r1', { text: 'half a thought', images: [], videos: [] });
    const apply = vi.fn<(draft: LiveDraft) => void>();
    const composer = attachHostDraft('later', apply);
    unmount.push(() => composer.detach(apply));
    composer.allowedOnHost(true, false);
    expect(apply.mock.lastCall![0].text).toBe('half a thought');
    expect(get).not.toHaveBeenCalled();
    composer.refresh();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('seeds acknowledged Run on media above the parking budget without rewriting the host', async () => {
    const draft = { ...portable('moved'), videos: [`data:video/mp4;base64,${'A'.repeat(4_100_000)}`] };
    host = { revision: 'moved', draft };
    seedHostDraft('destination', host.revision, draft);
    const { composer } = mount('destination');
    expect(liveDraft('destination')?.videos).toEqual(draft.videos);
    await composer.pending;
    expect(loadDraft('destination')?.videos).toEqual([]);
    expect(liveDraft('destination')?.videos).toEqual(draft.videos);
    expect(set).not.toHaveBeenCalled();
  });

  it('drains the source before Run on, suppressing newer queued writes and teardown', async () => {
    const source = mount('source');
    await source.composer.pending;
    const reply = deferred<{ revision: string }>();
    set.mockReturnValueOnce(reply.promise);
    source.composer.update(contents('in flight'));
    source.composer.flush();
    source.composer.update(contents('latest'));
    const paused = pauseHostDraft('source');
    let drained = false;
    void paused.then(() => { drained = true; });
    await vi.advanceTimersByTimeAsync(400);
    expect(drained).toBe(false);
    reply.resolve({ revision: 'saved' });
    const handoff = await paused;
    expect(liveDraft('source')?.text).toBe('latest');
    handoff.finish();
    source.detach();
    expect(loadDraft('source')).toBeNull();
    expect(set).toHaveBeenCalledExactlyOnceWith('source', '', portable('in flight'));
  });

  it('resumes a cancelled Run on and flushes an edit parked during the pause', async () => {
    const { composer } = mount('cancelled');
    await composer.pending;
    const handoff = await pauseHostDraft('cancelled');
    composer.update(contents('kept on this host'));
    await vi.advanceTimersByTimeAsync(400);
    expect(set).not.toHaveBeenCalled();
    handoff.resume();
    await composer.pending;
    expect(set).toHaveBeenCalledExactlyOnceWith('cancelled', '', portable('kept on this host'));
  });

});
