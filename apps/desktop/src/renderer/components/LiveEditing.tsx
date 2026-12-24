import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { LiveCursor, LivePeer } from '../liveShare.js';
import type { LiveChange, LiveFile, LiveFileOptions } from '../liveFile.js';
import { shareRecord } from '../shareService.js';
import { useStore } from '../store.js';
import { tx, msg } from '../texts.js';

/** A share this pane may join live (#2751): `own` for a file this computer shared, otherwise a copy of someone else's. */
export interface LiveTarget { id: string; key: string; own: boolean; writes: boolean }

/** Tries again this long after losing the room for want of a connection. */
const AGAIN_MS = 60_000;

/**
 * The pane's live room, or null: editing together is off for this file, or it isn't shared. Loads
 * nothing of it until a shared text file is open.
 */
export function useLiveFile({ path, ready, target, shown, onText }: {
  path: string;
  /** The file has loaded as text this pane can show whole. */
  ready: boolean;
  target: LiveTarget | null;
  shown: () => string;
  onText: (text: string) => void;
}): LiveFile | null {
  const [live, setLive] = useState<LiveFile | null>(null);
  const [turn, again] = useReducer((n: number) => n + 1, 0);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const calls = useRef({ shown, onText });
  calls.current = { shown, onText };
  const pushToast = useStore((s) => s.pushToast);
  // A file shared while it is open is found the next time it opens.
  const mine = useMemo(() => (ready ? ownTarget(path) : null), [ready, path]);
  const share = target ?? mine;
  const { id, key, own, writes } = share ?? {};
  useEffect(() => {
    if (!ready || !id || !key) return;
    let stopped = false;
    let file: LiveFile | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const on = (change: LiveChange) => {
      if (stopped) return;
      if (change === 'text') { if (file) calls.current.onText(file.text); }
      else if (change === 'people') tick();
      else if (change === 'conflict') pushToast('info', 'A version saved elsewhere changed the same lines. This text was kept, and the other version is kept in Nekko Cloud for 30 days.');
      else { file = null; setLive(null); if (change === 'lost') timer = setTimeout(again, AGAIN_MS); }
    };
    void (async () => {
      const { LiveFile: Live, canGoLive, copyStore, ownStore } = await import('../liveFile.js');
      if (stopped || !canGoLive(path)) return;
      const o: LiveFileOptions = { id, key, writes: !!writes, store: (own ? ownStore : copyStore)(path, { id, key }), shown: () => calls.current.shown(), on };
      file = await Live.open(o, () => stopped);
      if (stopped) { void file?.close(); return; }
      if (file) setLive(file);
    })().catch(() => { /* a file that can't go live stays an ordinary file */ });
    const online = () => file?.retry();
    window.addEventListener('online', online);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', online);
      setLive(null);
      void file?.close();
    };
  }, [path, ready, id, key, own, writes, turn, pushToast]);
  return live;
}
const ownTarget = (path: string): LiveTarget | null => {
  const rec = shareRecord(path);
  return rec ? { id: rec.id, key: rec.key, own: true, writes: true } : null;
};

const COLOURS = ['var(--cat-file)', 'var(--cat-guideline)', 'var(--cat-connector)', 'var(--cat-memory)', 'var(--cat-index)', 'var(--cat-skill)'];
/** One colour per person, the same on every screen in the room. */
const colourOf = (people: string[], person: string) => COLOURS[Math.max(0, people.indexOf(person)) % COLOURS.length];
const initials = (name: string) => name.split(/[@.\s]+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]).join('').toUpperCase();

