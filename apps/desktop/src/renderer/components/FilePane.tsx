import { isAttachedFile } from '../sessionCache.js';
import { remoteRef } from '../remoteArtifact.js';
import { RemoteOutput } from './RemoteOutput.js';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { LineComment, PreviewTextEdit } from '@nekko-agent/shared';
import { applyTextEdit } from './htmlTextEdit.js';
import { Markdown } from './Markdown.js';
import { LocalVideo } from './VideoCard.js';
import { LOCAL_VIDEO_EXT } from '../videoFile.js';
import { ArtifactPreview, MermaidDiagram } from './ArtifactPreview.js';
import { FileTypeIcon } from '../fileIcons.js';
import { ExternalIcon, CloseIcon, UndoIcon, RedoIcon, CopyIcon, PasteIcon, CheckIcon } from '../icons.js';
import { useStore } from '../store.js';
import { MiddleTruncate } from './primitives/MiddleTruncate.js';
import type { HLJSApi } from 'highlight.js';
import { detectLanguage, HIGHLIGHT_MAX_CHARS, highlightHtml, languageName, loadHighlighter } from '../codeHighlight.js';
import { SlideToggle } from './library/SlideToggle.js';
import { fileListed, locateFile } from '../locateFile.js';
import { LinesSkeleton } from './Skeleton.js';
import { ShareViewers } from './ShareViewers.js';
import { LiveCarets, LivePeople, useLiveFile, type LiveTarget } from './LiveEditing.js';
import { CopyLinkButton, DownloadButton, useArtifactMenu } from './ArtifactLinkMenu.js';
import { onShareArrival, refreshSharesSoon } from '../shareService.js';
import { followEdit, mergeText } from '../textMerge.js';
import { pdfBlob } from './downloadTextFile.js';
import { tx, useTexts, msg } from '../texts.js';

/** Fixed editor line height (px) so the comment gutter aligns row-for-row. */
const LINE_H = 20;
/** Idle gap after the last keystroke before an auto-save fires. */
const AUTOSAVE_DELAY = 900;
/** Edits closer together than this fold into one undo step. */
const COALESCE_MS = 600;
/** Cap on the undo history, so a long editing session can't grow unbounded. */
const HISTORY_LIMIT = 200;
const AUTOSAVE_KEY = 'nekko.editor.autoSave';
const MD_WIDTH_KEY = 'nekko.md.width';
const MD_AUTO_LOAD_IMAGES_KEY = 'nekko.md.autoLoadImages';
const mdImagePrefs = new EventTarget();

function readMdAutoLoadImages(): boolean {
  return window.localStorage.getItem(MD_AUTO_LOAD_IMAGES_KEY) !== 'off';
}

function subscribeMdAutoLoadImages(notify: () => void): () => void {
  mdImagePrefs.addEventListener('change', notify);
  window.addEventListener('storage', notify);
  return () => {
    mdImagePrefs.removeEventListener('change', notify);
    window.removeEventListener('storage', notify);
  };
}

function toggleMdAutoLoadImages() {
  window.localStorage.setItem(MD_AUTO_LOAD_IMAGES_KEY, readMdAutoLoadImages() ? 'off' : 'on');
  mdImagePrefs.dispatchEvent(new Event('change'));
}

/** Width of the Markdown reading column. Narrow preserves the original column; Wide is the default. */
type MdWidth = 'narrow' | 'wide' | 'full';

const MD_WIDTH_OPTIONS: ReadonlyArray<{ id: MdWidth; label: string }> = [
  { id: 'narrow', label: msg('Narrow') },
  { id: 'wide', label: msg('Wide') },
  { id: 'full', label: msg('Full') },
];

const MD_WIDTH_CLASS: Record<MdWidth, string> = {
  narrow: 'mx-auto max-w-3xl px-6 py-5',
  wide: 'mx-auto max-w-5xl px-6 py-5',
  full: 'w-full px-6 py-5',
};

function readMdWidthPref(): MdWidth {
  if (typeof window === 'undefined') return 'wide';
  const v = window.localStorage.getItem(MD_WIDTH_KEY);
  if (v === 'narrow' || v === 'wide' || v === 'full') return v;
  return 'wide';
}

/** The last save, and what triggered it, for the toolbar's status. */
export interface SaveNote {
  at: number;
  kind: 'auto' | 'manual' | 'clean';
}

/** A point in the edit history: the text plus where the caret was. */
interface Snapshot {
  content: string;
  start: number;
  end: number;
}

/** Format a line comment into a block the agent reads as a user turn. */
function commentBlock(name: string, line: number, lineText: string, comment: string): string {
  const code = lineText.trim() ? `\n\n\`\`\`\n${lineText}\n\`\`\`` : '';
  return `Re \`${name}:${line}\`, ${comment}${code}`;
}

/** The folder a file lives in, so its relative links and images can be opened. */
function dirName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  parts.pop();
  return parts.join(path.includes('\\') ? '\\' : '/');
}

function readAutoSavePref(): boolean {
  if (typeof window === 'undefined') return true;
  return window.localStorage.getItem(AUTOSAVE_KEY) !== 'off';
}

