// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReplyMark } from '@nekko-agent/shared';
import { latestReviewReply, markReplyViewed, observeReviewReply, useReplyNeedsReview } from './replyReview.js';

const reply: ReplyMark = { id: 'a', at: 200 };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('finished replies', () => {
  it('uses the newest reply and excludes interrupted, archived and private chats', () => {
    expect(latestReviewReply({ latestReply: reply })).toBe(reply);
    expect(latestReviewReply({})).toBeUndefined();
    expect(latestReviewReply({ latestReply: { ...reply, interrupted: true } })).toBeUndefined();
    expect(latestReviewReply({ latestReply: reply, incognito: true })).toBeUndefined();
    expect(latestReviewReply({ latestReply: reply, archivedAt: 250 })).toBeUndefined();
  });

  it('uses the owner’s cutoff and sends the exact receipt to the qualified chat', () => {
    const markReplyViewedRemote = vi.fn(async () => true);
    vi.stubGlobal('nekko', { markReplyViewed: markReplyViewedRemote });
    const root = createRoot(document.createElement('div'));
    const id = '@mac:s_one';
    localStorage.setItem('nekko.replyReview.startedAt', '300');
    let pending = false;
    function Card({ result }: { result: ReplyMark }) {
      pending = useReplyNeedsReview(id, result);
      return null;
    }
    try {
      act(() => root.render(<Card result={{ ...reply, needsReview: true }} />));
      expect(pending).toBe(true);
      act(() => markReplyViewed(id, { ...reply, needsReview: true }));
      expect(markReplyViewedRemote).toHaveBeenCalledWith(id, reply);
      expect(pending).toBe(false);
      act(() => root.render(<Card result={{ id: 'b', at: 400, needsReview: true }} />));
      expect(pending).toBe(true);
      act(() => root.render(<Card result={{ id: 'b', at: 400, needsReview: false }} />));
      expect(pending).toBe(false);
    } finally { act(() => root.unmount()); }
  });

  it('ignores existing history, persists a viewed reply and flags a different reply in the same chat', () => {
    vi.spyOn(Date, 'now').mockReturnValue(100);
    const host = document.createElement('div');
    let root = createRoot(host);
    function Item({ result }: { result: ReplyMark }) {
      return <span>{useReplyNeedsReview('chat-a', result) ? 'Needs review' : 'Normal'}</span>;
    }
    try {
      act(() => root.render(<Item result={{ ...reply, at: 99 }} />));
      expect(host.textContent).toBe('Normal');
      act(() => root.render(<Item result={reply} />));
      expect(host.textContent).toBe('Needs review');
      act(() => markReplyViewed('chat-a', reply));
      expect(host.textContent).toBe('Normal');
      act(() => root.unmount());
      root = createRoot(host);
      act(() => root.render(<Item result={{ ...reply }} />));
      expect(host.textContent).toBe('Normal');
      act(() => root.render(<Item result={{ ...reply, id: 'b' }} />));
      expect(host.textContent).toBe('Needs review');
    } finally { act(() => root.unmount()); }
  });

  it('waits for a real intersection in the foreground, ignoring background and stale callbacks', () => {
    const reader = vi.fn();
    const observers: IntersectionObserverCallback[] = [];
    class Observer {
      constructor(callback: IntersectionObserverCallback) { observers.push(callback); }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', Observer);
    let focus = false;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focus);
    const stop = observeReviewReply(document.createElement('div'), reader);
    const emit = (index: number, isIntersecting: boolean, height: number) => observers[index]([
      { isIntersecting, intersectionRect: { width: 100, height } } as IntersectionObserverEntry,
    ], {} as IntersectionObserver);
    try {
      expect(observers).toHaveLength(0);
      focus = true;
      window.dispatchEvent(new Event('focus'));
      emit(0, false, 0);
      emit(0, true, 0);
      expect(reader).not.toHaveBeenCalled();
      focus = false;
      window.dispatchEvent(new Event('blur'));
      emit(0, true, 25);
      focus = true;
      window.dispatchEvent(new Event('focus'));
      emit(0, true, 25);
      expect(reader).not.toHaveBeenCalled();
      emit(1, true, 25);
      expect(reader).toHaveBeenCalledTimes(1);
    } finally { stop?.(); }
  });
});
