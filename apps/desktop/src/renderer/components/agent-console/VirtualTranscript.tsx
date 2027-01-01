import { observeReviewReply } from '../../replyReview.js';
import { attachTimestampSwipe } from './timestampSwipe.js';
import React, { memo, startTransition, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { RowKeyContext, RowMemoryContext } from './rowState.js';
import { bottomRange, covers, isPinned, overlaps, prefixOffsets, rangeFor, sameRange, shiftAbove, type RowRange } from './virtualGeometry.js';

/**
 * The transcript, windowed: only the rows near the viewport are in the DOM.
 *
 * A chat with thousands of messages used to mount (and re-render) every one of
 * them, so typing, streaming and switching all paid for the whole history.
 * Here each row is measured once it has rendered, by one ResizeObserver shared
 * across the list, and its height is cached by row key (per chat, so coming
 * back to a chat starts from real sizes). Rows that have never rendered are
 * placed by an estimate; the space above and below the rendered window is
 * padding on the list, so the scrollbar still spans the whole conversation.
 *
 * Scrolling follows the old contract. While the reader is at the bottom the
 * list sticks there as the reply grows; once they scroll up it stays put, and
 * when a row above them changes size (an estimate corrected by a measurement)
 * the scroll position moves by the same amount so what they are reading does
 * not jump. All of that happens in the ResizeObserver callback, after layout
 * and before paint, so no frame shows the intermediate state.
 *
 * A pane kept mounted out of sight keeps its layout (the workspace view hides
 * it with content-visibility), so it comes back where it was left. If it is
 * ever hidden with display:none instead, it measures as zero: those readings
 * are ignored, and the scroll position is put back when it is shown again.
 */

/**
 * The gap after a row, matching the `space-y-5` the transcript column used
 * when every part of every message was one flat list of siblings. A row may
 * ask for less (`gapAfter`): a PR card's own 8 px margin used to win over the
 * list's, and rows reproduce that rather than re-spacing the transcript.
 */
export const ROW_GAP = 20;

export interface VirtualRow {
  key: string;
  /** Space after this row when another follows it (default ROW_GAP). */
  gapAfter?: number;
}
/** Rows kept rendered past each edge of the viewport while following the bottom, in pixels. */
const OVERSCAN = 500;
/**
 * Once the reader scrolls, the window is rebuilt with this much past each
 * edge, and then left alone until the viewport comes within KEEP_READY of
 * either end of it. Re-rendering whenever one row crossed the edge meant a
 * React render (markdown, highlighted code) on most scroll frames; this way a
 * few larger batches are rendered, as a transition React can yield in, while
 * the rows already there keep the compositor-driven scroll filled.
 */
const SCROLL_OVERSCAN = 1200;
const KEEP_READY = 400;
/** How close to the first row counts as near it, in pixels: far enough that older rows arrive before the reader does. */
const NEAR_TOP = 1500;
/** Chats whose row heights are kept once their pane is gone. */
const HEIGHT_CACHES = 12;

/**
 * The rows to render. Following the bottom: the newest screenful plus
 * OVERSCAN. Scrolled: the rows already rendered while they still reach
 * KEEP_READY past the viewport, otherwise a fresh window SCROLL_OVERSCAN wide.
 */
function pickRange(o: Float64Array, current: RowRange | null, pinned: boolean, view: { top: number; height: number }): RowRange {
  if (pinned) return bottomRange(o, view.height, OVERSCAN);
  const bottom = view.top + view.height;
  if (current && covers(o, current, view.top, bottom, KEEP_READY)) return current;
  return rangeFor(o, view.top, bottom, SCROLL_OVERSCAN);
}

const heightCaches = new Map<string, Map<string, number>>();

function heightsFor(cacheKey: string): Map<string, number> {
  let m = heightCaches.get(cacheKey);
  if (m) heightCaches.delete(cacheKey);
  else m = new Map();
  heightCaches.set(cacheKey, m);
  while (heightCaches.size > HEIGHT_CACHES) heightCaches.delete(heightCaches.keys().next().value!);
  return m;
}

export interface VirtualTranscriptHandle {
  /** Follow the bottom again and go there. */
  scrollToBottom(behavior?: ScrollBehavior): void;
  /** Bring a row to the top of the viewport, rendering it first if it is far away. */
  scrollToKey(key: string, behavior?: ScrollBehavior): void;
  /** Move the view by `delta` pixels and stop following the bottom (find-in-chat centring a match). */
  scrollByPx(delta: number): void;
}

export interface VirtualTranscriptProps<R extends VirtualRow> {
  rows: readonly R[];
  /** Must be stable across renders that don't change what rows look like. */
  renderRow: (row: R) => React.ReactNode;
  /** Height in pixels (gap included) for a row that has not been measured yet. */
  estimate: (row: R) => number;
  /** Which chat these rows belong to, for the height cache. */
  cacheKey: string;
  /** Classes of the content column (width, gap between children). */
  className: string;
  /** Rendered above the rows (the empty state). */
  header?: React.ReactNode;
  /** Rendered below the rows: the live turn and the status lines. */
  footer?: React.ReactNode;
  onPinnedChange?: (pinned: boolean) => void;
  /** The conversation grew at the bottom while the reader was scrolled up. */
  onGrowWhileUnpinned?: () => void;
  /** The reader is near the first row (or the rows don't fill the view): older ones may be loaded. */
  onNearTop?: () => void;
  /** A row's time, shown when the reader swipes the transcript left. */
  stampOf?: (row: R) => string | undefined;
  /** Only this saved reply can be acknowledged by coming into view. */
  reviewRowKey?: string;
  onReviewRowVisible?: () => void;
  ref?: React.Ref<VirtualTranscriptHandle>;
}

/** Keep gesture listeners out of React's render path; see timestampSwipe.ts. */
function useSwipeToRevealTimes(scrollRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = scrollRef.current;
    if (el) return attachTimestampSwipe(el);
  }, [scrollRef]);
}