/**
 * Built-in file viewer/editor. Markdown renders as a real document (with a
 * Source/Preview toggle); other text files open in a lightweight mono editor
 * with auto-save, undo/redo, and clipboard actions. A gutter "+" lets you drop
 * an inline comment on any line that the agent picks up, Add to prompt (queue
 * it) or Run now (send it). Deliberately not a full IDE, just enough to read,
 * tweak, and steer changes without leaving Nekko Agent.
 */
function PdfPreview({ data, name }: { data: string; name: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(pdfBlob(data));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [data]);
  return url ? <iframe title={name} className="block h-full w-full" src={url} /> : null;
}

export function FilePane(props: React.ComponentProps<typeof LocalFilePane>) {
  useTexts();
  const remote = remoteRef(props.path);
  const shared = useStore(s => s.sharedCopies?.some(copy => copy.path.toLowerCase() === props.path.toLowerCase()));
  return remote ? <RemoteOutput key={props.path} {...remote} /> : <LocalFilePane {...props} external={props.external || shared} />;
}

/** Where a pane's saves go instead of the file (#4678): `leaving` is the last one, as the pane closes. */
export type SaveTo = (text: string, kind: 'auto' | 'manual' | 'leaving') => Promise<void>;

function LocalFilePane({ path, readOnly = false, onMoved, framed = false, saveTo, live, external, staticNote }: {
  external?: boolean;
  staticNote?: string;
  path: string;
  /** The share this file is a copy of, to edit or watch it together with others (#2751). */
  live?: LiveTarget;
  /** A file someone shared with you is saved through its share, not written in place. */
  saveTo?: SaveTo;
  /** The view around the pane already gives the file's Open file, Share and link (Library), so the pane leaves them out. */
  framed?: boolean;
  /** Show the file without any way to change it (Library's designs, which change by a new version instead). */
  readOnly?: boolean;
  /** The file was found somewhere else (its worktree was removed, or a link guessed the wrong folder): point the window there. */
  onMoved?: (to: string) => void;
}) {
  // A file that can't be read is looked for (#3210, #4465): the main checkout of a removed worktree, a designs
  // folder nearby, the repo's other worktrees, then git (a read-only copy in the app's cache). Only after a
  // failed read, so opening a file costs nothing extra.
  const [where, setWhere] = useState<{ asked: string; path: string; missing: boolean; from?: string | null; readOnly?: boolean; checked?: string }>({ asked: path, path, missing: false });
  const moved = useRef(onMoved);
  moved.current = onMoved;
  const current = where.asked === path ? where : { asked: path, path, missing: false };
  useEffect(() => { setWhere({ asked: path, path, missing: false }); }, [path]);
  const unreadable = useCallback((tried: string) => {
    const listDir = typeof window !== 'undefined' ? window.nekko?.listDir : undefined;
    if (!listDir) return;
    void (async () => {
      const ls = (p: string) => listDir(p);
      // Still listed: it is there but unreadable (too big, locked), so the pane's own empty state stands.
      if ((await fileListed(tried, ls)) !== false) return;
      const out = await locateFile(tried, ls, window.nekko?.locateInRepo);
      setWhere((w) => {
        if (w.path !== tried) return w;
        if (!out.found) return { ...w, missing: true, checked: out.notFound.checked };
        // A copy from another worktree or from git opens in place, with its "from" line: the window is not repointed.
        return { ...w, path: out.found.path, from: out.found.from, readOnly: out.found.readOnly };
      });
      if (out.found && out.found.source === 'listing') moved.current?.(out.found.path);
    })();
  }, []);
  if (current.missing) return <MissingFile path={current.path} checked={current.checked} />;
  // File panes are independent host documents, not owned by the globally focused chat.
  return <HostFilePane key={current.path} path={current.path} external={external || isAttachedFile(path)} staticNote={staticNote} readOnly={readOnly || !!current.readOnly} from={current.from ?? null} onUnreadable={unreadable} framed={framed} saveTo={saveTo} live={live} />;
}

/** A file that is gone and could not be found anywhere: said plainly, with what was checked, never shown as an empty file. */
function MissingFile({ path, checked }: { path: string; checked?: string }) {
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  const pushToast = useStore((s) => s.pushToast);
  const copy = () => { void navigator.clipboard?.writeText(path).then(() => pushToast('success', tx('Path copied.'))).catch(() => {}); };
  return (
    <div className="flex h-full flex-col items-center justify-center gap-(--q-tight) p-(--q-pad) text-center" role="status" data-file-missing>
      <FileTypeIcon name={name} size={20} />
      <p className="mt-(--q-inline) text-sm font-medium text-ink">{tx("{name} isn't here anymore", { name })}</p>
      <p className="max-w-md text-xs text-ink-faint" data-file-checked>{checked ?? tx('Checked this folder and the designs folders nearby.')}</p>
      <MiddleTruncate className="max-w-md font-mono text-xs text-ink-faint" text={path} />
      <button type="button" className="chip chip-action" onClick={copy} data-file-copy-path>{tx('Copy path')}</button>
    </div>
  );
}