/** Who else is here, and whether changes are going out. */
export function LivePeople({ live }: { live: LiveFile }) {
  const seen = new Set<string>();
  const others = live.peers.filter((p: LivePeer) => !seen.has(p.person) && !!seen.add(p.person));
  const label = others.map((p) => p.role === 'editor' ? tx('{name} can edit', { name: p.name }) : tx('{name} is viewing', { name: p.name })).join(', ');
  const [state, title, tone] = live.status === 'live' ? [msg('Live'), msg('Everyone here sees changes as they are typed'), 'text-ink-faint']
    : live.status === 'waiting' ? [msg('Live'), msg('Changes show here once someone who can edit opens the file'), 'text-ink-faint']
      : live.status === 'offline' ? [msg('Reconnecting'), msg('Your changes are kept here and go out when the connection is back'), 'text-warning-text']
        : [msg('Connecting'), msg('Joining the others in this file'), 'text-ink-faint'];
  return (
    <span className="flex shrink-0 items-center gap-2" data-live={live.status}>
      <span className={`flex items-center gap-1.5 whitespace-nowrap text-2xs ${tone}`} role="status" title={tx(title)}>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: state === 'Live' ? 'var(--success)' : 'currentColor' }} aria-hidden="true" />
        {tx(state)}
      </span>
      {others.length > 0 && (
        <span role="img" aria-label={tx('Here now: {people}', { people: label })} title={label} className="flex -space-x-1" data-live-people>
          {others.slice(0, 4).map((p) => (
            <span key={p.person} className="grid size-6 place-items-center rounded-full text-2xs font-semibold text-ink" style={{ background: `color-mix(in oklab, ${colourOf(live.people, p.person)} 26%, var(--paper))`, boxShadow: `inset 0 0 0 1.5px ${colourOf(live.people, p.person)}` }}>
              {initials(p.name)}
            </span>
          ))}
          {others.length > 4 && <span className="self-center pl-2 text-2xs text-ink-soft">+{others.length - 4}</span>}
        </span>
      )}
    </span>
  );
}

/** A selection over this many lines is drawn up to here: more is off the screen anyway. */
const MAX_LINES = 300;

/** Where a place in the text is, by line and by column. */
export function placeOf(text: string, at: number): { line: number; start: number } {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  let line = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < start; i = text.indexOf('\n', i + 1)) line++;
  return { line, start };
}

/**
 * Everyone else's carets and selections, over the editor's text. Each line's text before a mark is laid out
 * unseen in the editor's own font, so tabs, wide characters and emoji put the mark where the letter is.
 */
export function LiveCarets({ live, text, lineHeight, layer, offset, style }: {
  live: LiveFile;
  text: string;
  lineHeight: number;
  layer: React.Ref<HTMLDivElement>;
  /** How far the editor is scrolled, as a transform. */
  offset: string;
  style: React.CSSProperties;
}) {
  return (
    <div aria-hidden="true" className="live-carets pointer-events-none absolute inset-0 overflow-hidden px-3 pt-3 font-mono" style={style} data-live-carets>
      <div ref={layer} className="relative" style={{ transform: offset }}>
        {live.cursors.map((c) => <Caret key={c.peer.id} cursor={c} text={text} lineHeight={lineHeight} colour={colourOf(live.people, c.peer.person)} />)}
      </div>
    </div>
  );
}

function Caret({ cursor, text, lineHeight, colour }: { cursor: LiveCursor; text: string; lineHeight: number; colour: string }) {
  const head = Math.min(cursor.head, text.length), anchor = Math.min(cursor.anchor, text.length);
  const [from, to] = [Math.min(head, anchor), Math.max(head, anchor)];
  const at = placeOf(text, head);
  const marks: Array<{ line: number; before: string; words: string }> = [];
  if (to > from) {
    const first = placeOf(text, from);
    for (let { line, start } = first; start <= to && marks.length < MAX_LINES; line++) {
      const end = text.indexOf('\n', start) === -1 ? text.length : text.indexOf('\n', start);
      const begin = Math.max(start, from);
      // A selected line break shows as a sliver, as the editor's own does.
      marks.push({ line, before: text.slice(start, begin), words: text.slice(begin, Math.min(end, to)) + (to > end ? ' ' : '') });
      if (end >= text.length) break;
      start = end + 1;
    }
  }
  return (
    <>
      {marks.map((m) => (
        <div key={m.line} className="absolute left-0 whitespace-pre" style={{ top: m.line * lineHeight, height: lineHeight }}>
          <span className="invisible">{m.before}</span>
          <span className="text-transparent" style={{ background: `color-mix(in oklab, ${colour} 26%, transparent)` }}>{m.words}</span>
        </div>
      ))}
      <div className="absolute left-0 whitespace-pre" style={{ top: at.line * lineHeight, height: lineHeight }} data-live-caret={cursor.peer.name}>
        <span className="invisible">{text.slice(at.start, head)}</span>
        <span className="relative inline-block w-0 align-top" style={{ height: lineHeight }}>
          <span className="absolute -left-px top-0 h-full w-0.5 rounded-full" style={{ background: colour }} />
          {/* The name shows while they move, then leaves the caret alone. */}
          <span key={cursor.at} className="live-name absolute left-0 z-10 rounded-sm px-1.5 font-sans text-2xs font-medium text-ink" style={{ ...(at.line ? { bottom: '100%' } : { top: '100%' }), background: `color-mix(in oklab, ${colour} 30%, var(--paper))` }}>{cursor.peer.name}</span>
        </span>
      </div>
    </>
  );
}