function VirtualTranscriptImpl<R extends VirtualRow>({
  rows, renderRow, estimate, cacheKey, className, header, footer, onPinnedChange, onGrowWhileUnpinned, onNearTop, stampOf, reviewRowKey, onReviewRowVisible, ref,
}: VirtualTranscriptProps<R>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const heights = useMemo(() => heightsFor(cacheKey), [cacheKey]);
  const memory = useMemo(() => new Map<string, unknown>(), [cacheKey]);
  const [measured, setMeasured] = useState(0);
  const [, setWindowTick] = useState(0);

  const pinned = useRef(true);
  const hidden = useRef(false);
  const savedTop = useRef(0);
  /** Where the list was last left, by the reader or by us, to tell a scroll up from content moving. */
  const lastTop = useRef(0);
  const contentHeight = useRef(0);
  /** Where the rows start in the scrolled content, below the header, as last read from the DOM. */
  const listTop = useRef(0);
  /** The viewport in list coordinates, as last read from the DOM. */
  const view = useRef({ top: 0, height: typeof window === 'undefined' ? 800 : window.innerHeight });

  const offsets = useMemo(
    () => prefixOffsets(rows.length, (i) => heights.get(rows[i].key) ?? estimate(rows[i])),
    // `measured` is the signal that `heights` (a mutable cache) changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, heights, estimate, measured],
  );
  const total = offsets[rows.length] ?? 0;

  const latest = useRef<{ offsets: Float64Array; range: RowRange | null; rows: readonly R[]; onPinnedChange?: (pinned: boolean) => void; onGrowWhileUnpinned?: () => void; onNearTop?: () => void }>({ offsets, range: null, rows, onPinnedChange, onGrowWhileUnpinned });
  // Rows put in front of the ones on screen (older messages loaded): what the reader is looking at moves down by their
  // height, so the view moves with it, in this same commit.
  const pushedDown = useRef<{ by: number; anchor: string } | null>(null);
  const before = latest.current;
  if (before.rows !== rows && !pinned.current && before.rows.length && rows[0]?.key !== before.rows[0].key) {
    const places = new Map(rows.map((r, i) => [r.key, i]));
    let at = 0;
    while (at < before.rows.length - 1 && before.offsets[at + 1] <= view.current.top) at++;
    // The row at the edge may have joined an older group: anchor on the next one that is still there.
    while (at < before.rows.length && !places.has(before.rows[at].key)) at++;
    if (at < before.rows.length) {
      const by = offsets[places.get(before.rows[at].key)!] - before.offsets[at];
      view.current = { ...view.current, top: view.current.top + by };
      pushedDown.current = { by: (pushedDown.current?.by ?? 0) + by, anchor: before.rows[at].key };
    }
  }
  const range = pickRange(offsets, latest.current.range, pinned.current, view.current);
  latest.current = { offsets, range, rows, onPinnedChange, onGrowWhileUnpinned, onNearTop };
  /** A window refresh has been asked for as a transition and not yet committed. */
  const refreshPending = useRef(false);

  /** Read the viewport off the DOM. */
  const syncView = useCallback(() => {
    const sc = scrollRef.current;
    const list = listRef.current;
    if (!sc) return;
    const top = list ? list.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop : 0;
    listTop.current = top;
    view.current = { top: sc.scrollTop - top, height: sc.clientHeight };
  }, []);

  const checkTop = useCallback(() => {
    // Every caller has just run syncView: reading the height again would lay the pane out a second time.
    if (view.current.height > 0 && view.current.top < NEAR_TOP) latest.current.onNearTop?.();
  }, []);

  useLayoutEffect(() => {
    const prepend = pushedDown.current;
    pushedDown.current = null;
    const sc = scrollRef.current;
    const list = listRef.current;
    if (!prepend || !sc || !list || !sc.clientHeight) return;
    // Measure the mounted prefix before paint. Waiting for ResizeObserver would
    // miss rows that end inside the space formerly occupied by the header.
    let by = prepend.by;
    let changed = false;
    let index = range.start;
    for (const el of list.querySelectorAll<HTMLElement>(':scope > [data-vt-key]')) {
      const key = el.dataset.vtKey!;
      if (key === prepend.anchor) break;
      if (rows[index]?.key !== key) break;
      const height = el.getBoundingClientRect().height;
      const delta = height - (offsets[index + 1] - offsets[index]);
      index++;
      if (!height) continue;
      if (Math.abs(delta) < 0.01) continue;
      heights.set(key, height);
      by += delta;
      changed = true;
    }
    if (changed) setMeasured((m) => m + 1);
    // The line above the rows may have gone or changed with them.
    const top = list.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    sc.scrollTop += by + top - listTop.current;
    syncView();
    lastTop.current = savedTop.current = sc.scrollTop;
  });

  const setPinned = useCallback((next: boolean) => {
    if (pinned.current === next) return;
    pinned.current = next;
    latest.current.onPinnedChange?.(next);
  }, []);

  /**
   * Re-render if the rendered rows no longer suit the viewport. From a size
   * change (`sync`) it lands before paint. From a scroll it is a transition,
   * unless the viewport has left the rendered rows altogether (a jump, a
   * scrollbar drag), where waiting would show blank space.
   */
  const refreshWindow = useCallback((sync: boolean) => {
    const { offsets: o, range: r } = latest.current;
    if (r && sameRange(pickRange(o, r, pinned.current, view.current), r)) return;
    const { top, height } = view.current;
    if (sync || !r || !overlaps(o, r, top, top + height)) {
      flushSync(() => setWindowTick((t) => t + 1));
      return;
    }
    // One at a time: the render reads the viewport when it runs, and asking
    // again on every scroll frame would restart it before it could commit.
    if (refreshPending.current) return;
    refreshPending.current = true;
    startTransition(() => setWindowTick((t) => t + 1));
  }, []);

  // After each commit: the reader may have scrolled on while a transition
  // rendered, so check the window again against where the viewport is now.
  useLayoutEffect(() => {
    if (!refreshPending.current) return;
    refreshPending.current = false;
    refreshWindow(false);
  });

  const stickToBottom = () => {
    const sc = scrollRef.current;
    if (!sc) return;
    sc.scrollTop = sc.scrollHeight;
    lastTop.current = sc.scrollTop;
  };

  /** What the shared ResizeObserver does with a batch of size changes. */
  const onResize = (entries: ResizeObserverEntry[]) => {
    const sc = scrollRef.current;
    if (!sc) return;
    if (sc.clientHeight === 0) {
      hidden.current = true;
      return;
    }
    if (hidden.current) {
      // Shown again: display:none dropped the scroll offset.
      hidden.current = false;
      sc.scrollTop = pinned.current ? sc.scrollHeight : savedTop.current;
    }
    const scTop = sc.getBoundingClientRect().top;
    const changes: Array<{ top: number; bottom: number; delta: number }> = [];
    let grew = false;
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      if (el === sc) continue;
      if (el === contentRef.current) {
        const h = entry.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height;
        grew = h > contentHeight.current + 0.5;
        contentHeight.current = h;
        continue;
      }
      const key = el.dataset.vtKey;
      if (!key) continue;
      const h = entry.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height;
      const { rows: rs } = latest.current;
      const old = heights.get(key) ?? (() => {
        const row = rs.find((r) => r.key === key);
        return row ? estimate(row) : h;
      })();
      if (Math.abs(h - old) < 0.5) continue;
      heights.set(key, h);
      const rect = el.getBoundingClientRect();
      changes.push({ top: rect.top - scTop, bottom: rect.bottom - scTop, delta: h - old });
    }

    if (pinned.current) {
      stickToBottom();
    } else if (changes.length) {
      // Where each changed row ended before this layout, top to bottom.
      changes.sort((a, b) => a.top - b.top);
      let cumulative = 0;
      const before = changes.map((c) => {
        cumulative += c.delta;
        return { oldBottom: c.bottom - cumulative, delta: c.delta };
      });
      const shift = shiftAbove(before, 0);
      if (shift) {
        sc.scrollTop += shift;
        lastTop.current = sc.scrollTop;
      }
    }
    // Growth with no row changing size is the live turn (or a new row).
    if (grew && !pinned.current && changes.length === 0) latest.current.onGrowWhileUnpinned?.();

    savedTop.current = sc.scrollTop;
    syncView();
    if (changes.length) flushSync(() => setMeasured((m) => m + 1));
    else refreshWindow(true);
    checkTop();
  };
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  // One observer for the scroller, the column and every rendered row. Rows
  // register as they mount (before this effect runs on the first commit), so
  // the observer picks up whatever is already there when it is created.
  const observer = useRef<ResizeObserver | null>(null);
  const rowEls = useRef(new Set<HTMLElement>());
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => onResizeRef.current(entries));
    observer.current = ro;
    if (scrollRef.current) ro.observe(scrollRef.current);
    if (contentRef.current) ro.observe(contentRef.current);
    for (const el of rowEls.current) ro.observe(el);
    return () => {
      ro.disconnect();
      observer.current = null;
    };
  }, []);

  // First paint lands on the newest messages. Set in the frame's own
  // animation-frame step rather than here: moving the scroll position needs a
  // layout, and forcing one now would lay the pane out twice before it paints.
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      if (pinned.current) stickToBottom();
      syncView();
      checkTop();
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  const onScroll = () => {
    const sc = scrollRef.current;
    if (!sc || sc.clientHeight === 0) return;
    // Only the reader scrolling up lets go of the bottom. Content growing or
    // being re-measured above (an estimate corrected) also puts the bottom
    // further away, but that is not a reason to stop following it.
    const up = sc.scrollTop < lastTop.current - 1;
    lastTop.current = sc.scrollTop;
    if (pinned.current && !up) {
      if (!isPinned(sc.scrollHeight, sc.scrollTop, sc.clientHeight)) stickToBottom();
    } else {
      setPinned(isPinned(sc.scrollHeight, sc.scrollTop, sc.clientHeight));
    }
    savedTop.current = sc.scrollTop;
    syncView();
    refreshWindow(true);
    checkTop();
  };

  useImperativeHandle(ref, () => ({
    scrollToBottom(behavior: ScrollBehavior = 'auto') {
      const sc = scrollRef.current;
      if (!sc) return;
      setPinned(true);
      sc.scrollTo({ top: sc.scrollHeight, behavior });
    },
    scrollToKey(key: string, behavior: ScrollBehavior = 'auto') {
      const sc = scrollRef.current;
      const list = listRef.current;
      const { rows: rs, offsets: o } = latest.current;
      const i = rs.findIndex((r) => r.key === key);
      if (!sc || !list || i < 0) return;
      setPinned(false);
      const listTop = list.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
      sc.scrollTo({ top: listTop + o[i], behavior });
    },
    scrollByPx(delta: number) {
      const sc = scrollRef.current;
      if (!sc || !delta) return;
      // Unpinned first, or the next size change snaps the view back down.
      setPinned(sc.scrollHeight - (sc.scrollTop + delta) - sc.clientHeight < 1);
      sc.scrollTop += delta;
      lastTop.current = sc.scrollTop;
    },
  }), [setPinned]);

  const observe = useCallback((el: HTMLElement) => {
    rowEls.current.add(el);
    observer.current?.observe(el);
    return () => {
      rowEls.current.delete(el);
      observer.current?.unobserve(el);
    };
  }, []);

  useSwipeToRevealTimes(scrollRef);

  const visible = rows.slice(range.start, range.end);
  const tailGap = rows[rows.length - 1]?.gapAfter;
  return (
    <div
      ref={scrollRef}
      data-transcript-scroll
      onScroll={onScroll}
      className="mr-1 w-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-8 py-5"
      style={{ overflowAnchor: 'none' }}
    >
      <div ref={contentRef} className={className} data-vt-shift>
        {header}
        {rows.length > 0 && (
          <RowMemoryContext.Provider value={memory}>
            <div
              ref={listRef}
              className="vt-list"
              style={{
                paddingTop: offsets[range.start],
                paddingBottom: Math.max(0, total - offsets[range.end]),
                // The column's own gap applies after the list; only a smaller one needs saying.
                ...(tailGap != null && tailGap !== ROW_GAP ? { marginBottom: tailGap } : {}),
              }}
            >
              {visible.map((row, k) => (
                <Row
                  key={row.key}
                  row={row}
                  renderRow={renderRow}
                  last={range.start + k === rows.length - 1}
                  stamp={stampOf?.(row)}
                  observe={observe}
                  onReviewVisible={row.key === reviewRowKey ? onReviewRowVisible : undefined}
                />
              ))}
            </div>
          </RowMemoryContext.Provider>
        )}
        {footer}
      </div>
    </div>
  );
}

interface RowProps<R extends VirtualRow> {
  row: R;
  renderRow: (row: R) => React.ReactNode;
  last: boolean;
  stamp?: string;
  observe: (el: HTMLElement) => () => void;
  onReviewVisible?: () => void;
}

function RowImpl<R extends VirtualRow>({ row, renderRow, last, stamp, observe, onReviewVisible }: RowProps<R>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (ref.current ? observe(ref.current) : undefined), [observe]);
  useEffect(() => {
    // Watch the reply bubble itself, not the trailing gap or PR/source cards.
    const bubble = ref.current?.firstElementChild;
    if (bubble && onReviewVisible) return observeReviewReply(bubble, onReviewVisible);
  }, [row, onReviewVisible]);
  return (
    <div ref={ref} data-vt-key={row.key} data-vt-stamp={stamp || undefined} className="vt-row space-y-5" style={last ? undefined : { paddingBottom: row.gapAfter ?? ROW_GAP }}>
      <RowKeyContext.Provider value={row.key}>{renderRow(row)}</RowKeyContext.Provider>
    </div>
  );
}

const Row = memo(RowImpl) as typeof RowImpl;

export const VirtualTranscript = memo(VirtualTranscriptImpl) as typeof VirtualTranscriptImpl;