function HostFilePane({ path, readOnly, from = null, onUnreadable, framed = false, saveTo, live: target, external, staticNote }: { path: string; external?: boolean; staticNote?: string; live?: LiveTarget; readOnly: boolean; from?: string | null; onUnreadable?: (path: string) => void; framed?: boolean; saveTo?: SaveTo }) {
  const saver = useRef(saveTo);
  saver.current = saveTo;
  const isMd = /\.(md|markdown)$/i.test(path);
  const isHtml = /\.(html?|svg)$/i.test(path);
  const isMermaid = /\.(mmd|mermaid)$/i.test(path);
  const canPreview = isMd || isHtml || isMermaid;
  const [image, setImage] = useState('');
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  const dir = useMemo(() => dirName(path), [path]);
  const sendToChat = useStore((s) => s.sendToChat);
  const pushToast = useStore((s) => s.pushToast);

  const [content, setContent] = useState('');
  const [loaded, setLoaded] = useState(false);
  const isPdf = /\.pdf$/i.test(path);
  const [pdf, setPdf] = useState('');
  const [binary, setBinary] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState<false | 'auto' | 'manual'>(false);
  const [saved, setSaved] = useState<SaveNote | null>(null);
  const [hljs, setHljs] = useState<HLJSApi | null>(null);
  const [language, setLanguage] = useState<string | null>(null);
  const [autoSave, setAutoSave] = useState(readAutoSavePref);
  const [mdWidth, setMdWidth] = useState<MdWidth>(readMdWidthPref);
  const mdAutoLoadImages = useSyncExternalStore(subscribeMdAutoLoadImages, readMdAutoLoadImages, () => true);
  const [preview, setPreview] = useState(canPreview); // markdown defaults to rendered
  // The width slider's words are made again when the language changes.
  const narrowWord = tx('Narrow');
  const widthOptions = useMemo(() => MD_WIDTH_OPTIONS.map((o) => ({ ...o, label: tx(o.label) })), [narrowWord]);
  const [comments, setComments] = useState<LineComment[]>([]);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const paintRef = useRef<HTMLElement>(null);
  const caretsRef = useRef<HTMLDivElement>(null);

  // Edit history. Kept here rather than leaning on the browser's own undo stack:
  // a controlled textarea loses native undo the moment anything sets its value
  // programmatically (a save-reload, an undo, a paste action).
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);
  const lastPushAt = useRef(0);
  const [historyDepth, setHistoryDepth] = useState({ undo: 0, redo: 0 });
  // Mirrors for the unmount flush: the effect that saves on teardown must see
  // the final text, not the text from the render that registered it.
  const latest = useRef({ content: '', dirty: false, truncated: false });
  latest.current = { content, dirty, truncated };

  useEffect(() => {
    let live = true;
    setLoaded(false);
    setImage('');
    setPdf('');
    setPreview(canPreview);
    setActiveLine(null);
    undoStack.current = [];
    redoStack.current = [];
    setHistoryDepth({ undo: 0, redo: 0 });
    setSaved(null);
    setLanguage(null);
    window.nekko.readFile(path).then((f) => {
      if (!live) return;
      // The engine answers a missing file with empty content, not an error (#3212): an empty read is
      // checked too, and the wrapper only acts when the folder doesn't list the file.
      if (!f.content && !f.binary && !f.imageDataUrl) onUnreadable?.(path);
      setContent(f.content);
      setImage(f.imageDataUrl ?? '');
      setPdf(f.pdfBase64 ?? '');
      setBinary(isPdf || f.binary);
      setTruncated(f.truncated);
      setDirty(false);
      setLoaded(true);
    }).catch(() => { if (live) { setLoaded(true); setBinary(isPdf); onUnreadable?.(path); } });
    window.nekko.listComments(path).then((c) => { if (live) setComments(c); }).catch(() => {});
    return () => { live = false; };
  }, [path]);

  useEffect(() => {
    let live = true;
    loadHighlighter().then((h) => { if (live) setHljs(h); }).catch(() => {});
    return () => { live = false; };
  }, []);

  // Detected once per opened file: typing shouldn't flip the language mid-edit.
  useEffect(() => {
    if (!hljs || !loaded || binary) return;
    setLanguage(detectLanguage(hljs, path, latest.current.content));
  }, [hljs, loaded, binary, path]);

  const highlighted = useMemo(
    () => (hljs && language && content.length <= HIGHLIGHT_MAX_CHARS ? highlightHtml(hljs, content, language) : null),
    [hljs, language, content],
  );

  const lines = useMemo(() => content.split('\n'), [content]);
  const byLine = useMemo(() => {
    const m = new Map<number, LineComment[]>();
    for (const c of comments) m.set(c.line, [...(m.get(c.line) ?? []), c]);
    return m;
  }, [comments]);

  const write = useCallback(async (text: string, kind: 'auto' | 'manual') => {
    setSaving(kind);
    try {
      if (room.current) await room.current.save();
      else if (saver.current) await saver.current(text, kind);
      else {
        await window.nekko.writeFile(path, text);
        // Auto-save writes at every pause in typing; a shared copy waits for a longer one.
        refreshSharesSoon(kind === 'auto' ? 10_000 : undefined);
      }
      // Typing during the write keeps the file dirty for the next save.
      if (latest.current.content === text) setDirty(false);
      setSaved({ at: Date.now(), kind });
    } catch {
      pushToast('error', tx("Couldn't save {name}.", { name }));
    } finally {
      setSaving(false);
    }
  }, [path, name, pushToast]);

  const save = useCallback((kind: 'auto' | 'manual' = 'manual') => {
    const { content: text, dirty: isDirty, truncated: isTruncated } = latest.current;
    if (isTruncated) return;
    if (room.current) { if (kind === 'manual') void write(text, kind); return; }
    // A save shortcut on a clean file still answers, so the keypress never feels ignored.
    if (!isDirty) { if (kind === 'manual') setSaved({ at: Date.now(), kind: 'clean' }); return; }
    void write(text, kind);
  }, [write]);

  // Auto-save: one debounced write per idle pause, so edits survive a tab switch
  // or a crash without a Ctrl+S habit. Off is remembered across files.
  useEffect(() => {
    if (!autoSave || !dirty || truncated || !loaded) return;
    const t = setTimeout(() => save('auto'), AUTOSAVE_DELAY);
    return () => clearTimeout(t);
  }, [autoSave, dirty, truncated, loaded, content, save]);

  // Flush on the way out: the workbench unmounts a pane when you switch tabs,
  // and quitting takes the window with it.
  useEffect(() => {
    const flush = () => {
      const { dirty: isDirty, truncated: isTruncated, content: text } = latest.current;
      if (!readAutoSavePref() || !isDirty || isTruncated) return;
      if (saver.current) void saver.current(text, 'leaving').catch(() => {});
      else void window.nekko.writeFile(path, text).then(() => refreshSharesSoon()).catch(() => {});
    };
    window.addEventListener('beforeunload', flush);
    return () => { window.removeEventListener('beforeunload', flush); flush(); };
  }, [path]);

  // Editing together (#2751): the room holds the text, and writes the file and the stored version itself.
  const composing = useRef(false);
  /** Puts the room's text in the box, the caret staying with its words. */
  const show = useCallback((next: string, inEffect = false) => {
    const was = latest.current.content;
    // An input method is mid-word: changing the box now would break it. compositionend catches up.
    if (next === was || composing.current) return;
    const el = taRef.current;
    if (el) caret.current = { start: followEdit(was, next, el.selectionStart), end: followEdit(was, next, el.selectionEnd) };
    latest.current = { ...latest.current, content: next, dirty: false };
    const put = () => { setContent(next); setDirty(false); };
    // Now, not on React's next turn, so the next key lands in the text it was typed into.
    if (inEffect) put(); else flushSync(put);
  }, []);
  // A rendered view starts over with each change, a running page most of all, so it gets others' words in steps.
  const paced = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pace = !canPreview || !preview ? 0 : isMd ? 250 : 600;
  const live = useLiveFile({
    path, ready: loaded && !binary && !truncated && !image && (!!target || !readOnly), target: target ?? null,
    shown: () => latest.current.content,
    onText: (text) => {
      clearTimeout(paced.current);
      if (pace) paced.current = setTimeout(() => show(text), pace); else show(text);
    },
  });
  const room = useRef(live);
  room.current = live;
  useEffect(() => () => clearTimeout(paced.current), []);
  // The room may have joined with words the pane has not shown yet, and its own history of edits.
  useEffect(() => {
    if (!live) return;
    live.type(live.joined, latest.current.content);
    show(live.text, true);
    setDirty(false);
    undoStack.current = [];
    redoStack.current = [];
    setHistoryDepth(live.steps);
  }, [live, show]);
  const tellCaret = () => {
    const el = taRef.current;
    if (!el || !room.current || document.activeElement !== el) return;
    const back = el.selectionDirection === 'backward';
    room.current.select(back ? el.selectionEnd : el.selectionStart, back ? el.selectionStart : el.selectionEnd);
  };

  // Someone else's edit of a shared file arrived on disk (#4678): take it in under anything typed since, the caret
  // staying with its text. The undo steps hold whole texts from before it, so they go: undoing would drop their edit.
  const caret = useRef<{ start: number; end: number } | null>(null);
  useEffect(() => onShareArrival((a) => {
    if (room.current || a.path.replace(/\\/g, '/').toLowerCase() !== path.replace(/\\/g, '/').toLowerCase()) return;
    const lf = (s: string) => s.replace(/\r\n/g, '\n');
    const [read, written, typed] = [lf(a.read), lf(a.written), lf(latest.current.content)];
    const next = typed === read ? written : mergeText(read, typed, written).text;
    const el = taRef.current;
    if (el) caret.current = { start: followEdit(typed, next, el.selectionStart), end: followEdit(typed, next, el.selectionEnd) };
    undoStack.current = [];
    redoStack.current = [];
    setHistoryDepth({ undo: 0, redo: 0 });
    latest.current = { ...latest.current, content: next, dirty: next !== written };
    setContent(next);
    setDirty(next !== written);
  }), [path]);
  useLayoutEffect(() => {
    if (caret.current) taRef.current?.setSelectionRange(caret.current.start, caret.current.end);
    caret.current = null;
    tellCaret();
  }, [content]);

  const toggleAutoSave = () => {
    setAutoSave((on) => {
      const next = !on;
      try { window.localStorage.setItem(AUTOSAVE_KEY, next ? 'on' : 'off'); } catch { /* best effort */ }
      if (next) save('auto');
      return next;
    });
  };

  const changeMdWidth = (w: MdWidth) => {
    setMdWidth(w);
    try { window.localStorage.setItem(MD_WIDTH_KEY, w); } catch { /* best effort */ }
  };

  const syncDepth = () =>
    setHistoryDepth({ undo: undoStack.current.length, redo: redoStack.current.length });

  /** Apply an edit, recording the pre-edit state as an undo step. */
  const edit = (next: string, caret?: number) => {
    const el = taRef.current;
    if (live) {
      const now = live.type(content, next);
      setHistoryDepth(live.steps);
      if (composing.current || now === next) { latest.current = { ...latest.current, content: next }; setContent(next); } else show(now);
      if (caret != null) requestAnimationFrame(() => { taRef.current?.focus(); taRef.current?.setSelectionRange(caret, caret); });
      return;
    }
    const now = Date.now();
    const snap: Snapshot = {
      content,
      start: el?.selectionStart ?? content.length,
      end: el?.selectionEnd ?? content.length,
    };
    // Rapid typing folds into one step; a pause (or a discrete action like paste)
    // starts a new one.
    if (now - lastPushAt.current > COALESCE_MS || caret != null || undoStack.current.length === 0) {
      undoStack.current.push(snap);
      if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift();
    }
    lastPushAt.current = caret != null ? 0 : now;
    redoStack.current = [];
    syncDepth();
    setContent(next);
    setDirty(true);
    if (caret != null) {
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (ta) { ta.focus(); ta.setSelectionRange(caret, caret); }
      });
    }
  };

  /** Move one step through the history in either direction. */
  const step = (dir: 'undo' | 'redo') => {
    if (live) {
      // Only what was typed here comes back out, never someone else's words.
      if (dir === 'undo') live.undo(); else live.redo();
      show(live.text);
      setHistoryDepth(live.steps);
      return;
    }
    const from = dir === 'undo' ? undoStack.current : redoStack.current;
    const to = dir === 'undo' ? redoStack.current : undoStack.current;
    const snap = from.pop();
    if (!snap) return;
    const el = taRef.current;
    to.push({ content, start: el?.selectionStart ?? 0, end: el?.selectionEnd ?? 0 });
    lastPushAt.current = 0;
    syncDepth();
    setContent(snap.content);
    setDirty(true);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (ta) { ta.focus(); ta.setSelectionRange(snap.start, snap.end); }
    });
  };

  /** Selected text, or the whole file when nothing is selected. */
  const selection = (): { text: string; start: number; end: number; whole: boolean } => {
    const el = taRef.current;
    const start = el?.selectionStart ?? 0;
    const end = el?.selectionEnd ?? 0;
    if (!el || start === end) return { text: content, start: 0, end: content.length, whole: true };
    return { text: content.slice(start, end), start, end, whole: false };
  };

  const copy = async (cut = false) => {
    const sel = selection();
    try {
      await navigator.clipboard.writeText(sel.text);
    } catch {
      pushToast('error', tx("Couldn't reach the clipboard."));
      return;
    }
    if (cut && !truncated) edit(content.slice(0, sel.start) + content.slice(sel.end), sel.start);
    else pushToast('success', sel.whole ? tx('Whole file copied.') : tx('Selection copied.'));
  };

  const paste = async () => {
    if (truncated) return;
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      pushToast('error', tx("Couldn't read the clipboard."));
      return;
    }
    if (!text) return;
    const el = taRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? content.length;
    edit(content.slice(0, start) + text + content.slice(end), start + text.length);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); step('undo'); return; }
    if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); step('redo'); return; }
    // Tab indents instead of leaving the editor, which is what a code pane owes you.
    if (e.key === 'Tab' && !truncated && !readOnly) {
      e.preventDefault();
      const el = taRef.current;
      if (!el) return;
      const start = el.selectionStart;
      edit(content.slice(0, start) + '  ' + content.slice(el.selectionEnd), start + 2);
    }
  };

  // Ctrl/Cmd+S works wherever focus is in the pane, preview and comment box included.
  const linkMenu = useArtifactMenu(path);
  const onPaneKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      save('manual');
    }
  };

  const onEditorScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    setScrollTop(ta.scrollTop);
    for (const layer of [paintRef.current, caretsRef.current]) if (layer) layer.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
  };

  const reloadComments =() => window.nekko.listComments(path).then(setComments).catch(() => {});

  // Persist a new comment on the active line, then optionally route it to a chat.
  const addComment = async (text: string, action: 'save' | 'prompt' | 'run') => {
    if (activeLine == null || !text.trim()) return;
    const lineText = lines[activeLine - 1] ?? '';
    await window.nekko.addComment(path, activeLine, lineText, text.trim());
    await reloadComments();
    if (action !== 'save') await sendToChat(commentBlock(name, activeLine, lineText, text.trim()), action === 'run');
  };

  const resolveComment = async (id: string) => {
    await window.nekko.resolveComment(path, id);
    reloadComments();
  };

  const showGutter = showsLineNumbers({ loaded, binary, image: !!image, rendered: canPreview && preview });
  const editable = loaded && !binary && !truncated && !readOnly;

  /** A piece of text changed in the running page: made in the source as one undo step, and saved at once. */
  const textEdit = (change: PreviewTextEdit) => {
    if (!editable) return;
    const next = applyTextEdit(latest.current.content, change);
    if (next === null) { pushToast('error', tx('That text could not be found as plain text in the file. Change it in Source.')); return; }
    edit(next);
    latest.current = { ...latest.current, content: next, dirty: true };
    void write(next, 'manual');
  };

  return (
    <div className="flex h-full flex-col overflow-hidden outline-hidden" style={{ background: 'var(--paper)' }} tabIndex={-1} onKeyDown={onPaneKeyDown}>
      {/* A query container: in a narrow window the language and the save time drop out before the file name does. */}
      <div className="@container flex items-center gap-2 border-b border-line px-3 py-1 text-xs" onContextMenu={linkMenu.onContextMenu}>
        <span className="shrink-0"><FileTypeIcon name={name} size={15} /></span>
        <MiddleTruncate text={name} tail={12} className="min-w-12 font-medium" />
        {comments.length > 0 && (
          <span className="chip text-2xs" title={comments.length > 1 ? tx('{n} comments on this file', { n: comments.length }) : tx('1 comment on this file')}>💬 {comments.length}</span>
        )}
        {loaded && !binary && !image && !(canPreview && preview) && (
          <span className="hidden shrink-0 whitespace-nowrap rounded-sm px-1 text-2xs text-ink-faint @[40rem]:inline" style={{ background: 'var(--surface-2)' }} data-language={language ?? 'plaintext'} title={tx('Detected language')}>
            {hljs ? languageName(hljs, language) : tx('Plain text')}
          </span>
        )}
        {live && <LivePeople live={live} />}
        {editable && <SaveState dirty={dirty} saving={saving} saved={saved} autoSave={autoSave} />}
        {from && loaded && (
          <span className="min-w-0 truncate text-2xs text-ink-faint" data-file-from title={path}>{readOnly ? tx('{from} · view only', { from }) : from}</span>
        )}
        {readOnly && loaded && !from && !live && (
          <span className="shrink-0 text-2xs text-ink-faint" data-file-read-only title={tx('Designs are kept as versions: ask an agent for a new version to change one')}>{tx('View only')}</span>
        )}

        <span className={`ml-auto flex items-center gap-1 ${isMd && preview ? 'min-w-0 flex-wrap justify-end' : 'shrink-0'}`}>
          {editable && (
            <>
              {/* Edit actions. The pane has no native menu bar, so undo/redo and
                  the clipboard need somewhere to live besides the shortcuts;
                  a narrow window keeps only the shortcuts. */}
              <span className="hidden items-center gap-1 @[30rem]:flex">
                <IconAction label={tx('Undo (Ctrl+Z)')} disabled={historyDepth.undo === 0} onClick={() => step('undo')}>
                  <UndoIcon className="h-3.5 w-3.5" />
                </IconAction>
                <IconAction label={tx('Redo (Ctrl+Shift+Z)')} disabled={historyDepth.redo === 0} onClick={() => step('redo')}>
                  <RedoIcon className="h-3.5 w-3.5" />
                </IconAction>
                <IconAction label={tx('Copy selection (or the whole file)')} onClick={() => copy()}>
                  <CopyIcon className="h-3.5 w-3.5" />
                </IconAction>
                <IconAction label={tx('Paste at the caret')} onClick={paste}>
                  <PasteIcon className="h-3.5 w-3.5" />
                </IconAction>
                <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
              </span>
              {!live && <button
                className="ctl-toggle text-2xs"
                onClick={toggleAutoSave}
                aria-pressed={autoSave}
                title={autoSave ? tx('Auto-save is on - edits save as you pause') : tx('Auto-save is off - save with Ctrl+S')}
              >
                <span className="ctl-dot" /> {tx('Auto-save')}
              </button>}
            </>
          )}
          {loaded && !truncated && (!binary || pdf) && !framed && (
            <DownloadButton path={path} text={binary ? undefined : content} />
          )}
          {isMd && preview && (
            <button
              type="button"
              className="ctl-toggle shrink-0 whitespace-nowrap text-2xs"
              aria-pressed={mdAutoLoadImages}
              title="Automatically contact the source of remote images in Markdown previews"
              onClick={toggleMdAutoLoadImages}
            >
              <span className="ctl-dot" aria-hidden="true" /> {tx('Auto-load images')}
            </button>
          )}
          {isMd && preview && (
            <SlideToggle
              options={widthOptions}
              value={mdWidth}
              onChange={changeMdWidth}
              label={tx('Markdown column width')}
              className="shrink-0"
            />
          )}
          {canPreview && (
            <button className="chip chip-action text-2xs" onClick={() => setPreview((p) => !p)} title={preview ? tx('Edit source') : tx('Preview artifact')}>
              {preview ? tx('Source') : tx('Preview')}
            </button>
          )}
          {editable && !autoSave && !live && (
            <button className="btn btn-ghost px-2 py-0.5 text-2xs" onClick={() => save('manual')} disabled={!dirty || !!saving}>
              {saving ? tx('Saving…') : tx('Save')}
            </button>
          )}
          {!framed && <>
            {!live && <ShareViewers key={path} path={path} />}
            <CopyLinkButton path={path} className="btn btn-ghost px-2 py-0.5 text-2xs" />
            <button className="rounded-sm p-1 text-ink-faint hover:text-ink" title={tx('Reveal in OS')}
              onClick={() => window.nekko.openPath(path)}><ExternalIcon className="h-3.5 w-3.5" /></button>
          </>}
        </span>
        {linkMenu.menu}
      </div>

      {truncated && !isPdf && (
        <div className="border-b border-line px-3 py-1 text-2xs text-warning-text">
          {tx('Large file, showing the first part only; editing is disabled.')}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showGutter && (
          <div className="relative w-11 shrink-0 overflow-hidden border-r border-line text-right" style={{ background: 'var(--surface-2)' }}>
            <div style={{ transform: `translateY(${-scrollTop}px)` }} className="pt-3">
              {lines.map((_, i) => {
                const ln = i + 1;
                const has = byLine.has(ln);
                const isActive = activeLine === ln;
                return (
                  <div
                    key={ln}
                    className={`group/g relative cursor-pointer pr-2 font-mono text-2xs ${isActive ? 'text-accent' : 'text-ink-faint hover:text-ink'}`}
                    style={{ height: LINE_H, lineHeight: `${LINE_H}px` }}
                    onClick={() => setActiveLine(ln)}
                    title={has ? tx('View comment') : tx('Comment on this line')}
                  >
                    <span className="opacity-0 transition-opacity group-hover/g:opacity-0">{has ? '' : ln}</span>
                    <span className={`absolute inset-y-0 left-0 flex items-center pl-1 text-accent ${has ? '' : 'opacity-0 group-hover/g:opacity-100'}`}>
                      {has ? '●' : '+'}
                    </span>
                    {!has && <span className="absolute inset-y-0 right-1.5 flex items-center group-hover/g:opacity-0">{ln}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          {!loaded ? (
            <LinesSkeleton label={tx('Loading this file')} lines={10} />
          ) : isPdf ? (
            pdf ? <PdfPreview data={pdf} name={name} /> : <p className="p-5 text-xs text-ink-soft">
              {truncated ? tx('This PDF is over 8 MB. Open the original file instead.') : tx('Could not preview this PDF. Try opening the original file.')}
            </p>
          ) : image ? (
            <img src={image} alt={name} className="mx-auto max-h-full max-w-full object-contain p-4" />
          ) : LOCAL_VIDEO_EXT.test(path) && binary ? (
            <LocalVideo path={path} title={name} fill />
          ) : binary ? (
            <p className="p-4 text-xs text-ink-faint">{tx("Binary file, can't display as text.")}</p>
          ) : isHtml && preview ? (
            <ArtifactPreview external={external || isAttachedFile(path)} staticNote={staticNote} source={content} title={name} path={path} reloadKey={saved?.at ?? 0} onTextEdit={editable && !/\.svg$/i.test(path) ? textEdit : undefined} />
          ) : isMermaid && preview ? (
            <MermaidDiagram code={content} canvas />
          ) : isMd && preview ? (
            <div className={MD_WIDTH_CLASS[mdWidth]}><Markdown text={content} doc basePath={dir} autoLoadImages={mdAutoLoadImages} /></div>
          ) : (
            <div className="relative h-full w-full overflow-hidden">
              {highlighted != null && (
                // The coloured copy sits under a transparent-text textarea, so the
                // native caret, selection, IME and undo all stay the textarea's own.
                <pre aria-hidden="true" className="code-paint pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre px-3 pt-3 font-mono" style={{ fontSize: '12.5px', lineHeight: `${LINE_H}px`, tabSize: 8 }}>
                  <code ref={paintRef} className="hljs block" style={{ transform: `translate(${-(taRef.current?.scrollLeft ?? 0)}px, ${-scrollTop}px)` }} dangerouslySetInnerHTML={{ __html: `${highlighted}\n` }} />
                </pre>
              )}
              <textarea
                ref={taRef}
                className={`relative h-full w-full resize-none whitespace-pre bg-transparent px-3 pt-3 font-mono outline-hidden${highlighted != null ? ' code-paint-input' : ''}`}
                style={{ fontSize: '12.5px', lineHeight: `${LINE_H}px`, tabSize: 8 }}
                spellCheck={false}
                wrap="off"
                value={content}
                readOnly={truncated || readOnly}
                aria-label={readOnly ? tx('View {name}', { name }) : tx('Edit {name}', { name })}
                data-language={language ?? 'plaintext'}
                onScroll={onEditorScroll}
                onKeyDown={onKeyDown}
                onSelect={tellCaret}
                onCompositionStart={() => { composing.current = true; }}
                onCompositionEnd={() => { composing.current = false; if (room.current) requestAnimationFrame(() => { if (room.current) show(room.current.text); }); }}
                onBlur={() => save('auto')}
                onChange={(e) => edit(e.target.value)}
              />
              {live && <LiveCarets live={live} text={content} lineHeight={LINE_H} layer={caretsRef} offset={`translate(${-(taRef.current?.scrollLeft ?? 0)}px, ${-scrollTop}px)`} style={{ fontSize: '12.5px', lineHeight: `${LINE_H}px`, tabSize: 8 }} />}
            </div>
          )}
        </div>
      </div>

      {activeLine != null && showGutter && (
        <CommentDock
          line={activeLine}
          lineText={lines[activeLine - 1] ?? ''}
          comments={byLine.get(activeLine) ?? []}
          onClose={() => setActiveLine(null)}
          onAdd={addComment}
          onResolve={resolveComment}
          onResend={(c, run) => sendToChat(commentBlock(name, c.line, c.lineText, c.comment), run)}
        />
      )}
    </div>
  );
}

/**
 * Whether the line-number gutter (and its comment "+") shows: only beside text
 * being read as source. A rendered page, design, diagram or document, or a
 * picture, has no lines to number (#4004).
 */
export function showsLineNumbers({ loaded, binary, image, rendered }: { loaded: boolean; binary: boolean; image: boolean; rendered: boolean }): boolean {
  return loaded && !binary && !image && !rendered;
}

/** Quiet icon button for the editor's toolbar. */
function IconAction({
  label, disabled, onClick, children,
}: {
  label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button
      className="rounded-sm p-1 text-ink-faint transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-faint"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const savedTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * Where this file stands: unsaved, writing, or saved (and how and when). A
 * fresh save flashes once, so an auto-save or a Ctrl+S never passes unseen.
 */
export function SaveState({
  dirty, saving, saved, autoSave,
}: {
  dirty: boolean; saving: false | 'auto' | 'manual'; saved: SaveNote | null; autoSave: boolean;
}) {
  if (saving) {
    return (
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-2xs text-ink-faint" role="status" aria-live="polite" data-save-state="saving">
        <span className="save-spinner h-2.5 w-2.5 rounded-full border border-current border-t-transparent" aria-hidden="true" />
        {saving === 'auto' ? tx('Auto-saving…') : tx('Saving…')}
      </span>
    );
  }
  if (dirty) {
    return (
      <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-2xs text-ink-faint" data-save-state="dirty" title={autoSave ? tx('Saves shortly after you stop typing') : tx('Unsaved changes (Ctrl+S)')}>
        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
        {autoSave ? tx('Saving shortly') : tx('Unsaved')}
      </span>
    );
  }
  if (saved) {
    const label = saved.kind === 'auto' ? tx('Auto-saved') : saved.kind === 'clean' ? tx('All changes saved') : tx('Saved');
    return (
      <span key={saved.at} className="save-flash flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1 text-2xs" style={{ color: 'var(--success)' }} role="status" aria-live="polite" data-save-state={saved.kind} title={new Date(saved.at).toLocaleString()}>
        <CheckIcon className="h-3 w-3" />
        <span>{label}{saved.kind !== 'clean' && <span className="hidden @[34rem]:inline">{` ${tx('at {time}', { time: savedTime(saved.at) })}`}</span>}</span>
      </span>
    );
  }
  return null;
}

/** Bottom dock to read/add comments on the active line and route them to a chat. */
function CommentDock({
  line, lineText, comments, onClose, onAdd, onResolve, onResend,
}: {
  line: number;
  lineText: string;
  comments: LineComment[];
  onClose: () => void;
  onAdd: (text: string, action: 'save' | 'prompt' | 'run') => void | Promise<void>;
  onResolve: (id: string) => void;
  onResend: (c: LineComment, run: boolean) => void;
}) {
  const [text, setText] = useState('');
  const act = (action: 'save' | 'prompt' | 'run') => { onAdd(text, action); setText(''); };
  return (
    <div className="max-h-[45%] shrink-0 overflow-y-auto border-t border-line px-3 py-2" style={{ background: 'var(--surface-2)' }}>
      <div className="mb-1 flex items-center gap-2 text-xs">
        <span className="font-semibold text-accent">{tx('Line {n}', { n: line })}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-faint">{lineText.trim() || tx('(empty line)')}</code>
        <button className="rounded-sm p-0.5 text-ink-faint hover:text-ink" title={tx('Close')} onClick={onClose}><CloseIcon className="h-3.5 w-3.5" /></button>
      </div>

      {comments.map((c) => (
        <div key={c.id} className="mb-1 rounded-lg border border-line p-2" style={{ background: 'var(--paper)' }}>
          <p className="whitespace-pre-wrap text-xs">{c.comment}</p>
          <div className="mt-1 flex items-center gap-3 text-2xs text-ink-faint">
            <button className="hover:text-accent" onClick={() => onResend(c, false)} title={tx('Queue into the composer')}>{tx('Add to prompt')}</button>
            <button className="hover:text-accent" onClick={() => onResend(c, true)} title={tx('Send to the agent now')}>{tx('Run now')}</button>
            <button className="ml-auto hover:text-ink" onClick={() => onResolve(c.id)} title={tx('Remove this comment')}>{tx('Resolve')}</button>
          </div>
        </div>
      ))}

      <textarea
        className="input min-h-[44px] resize-none text-xs"
        rows={2}
        placeholder={tx('Comment on this line for the agent…')}
        value={text}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); act('prompt'); } }}
      />
      <div className="mt-1 flex items-center justify-end gap-2 text-xs">
        <button className="btn btn-ghost py-1" disabled={!text.trim()} onClick={() => act('save')} title={tx('Save as a note (no agent)')}>{tx('Save')}</button>
        <button className="btn btn-outline py-1" disabled={!text.trim()} onClick={() => act('prompt')}>{tx('Add to prompt')}</button>
        <button className="btn btn-primary py-1" disabled={!text.trim()} onClick={() => act('run')}>{tx('Run now')}</button>
      </div>
    </div>
  );
}
