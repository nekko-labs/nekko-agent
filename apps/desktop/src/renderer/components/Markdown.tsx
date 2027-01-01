import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { fadeLeaf, useLiveTextBatches } from './LiveTextFade.js';
type Batches = ReturnType<typeof useLiveTextBatches>;
import { verificationPairs, type EvidencePair } from '../verificationEvidence.js';
import { VerificationEvidence } from './VerificationEvidence.js';
import { LocalImageCard } from './LocalImageCard.js';
import { localImagePath } from '../localImages.js';
import { localVideoPath } from '../videoFile.js';
import { videoEmbed } from '../videoEmbeds.js';
import { VideoCard } from './VideoCard.js';
import { VideoEmbedPlayer } from './VideoEmbed.js';
import { computerIdOf } from '@nekko-agent/shared';
import { RemoteOutput } from './RemoteOutput.js';
import { useAwayChat } from '../chatPlace.js';
import { fileUrlPath, namedOutputPath } from '../chatArtifacts.js';
import { FILE_REF, ISSUE_REF_EXACT, parseFileRef } from '../replyRefs.js';
import { FileRefChip, IssueRefChip } from './ReplyRefChips.js';
import { PreviewImageAutoload, remoteImageUrl } from '../remoteImages.js';
import { RemoteImageCard, RemoteImageGallery } from './RemoteImageCard.js';
import { HighlightedCode } from './HighlightedCode.js';
import { FLEET_SETUP_FENCE } from '@nekko-agent/shared';
import { FleetSetupCard } from './FleetSetup.js';
import { parseProposal } from '../fleetSetup.js';
import { isolatedDocument, MermaidDiagram } from './ArtifactPreview.js';
import { isChoicesFence, parseChoices } from '../replyChoices.js';
import { ReplyChoicesCard } from './ReplyChoices.js';
import { isSecureRunFence } from '../secureRun.js';
import { SecureRunCard } from './SecureRunCard.js';

import { ContextAction, ContextMenu } from './ContextMenu.js';
import { IssueLinkChip, isIssueUrl, isPrUrl, PrLinkChip } from './PrLinkChip.js';
import { useStore } from '../store.js';
import { BranchIcon, CheckIcon, CompassIcon, CopyIcon, ListIcon, QuestionIcon, TerminalIcon } from '../icons.js';
import { GfGlobeIcon, GfPlayCircleIcon } from '../gentleface-icons.js';
import { commandToRun, isShellLang, loginService } from '../suggestedCommands.js';
import { ChatCodeRun, HypergateLoginButton, InlineChatTerminal, RunCommandButton, useInlineTerminals } from './ChatCodeRun.js';
import { endsOnUnlabelledQuestion, topicLine, type Topic } from '../replyTopics.js';
import { cardsBySegment, ReplyArtifactCards, type ReplyCards } from '../replyCards.js';
import { tx } from '../texts.js';


/**
 * Minimal, dependency-free markdown renderer covering the constructs a chat
 * actually contains: fenced code blocks, headings, bullet and numbered lists
 * (nested), pipe tables, block quotes, rules, and inline bold / italic /
 * strikethrough / code / links / images. Kept intentionally small; not a full
 * CommonMark implementation.
 *
 * Blocks are found by scanning lines rather than by splitting on blank lines, so
 * a run of dashes glued to the sentence above it still becomes a real list, the
 * way it does in every other chat surface. Single newlines inside a paragraph
 * are kept as line breaks, since people write chat messages that way.
 *
 * Two flavors, because a chat bubble and a README want opposite things:
 *  - default (chat): tight spacing, headings barely louder than body text,
 *    hard-wrapped lines preserved as written.
 *  - `doc` (the file viewer): a real typographic scale (h1-h6), generous
 *    spacing, hard-wrapped lines reflowed into paragraphs the way markdown
 *    means them, block-level HTML stripped to its text, and task-list
 *    checkboxes. This is what makes a document read as a document.
 *
 * Chat text is rendered block by block (see `markdownSegments`): each finished
 * top-level block is memoized by its source, so a reply that is still
 * streaming re-parses only the block being written (a loose list counts as one
 * block) instead of the whole reply on every frame. The output is the same as
 * parsing the text in one go.
 */
/** True inside a Sandbox chat, where host file and image previews are unavailable. */
export const MarkdownSession = React.createContext<string | undefined>(undefined);

export const MarkdownSandbox = React.createContext(false);

export function Markdown({ text, doc = false, basePath, topics, askTail, runnable, autoLoadImages, appendFrom }: MarkdownProps) {
  const sandbox = React.useContext(MarkdownSandbox);
  if (doc) return (
    <PreviewImageAutoload.Provider value={!sandbox && autoLoadImages === true}>
      <DocMarkdown text={text} basePath={basePath} />
    </PreviewImageAutoload.Provider>
  );
  return <ChatMarkdown appendFrom={appendFrom} text={text} basePath={basePath} topics={topics} askTail={askTail} runnable={runnable} />;
}

/** A document is parsed whole: it is read, not streamed, and its HTML stripping works line by line. */
function DocMarkdown({ text, basePath }: { text: string; basePath?: string }) {
  const blocks = React.useMemo(() => renderWhole(text, { doc: true, basePath }), [text, basePath]);
  return <div className="md-doc text-sm leading-[1.6]">{blocks}</div>;
}

function ChatMarkdown({ text, basePath, topics, askTail, runnable, appendFrom }: MarkdownProps) {
  const sessionId = React.useContext(MarkdownSession);
  const sandbox = React.useContext(MarkdownSandbox);
  // Memoized by value, not by `text`: a new ctx object on every streamed delta would defeat the
  // memo on every finished TextSegment. `evidence` only changes when a pair itself changes.
  const evidence = useStableEvidence(topics ? verificationPairs(text, basePath) : NO_EVIDENCE);
  const ctx = React.useMemo<Ctx>(() => ({ doc: false, basePath, topics, sessionId, sandbox, evidence }), [basePath, topics, sessionId, sandbox, evidence]);
  const batches = useLiveTextBatches(text, appendFrom);
  const segments = markdownSegments(text);
  // A closing question gets the header the model did not write.
  const question = askTail && endsOnUnlabelledQuestion(text) ? segments.filter((s) => s.kind === 'text').at(-1) : undefined;
  // A fence still being written (an odd number of ```) is not a command yet.
  const open = (text.match(/```/g)?.length ?? 0) % 2 === 1 ? segments.filter((s) => s.kind === 'code').at(-1) : undefined;
  const cards = React.useContext(ReplyArtifactCards);
  // Transcript replies have artifact context; LiveTurn, user messages and tool output do not.
  const previewHtml = !!cards && !sandbox && appendFrom === undefined;
  const texts = segments.filter((s) => s.kind === 'text');
  const found = useSegmentFinder(cards);
  const perText = cards ? cardsBySegment(texts.map((s) => s.src), found) : [];
  return (
    <div className="space-y-1 text-sm leading-[1.6]">
      {segments.map((s) => {
        if (s.kind === 'code' && previewHtml && s.closedHtmlFence && isHtmlDocument(s.code)) return <HtmlDocumentPreview key={s.key} lang={s.lang} source={s.code} />;
        if (s.kind === 'code') return <MemoCodeBlock key={s.key} compact lang={s.lang} code={s.code} runnable={runnable && s !== open} streaming={s === open} fade={s === open && batches.some(b => b.end > s.offset) ? (value) => fadeLeaf(value, s.offset + s.code.indexOf(value), batches) : undefined} />;
        const own = cards ? perText[texts.indexOf(s)] : undefined;
        return (
          <React.Fragment key={s.key}>
            {s === question && <TopicHeader topic="question" label="Question" />}
            <TextSegment src={s.src} blockKey={s.key} ctx={ctx} offset={s.offset} batches={batches.some(b => b.end > s.offset && b.start < s.offset + s.src.length) ? batches : undefined} />
            {own?.length ? cards!.render(own) : null}
          </React.Fragment>
        );
      })}
    </div>
  );
}

const NO_EVIDENCE: EvidencePair[] = [];

/**
 * The chat's `find`, remembered per block source: a streamed reply only re-reads
 * the block being written. Forgotten when the chat's finder changes.
 */
function useSegmentFinder(cards: ReplyCards | null): (src: string) => Array<{ path: string; inlineImage?: boolean }> {
  const memo = React.useRef<{ find: ReplyCards['find'] | null; bySrc: Map<string, Array<{ path: string; inlineImage?: boolean }>> }>({ find: null, bySrc: new Map() });
  if (memo.current.find !== (cards?.find ?? null)) memo.current = { find: cards?.find ?? null, bySrc: new Map() };
  return (src) => {
    const { bySrc, find } = memo.current;
    let hit = bySrc.get(src);
    if (!hit) {
      hit = find ? find(src) : [];
      if (bySrc.size > 200) bySrc.clear();
      bySrc.set(src, hit);
    }
    return hit;
  };
}

/** Keeps the previous array while the pairs are equal by value, so an unchanged result is the same object. */
function useStableEvidence(next: EvidencePair[]): EvidencePair[] {
  const prev = React.useRef(next);
  const same = prev.current.length === next.length && prev.current.every((p, i) => {
    const n = next[i];
    return p.surface === n.surface && JSON.stringify(p.before) === JSON.stringify(n.before) && JSON.stringify(p.after) === JSON.stringify(n.after);
  });
  if (!same) prev.current = next;
  return prev.current;
}

const TOPIC_ICONS: Record<Topic, (p: { className?: string }) => React.ReactElement> = {
  question: QuestionIcon,
  next: CompassIcon,
  command: TerminalIcon,
  decision: BranchIcon,
  summary: ListIcon,
};

/** A named topic of an agent's message, drawn as a header (replyTopics.ts). */
function TopicHeader({ topic, label }: { topic: Topic; label: string }) {
  const Icon = TOPIC_ICONS[topic];
  return <div className="md-topic" data-topic={topic} role="heading" aria-level={3} dir="auto"><Icon className="h-3.5 w-3.5 shrink-0" />{label}</div>;
}

/** One run of non-code blocks, re-parsed only when its own source changes. */
const TextSegment = React.memo(function TextSegment({ src, blockKey, ctx, offset, batches }: { src: string; blockKey: string; ctx: Ctx; offset: number; batches?: Batches }) {
  // The parser visits inline source strings in reading order. Locate each once;
  // nested emphasis uses offsets within its parent, not a new search.
  let cursor = 0;
  const fadeCtx = batches && { ...ctx, locate(value: string) {
    const at = src.indexOf(value, cursor);
    if (at < 0) return undefined;
    cursor = at + value.length;
    return (leaf: string, pos: number) => fadeLeaf(leaf, offset + at + pos, batches);
  } };
  return <>{renderBlocks(src, blockKey, fadeCtx || ctx)}</>;
});

/**
 * The reference renderer: the whole text in one pass. Documents use it
 * directly, and the tests hold the block-split chat renderer to its output.
 */
export function renderWhole(text: string, ctx: Ctx): React.ReactNode[] {
  const blocks: React.ReactNode[] = [];
  const source = ctx.doc ? stripComments(text) : text;
  source.split(/```/).forEach((part, i) => {
    if (i % 2 === 1) {
      const { lang, code } = fence(part);
      blocks.push(<CodeBlock key={`code-${i}`} compact={!ctx.doc} lang={lang} code={code} />);
    } else {
      blocks.push(...renderBlocks(part, `b${i}`, ctx));
    }
  });
  return blocks;
}

/** A fenced part's language line and body. */
function fence(part: string): { lang: string; code: string } {
  const nl = part.indexOf('\n');
  const lang = nl > 0 ? part.slice(0, nl).trim() : '';
  const code = nl > 0 ? part.slice(nl + 1) : part;
  return { lang, code: code.replace(/\n$/, '') };
}

export type MarkdownSegment =
  | { kind: 'code'; key: string; offset: number; lang: string; code: string; closedHtmlFence: boolean }
  | { kind: 'text'; key: string; offset: number; src: string };

/**
 * Split chat markdown into top-level segments that can be rendered, and
 * memoized, independently.
 *
 * Code fences split first, exactly as the whole-text renderer splits them. The
 * text between fences then splits at blank lines: every block kind the parser
 * knows ends at a blank line and nothing carries across one, so rendering the
 * pieces one by one produces the same nodes as rendering the run whole. The
 * exception is a list: blank lines between its items do not end it, so a loose
 * list stays one segment. A segment's key is where it starts, and text appended
 * later can only grow a segment: a list absorbs the items after its blank lines,
 * so a streamed item can extend an earlier list. A streaming reply therefore
 * re-parses the last segment, plus any list that gains an item.
 */
export function markdownSegments(text: string): MarkdownSegment[] {
  const out: MarkdownSegment[] = [];
  let next = 0;
  text.split(/```/).forEach((part, i, parts) => {
    const offset = next;
    next += part.length + 3;
    if (i % 2 === 1) {
      // Ordinary code also accepts inline and partial delimiters. Preview only a closed fence on its own lines.
      const closedHtmlFence = /^html[ \t]*\r?\n/i.test(part)
        && (i === 1 ? /(?:^|\n) {0,3}$/ : /\n {0,3}$/).test(parts[i - 1]) && /\n {0,3}$/.test(part)
        && i + 1 < parts.length && (i + 2 === parts.length ? /^[ \t]*(?:\r?\n|$)/ : /^[ \t]*\r?\n/).test(parts[i + 1]);
      out.push({ kind: 'code', key: `code-${i}`, offset: offset + (part.indexOf('\n') > 0 ? part.indexOf('\n') + 1 : 0), ...fence(part), closedHtmlFence });
      return;
    }
    const lines = part.split('\n');
    let lineOffset = offset, startOffset = offset;
    let start = -1;
    for (let j = 0; j <= lines.length; j++) {
      const blank = j === lines.length || !lines[j].trim();
      if (!blank && start < 0) { start = j; startOffset = lineOffset; }
      lineOffset += (lines[j]?.length ?? 0) + 1;
      if (blank && start >= 0 && !continuesList(lines, start, j)) {
        // Keep adjacent photo paragraphs together for the gallery pass.
        if (IMAGE_ONLY_RE.test(lines[j - 1])) {
          let next = j + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          if (next < lines.length && IMAGE_ONLY_RE.test(lines[next])) { for (; j + 1 < next; j++) lineOffset += lines[j + 1].length + 1; continue; }
        }
        out.push({ kind: 'text', key: `b${i}-${start}`, offset: startOffset, src: lines.slice(start, j).join('\n') });
        start = -1;
      }
    }
  });
  return out;
}

export interface MarkdownProps {
  appendFrom?: number;
  /** Allow the file preview to auto-load external images. Does not apply to chat. */
  autoLoadImages?: boolean;
  text: string;
  /** Render as a document (heading scale, reflowed paragraphs, HTML stripped). */
  doc?: boolean;
  /**
   * Folder the document lives in, so relative links and images can be opened
   * with the OS. Omitted for chat text, which has no home directory.
   */
  basePath?: string;
  /** Draw the topics an agent's message names as headers (replyTopics.ts). */
  topics?: boolean;
  /** Give a closing question a header when the message did not. For settled text: a stream ends on one in passing. */
  askTail?: boolean;
  /** An agent's own words: its shell blocks may offer Run when the chat provides `ChatCodeRun` (#2595). */
  runnable?: boolean;
}

/** Rendering options threaded through the block/inline walk. */
type PaintLeaf = (text: string, offset: number) => React.ReactNode;
export interface Ctx {
  locate?: (line: string) => PaintLeaf | undefined;
  doc: boolean;
  compactLinks?: boolean;
  basePath?: string;
  topics?: boolean;
  evidence?: EvidencePair[];
  /** The chat a reply belongs to, so a file chip opens there. */
  sessionId?: string;
  /** Sandbox chats read nothing on the host: file references stay text. */
  sandbox?: boolean;
}

/** Require an explicit document root, not the implicit one an HTML parser gives fragments. */
function isHtmlDocument(source: string): boolean {
  return /^\s*(?:<!doctype\s+html\s*>\s*)?<html(?=\s|>)(?:[^<>"']|"[^"]*"|'[^']*')*>[\s\S]*<\/html\s*>\s*$/i.test(source);
}

function HtmlDocumentPreview({ lang, source }: { lang: string; source: string }) {
  return <div className="my-2 space-y-2">
    {/* Same isolation as ArtifactPreview's static frame, without interactive launch or file serving. */}
    <iframe title="HTML preview" sandbox="" referrerPolicy="no-referrer" tabIndex={-1} inert loading="lazy"
      srcDoc={isolatedDocument(source)} className="pointer-events-none block h-96 w-full border-0" />
    <details>
      <summary className="cursor-pointer text-xs">HTML source</summary>
      <MemoCodeBlock compact lang={lang} code={source} />
    </details>
  </div>;
}

/** Hide only blank edge rows; keep indentation, interior gaps and the original Copy/Run payload. */
function trimCodeEdges(code: string): string {
  const first = code.search(/\S/);
  if (first === -1) return '';
  const end = code.indexOf('\n', code.trimEnd().length);
  return code.slice(code.lastIndexOf('\n', first) + 1, end === -1 ? undefined : end);
}

/** A fence with no language, or one that says it is plain text. */
const PLAIN_TEXT_FENCE = /^(?:text|txt|plain|plaintext)?$/i;

/**
 * A fenced block. In an agent's reply in a chat that may run commands
 * (`runnable` and a `ChatCodeRun` target), a shell block also offers Run,
 * and shows the chat's terminal under it once run (#2595).
 */
function CodeBlock({ lang, code, compact = false, runnable = false, streaming = false, plain = false, fade }: { plain?: boolean; fade?: (value: string) => React.ReactNode; lang: string; code: string; compact?: boolean; runnable?: boolean; streaming?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const codeId = React.useId();
  const visibleCode = compact ? trimCodeEdges(code) : code;
  const canExpand = compact && visibleCode.split('\n', 11).length > 10;
  const collapsed = canExpand && !expanded;
  const target = React.useContext(ChatCodeRun);
  const sandbox = React.useContext(MarkdownSandbox);
  const command = runnable && target && !sandbox ? commandToRun(lang, code) : null;
  const block = `${lang}\n${code}`;
  // A CLI sign-in while Hypergate runs: keep the login there instead (#5299).
  const hypergate = useStore((s) => s.hypergate);
  const login = command && hypergate ? loginService(command) : null;
  // A terminal command is a line or two: capped, it reads as a command card, not a pane-wide bar.
  const shell = isShellLang(lang);
  // A prompt or note reads as prose, so it wraps; code keeps its lines and scrolls sideways.
  const wraps = PLAIN_TEXT_FENCE.test(lang.trim());
  const inline = useInlineTerminals((s) => (command && target ? s.open[target.sessionId] : undefined));
  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  // A diagram still being written is shown as code: re-rendering it on every delta is wasted work and flickers.
  if (lang.toLowerCase() === 'mermaid' && !streaming) return <MermaidDiagram code={code} />;
  // A fleet-setup skill's reply ends in its setup card (#5225); a sandboxed reply, or one that isn't valid, stays code.
  const setup = lang.toLowerCase() === FLEET_SETUP_FENCE && !streaming && !sandbox ? parseProposal(code) : null;
  if (setup) return <FleetSetupCard proposal={setup} />;
  // A reply's ```choices list becomes checkboxes once its fence closes (#5403); a document, or a list that isn't one, stays code.
  const choices = compact && !streaming && isChoicesFence(lang) ? parseChoices(code) : null;
  if (choices) return <ReplyChoicesCard choices={choices} inline={choiceInline} />;
  // A reply's ```secure-run block asks for a key and runs one command with it; anywhere it can't run, it stays code.
  if (compact && !streaming && !plain && runnable && isSecureRunFence(lang)) {
    return <SecureRunCard key={code} body={code} code={<CodeBlock lang={lang} code={code} compact plain />} />;
  }
  const copyButton = (
    <button type="button" onClick={copy} title={tx('Copy code')} className="quiet-tab code-action items-center!">
      {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
      {copied ? tx('Copied') : tx('Copy')}
    </button>
  );
  return (
    <div data-code-block data-shell={shell || undefined} className={`group relative my-2 overflow-hidden rounded-xl border border-line ${shell ? 'max-w-3xl' : ''}`} style={{ background: 'var(--surface-2)' }}>
      {lang ? (
        <div className="flex min-w-0 items-center gap-2 pl-3 pr-1.5 pt-1.5">
          <span className="min-w-0 truncate text-xs text-ink-soft">{lang}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {login ? <HypergateLoginButton {...login} /> : command && target && <RunCommandButton target={target} block={block} command={command} />}
            {copyButton}
          </span>
        </div>
      ) : (
        <span className="code-copy-float">{copyButton}</span>
      )}
      <div className={`relative ${lang ? 'pt-1' : 'pt-3'} ${canExpand ? 'code-preview-disclosure' : 'pb-3'}`}>
        <pre
          id={canExpand ? codeId : undefined}
          className={`${wraps ? 'whitespace-pre-wrap wrap-anywhere' : 'overflow-x-auto'} px-3 font-mono text-sm leading-relaxed ${collapsed ? 'code-preview-scroll' : ''}`}
          tabIndex={collapsed ? 0 : undefined}
          role={collapsed ? 'region' : undefined}
          aria-label={collapsed ? 'Scrollable code preview' : undefined}
        >
          {fade ? <code>{fade(visibleCode)}</code> : <HighlightedCode text={visibleCode} language={streaming ? '' : lang} />}
        </pre>
        {canExpand && (
          <button type="button" className="btn code-action code-preview-toggle" aria-expanded={expanded} aria-controls={codeId} onClick={() => setExpanded((value) => !value)}>
            {expanded ? 'Collapse' : 'Expand'}
          </button>
        )}
      </div>
      {target && inline?.block === block && <InlineChatTerminal target={target} terminalId={inline.terminalId} />}
    </div>
  );
}

const MemoCodeBlock = React.memo(CodeBlock);

/** A choice's words: inline Markdown (code, emphasis, links) the way a reply's list item draws it. */
const CHOICE_CTX: Ctx = { doc: false, compactLinks: true };
const choiceInline = (text: string) => inline(text, CHOICE_CTX);

const BULLET_RE = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const RULE_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_DIVIDER_RE = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;

/** Heading typography for document mode, by level. */
const DOC_HEADING: Record<number, string> = {
  1: 'mt-6 mb-3 border-b border-line pb-1 text-xl font-semibold leading-tight tracking-tight',
  2: 'mt-6 mb-2 text-xl font-semibold leading-snug',
  3: 'mt-5 mb-1 text-base font-semibold',
  4: 'mt-4 mb-1 text-sm font-semibold',
  5: 'mt-3 mb-1 text-xs font-medium text-ink-soft',
  6: 'mt-3 mb-1 text-xs font-medium text-ink-soft',
};

/** Drop HTML comments, which markdown hides but a plain reader would show. */
function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Reduce a line of embedded HTML to what a reader cares about: `<img>` becomes
 * markdown image syntax, `<br>` a space, and every other tag is dropped while
 * its text survives. A line that was nothing but layout tags (`<div
 * align="center">`, `</table>`) comes back empty and is treated as blank.
 *
 * Deliberately not an HTML renderer: markdown from anywhere is untrusted, so
 * tags are erased rather than mounted.
 */
function stripHtml(line: string): string {
  if (!line.includes('<')) return line;
  const withImages = line.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? '';
    const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
    return src ? `![${alt}](${src})` : '';
  });
  // Repeat until nothing matches: one pass can leave a new tag behind (`<<b>script>`
  // loses `<b>` and is `<script>` again), so the tag stripping runs to a fixed point.
  let text = withImages.replace(/<br\s*\/?>/gi, ' ');
  for (let previous = ''; previous !== text; ) {
    previous = text;
    text = text.replace(/<\/?[a-zA-Z][^>]*>/g, '');
  }
  return text.trimEnd();
}

/** Split a markdown table row into trimmed cells (drops the outer pipes). */
function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

interface ListItem {
  indent: number;
  text: string;
  ordered: boolean;
  /** The number the item was written with; a numbered list starts there. */
  number?: number;
}

function listItem(line: string): ListItem | null {
  const bullet = BULLET_RE.exec(line);
  if (bullet) return { indent: bullet[1].length, text: bullet[2], ordered: false };
  const ordered = ORDERED_RE.exec(line);
  if (ordered) return { indent: ordered[1].length, text: ordered[3], ordered: true, number: Number(ordered[2]) };
  return null;
}

/** True for any line that starts a block of its own, so a paragraph run stops. */
function startsBlock(line: string): boolean {
  return !line.trim() || !!listItem(line) || HEADING_RE.test(line) || QUOTE_RE.test(line) || RULE_RE.test(line);
}

/**
 * True when the blank lines at `blank` only separate items of a list that
 * started earlier in the segment `start..blank`: a loose list (items with blank
 * lines between them) is still one list, so the chat split must not cut it.
 */
function continuesList(lines: string[], start: number, blank: number): boolean {
  let next = blank;
  while (next < lines.length && !lines[next].trim()) next += 1;
  if (next >= lines.length || !listLine(lines[next])) return false;
  for (let k = start; k < blank; k++) if (listLine(lines[k])) return true;
  return false;
}

/**
 * A list item line, including a topic label whose words after it are one
 * (`**Next steps:** 1. merge`): renderBlocks reads those words as the line.
 * Merging too much is harmless; the merged text renders as the whole parse does.
 */
function listLine(line: string): ListItem | null {
  const rest = topicLine(line)?.rest;
  return listItem(line) ?? (rest ? listItem(rest) : null);
}

/**
 * One flat run of list items folded into a nested list: items more indented than
 * the run's first item become children of the item above them.
 */
function renderList(items: ListItem[], key: string, ctx: Ctx, depth = 0): React.ReactNode {
  const base = items[0].indent;
  const nodes: React.ReactNode[] = [];
  let i = 0;
  while (i < items.length) {
    // Everything more indented than the base level belongs to this item.
    let end = i + 1;
    while (end < items.length && items[end].indent > base) end += 1;
    const children = items.slice(i + 1, end);
    // `- [x] done` renders as a checkbox rather than a literal bracket pair.
    const task = TASK_RE.exec(items[i].text);
    nodes.push(
      <li key={`${key}-${i}`} dir="auto" className={task ? 'list-none' : undefined}>
        {task ? (
          <span className="flex items-start gap-2">
            <span
              aria-hidden
              className="mt-1 shrink-0 text-2xs"
              style={{ color: task[1] === ' ' ? 'var(--ink-faint)' : 'var(--success)' }}
            >
              {task[1] === ' ' ? '☐' : '☑'}
            </span>
            <span className={task[1] === ' ' ? '' : 'text-ink-soft'}>{inline(task[2], ctx)}</span>
          </span>
        ) : (
          inline(items[i].text, ctx)
        )}
        {children.length > 0 && renderList(children, `${key}-${i}s`, ctx, depth + 1)}
      </li>,
    );
    i = end;
  }
  const className = ctx.doc ? 'my-2 ml-5 space-y-1' : 'ml-4 space-y-0.5';
  return items[0].ordered
    ? <ol key={key} start={items[0].number === 1 ? undefined : items[0].number} className={className} style={{ listStyleType: depth % 2 ? 'lower-alpha' : 'decimal', paddingLeft: '0.35rem' }}>{nodes}</ol>
    : <ul key={key} className={className} style={{ listStyleType: depth % 2 ? 'circle' : 'disc', paddingLeft: '0.35rem' }}>{nodes}</ul>;
}

/**
 * Scan a (fence-free) chunk of markdown into block-level nodes. Each branch
 * consumes the lines it owns and leaves `i` on the first line it doesn't.
 */
function renderBlocks(src: string, key: string, ctx: Ctx): React.ReactNode[] {
  const lines = (ctx.doc ? src.split('\n').map(stripHtml) : src.split('\n'));
  const out: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i += 1; continue; }

    const topic = ctx.topics ? topicLine(line) : null;
    if (topic) {
      out.push(<TopicHeader key={`${key}-topic${i}`} topic={topic.topic} label={topic.label} />);
      if (topic.topic === 'next' && ctx.evidence?.length) out.push(<VerificationEvidence key={`${key}-evidence${i}`} pairs={ctx.evidence} basePath={ctx.basePath} panel />);
      // The words after a label are the section's first line.
      if (topic.rest) lines[i] = topic.rest;
      else i += 1;
      continue;
    }

    // Pipe table: a header row, a |---|---| divider, then body rows.
    if (line.trim().startsWith('|') && TABLE_DIVIDER_RE.test(lines[i + 1] ?? '')) {
      const header = tableCells(line);
      const align = tableCells(lines[i + 1]).map((cell) =>
        cell.endsWith(':') ? (cell.startsWith(':') ? 'text-center' : 'text-right') : 'text-start',
      );
      const cellCtx = { ...ctx, compactLinks: true };
      const body: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().startsWith('|')) { body.push(tableCells(lines[j])); j += 1; }
      out.push(
        <div key={`${key}-t${i}`} className="my-3 min-w-0 max-w-full overflow-x-auto">
          <table className="md-table w-full border-collapse text-sm">
            <thead>
              <tr>
                {header.map((h, k) => (
                  <th key={k} scope="col" className={`border-b border-line px-2 py-2 align-top font-semibold ${align[k] ?? 'text-start'}`}>{inline(h, cellCtx)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>
                  {header.map((_, c) => (
                    <td key={c} className={`px-2 py-2 align-top text-ink-soft ${align[c] ?? 'text-start'}`}>{inline(row[c] ?? '', cellCtx)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      i = j;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (ctx.doc) {
        const Tag = `h${Math.min(level, 6)}` as 'h1';
        out.push(
          <Tag key={`${key}-h${i}`} dir="auto" className={DOC_HEADING[level] ?? DOC_HEADING[6]}>
            {inline(heading[2], ctx)}
          </Tag>,
        );
      } else {
        out.push(
          <div key={`${key}-h${i}`} dir="auto" className={`font-semibold ${level <= 2 ? 'mt-1 text-base' : ''}`}>
            {inline(heading[2], ctx)}
          </div>,
        );
      }
      i += 1;
      continue;
    }

    if (RULE_RE.test(line)) {
      out.push(<hr key={`${key}-r${i}`} className={ctx.doc ? 'my-4 border-line' : 'my-2 border-line'} />);
      i += 1;
      continue;
    }

    const quote = QUOTE_RE.exec(line);
    if (quote) {
      const quoted: string[] = [];
      let j = i;
      while (j < lines.length) {
        const q = QUOTE_RE.exec(lines[j]);
        if (!q) break;
        quoted.push(q[1]);
        j += 1;
      }
      out.push(
        <blockquote
          key={`${key}-q${i}`}
          className={ctx.doc ? 'my-3 border-l-2 border-accent/40 pl-3 text-ink-soft' : 'my-1 border-l-2 border-line pl-3 text-ink-soft'}
        >
          {renderBlocks(quoted.join('\n'), `${key}-q${i}i`, ctx)}
        </blockquote>,
      );
      i = j;
      continue;
    }

    const first = listItem(line);
    if (first) {
      const items: ListItem[] = [];
      let j = i;
      while (j < lines.length) {
        const it = listItem(lines[j]);
        // A same-level switch between bullets and numbers starts a new list.
        if (!it || (it.indent <= first.indent && it.ordered !== first.ordered)) break;
        items.push(it);
        j += 1;
        // Blank lines between items keep a loose list one list (CommonMark).
        let next = j;
        while (next < lines.length && !lines[next].trim()) next += 1;
        if (next >= lines.length || !listItem(lines[next])) break;
        j = next;
      }
      out.push(renderList(items, `${key}-l${i}`, ctx));
      i = j;
      continue;
    }

    // Paragraph: every line up to the next blank line or block start. Chat keeps
    // the single newlines as breaks (people type that way); a document reflows
    // them, since markdown treats a hard-wrapped paragraph as one paragraph.
    const para: string[] = [line];
    let j = i + 1;
    while (j < lines.length && !startsBlock(lines[j])) { para.push(lines[j]); j += 1; }
    const paired = ctx.topics && para.every(l => IMAGE_ONLY_RE.test(l)) ? verificationPairs(para.join('\n'), ctx.basePath) : [];
    if (paired.length && para.join('').match(/!\[/g)?.length === paired.length * 2) {
      out.push(<VerificationEvidence key={key + '-comparison' + i} pairs={paired} basePath={ctx.basePath} />);
      i = j;
      continue;
    }
    // Blank lines between photo paragraphs should not split a chat gallery.
    const photos = [...para];
    let end = j;
    if (!ctx.doc && para.every(l => IMAGE_ONLY_RE.test(l))) {
      while (end < lines.length) {
        let next = end;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next === end || next >= lines.length || !IMAGE_ONLY_RE.test(lines[next])) break;
        let stop = next + 1;
        while (stop < lines.length && !startsBlock(lines[stop])) stop++;
        const group = lines.slice(next, stop);
        if (!group.every(l => IMAGE_ONLY_RE.test(l))) break;
        photos.push(...group);
        end = stop;
      }
    }
    const gallery = remoteGallery(photos);
    if (gallery) {
      out.push(<div key={`${key}-g${i}`}><RemoteImageGallery images={gallery} /></div>);
      i = end;
      continue;
    }
    out.push(
      ctx.doc
        ? <p key={`${key}-p${i}`} dir="auto" className="my-2">{inline(para.join(' '), ctx)}</p>
        : <p key={`${key}-p${i}`} dir="auto">{lineBreaks(para, ctx)}</p>,
    );
    i = j;
  }

  return out;
}

/** Render a paragraph's lines with <br/> between them. */
function lineBreaks(lines: string[], ctx: Ctx): React.ReactNode {
  return lines.map((l, k) => (
    <React.Fragment key={k}>
      {k > 0 && <br />}
      {inline(l, ctx)}
    </React.Fragment>
  ));
}

// image | bold | italic | strikethrough | inline code | [text](target) link |
// bare url. Italic deliberately covers only *stars*, not _underscores_, so
// snake_case identifiers in prose survive intact; both delimiters must hug their
// text so arithmetic like `2 * 3 * 4` isn't read as emphasis. A link target is
// either a URL or something that looks like a path or anchor, so `arr[0](x)` in
// prose about code isn't mistaken for a link.
const LINK_TARGET = String.raw`https?:\/\/[^\s)]+|file:\/\/[^\s)]+|[a-zA-Z]:[\\/][^\s)]+|[.\/#][^\s)]*|[\w.-]+(?:[\\/][^\s)]+|\.[a-zA-Z]{1,8}(?:#[^\s)]*)?)`;
const INLINE_RE = new RegExp(
  [
    String.raw`!\[([^\]]*)\]\(([^\s)]+)\)`,
    String.raw`\*\*([^*]+)\*\*`,
    String.raw`\*([^\s*][^*]*?)\*`,
    String.raw`~~([^~]+)~~`,
    '`([^`]+)`',
    String.raw`\[([^\]]+)\]\((${LINK_TARGET})\)`,
    String.raw`(https?:\/\/[^\s<>"')\]]+)`,
    // `#2480` / `owner/repo#5`: not in a URL, an entity (`&#38;`) or a colour (`#2480ff`).
    String.raw`(?<![\w/#&.-])((?:[A-Za-z0-9][\w.-]*\/[\w.-]+)?#\d+)(?![\w-])`,
    // `RootView.swift:164-166` in prose, not part of a longer path, name or URL.
    String.raw`(?<![\w/.@:\\-])(${FILE_REF})(?![\w/\\]|\.\w)`,
  ].map((alt) => `(?:${alt})`).join('|'),
  'g',
);

function inline(s: string, ctx: Ctx, paint = ctx.locate?.(s), offset = 0): React.ReactNode {
  const plainLinks = ctx.doc || ctx.compactLinks;
  const leaf = (value: string, pos: number) => paint ? paint(value, offset + pos) : value;
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  // Each inline walk owns its cursor: nested emphasis must not reset the
  // parent's scan and repeat or skip later links.
  const pattern = new RegExp(INLINE_RE.source, INLINE_RE.flags);
  while ((m = pattern.exec(s))) {
    if (m.index > last) nodes.push(leaf(s.slice(last, m.index), last));
    const [, imgAlt, imgSrc, bold, italic, strike, code, linkText, linkHref, bareUrl, issueRef, fileRef] = m;
    const where = { basePath: ctx.basePath, sessionId: ctx.sessionId, sandbox: !!ctx.sandbox };
    if (imgSrc !== undefined) {
      nodes.push(<ImageRef key={key++} alt={imgAlt ?? ''} src={imgSrc} basePath={ctx.basePath} />);
    } else if (bold !== undefined) {
      nodes.push(<strong key={key++}>{inline(bold, ctx, paint, offset + m.index + 2)}</strong>);
    } else if (italic !== undefined) {
      nodes.push(<em key={key++}>{inline(italic, ctx, paint, offset + m.index + 1)}</em>);
    } else if (strike !== undefined) {
      nodes.push(<s key={key++} className="text-ink-faint">{inline(strike, ctx, paint, offset + m.index + 2)}</s>);
    } else if (code !== undefined) {
      const span = (
        <code key={key++} className="rounded-sm px-1 py-0.5 font-mono text-sm [overflow-wrap:anywhere]" style={{ background: 'var(--surface-2)' }}>
          {leaf(code, m.index + 1)}
        </code>
      );
      // A code span that is exactly a file (`src/App.tsx:12`, `reports/a.html`) or `#123` is a chip.
      const named = namedOutputPath(code);
      const file = named ? { file: fileUrlPath(named) ?? named } : parseFileRef(code);
      const ref = ISSUE_REF_EXACT.exec(code.trim());
      if (file) nodes.push(<FileRefChip key={key++} {...file} output={!!named} where={where}>{span}</FileRefChip>);
      else if (ref) nodes.push(<IssueRefChip key={key++} number={ref[2]} slug={ref[1]} issue={/\bissues?\s*$/i.test(s.slice(0, m.index))} bare={false}>{span}</IssueRefChip>);
      else nodes.push(span);
    } else if (linkText !== undefined) {
      nodes.push(<Ref key={key++} href={linkHref} basePath={ctx.basePath} doc={plainLinks}>{leaf(linkText, m.index + 1)}</Ref>);
    } else if (bareUrl !== undefined) {
      nodes.push(<Link key={key++} href={bareUrl} doc={plainLinks}>{bareUrl}</Link>);
    } else if (issueRef !== undefined) {
      const ref = ISSUE_REF_EXACT.exec(issueRef)!;
      const before = s.slice(0, m.index);
      const named = /\b(?:PR|PRs|pull request|issues?)\s*$/i.test(before);
      nodes.push(ctx.doc ? issueRef : <IssueRefChip key={key++} number={ref[2]} slug={ref[1]} issue={/\bissues?\s*$/i.test(before)} bare={!named}>{issueRef}</IssueRefChip>);
    } else if (fileRef !== undefined) {
      const file = parseFileRef(fileRef)!;
      nodes.push(ctx.doc ? fileRef : <FileRefChip key={key++} {...file} where={where}>{fileRef}</FileRefChip>);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) nodes.push(leaf(s.slice(last), last));
  return nodes;
}

/** Absolute path for a document-relative target (no-op for absolute ones). */
function resolveRef(basePath: string, target: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(target) || target.startsWith('/') || target.startsWith('\\')) return target;
  const sep = basePath.includes('\\') ? '\\' : '/';
  const parts = basePath.split(/[\\/]/).filter(Boolean);
  for (const seg of target.split(/[\\/]/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  const joined = parts.join(sep);
  // Keep a POSIX root; Windows paths already start with a drive letter.
  return basePath.startsWith('/') ? `/${joined}` : joined;
}

/**
 * A markdown link. Web URLs open externally; a relative target (`docs/x.md`,
 * `#section`) only becomes clickable when we know the document's folder,
 * otherwise it reads as plain emphasis instead of a dead link.
 */
function Ref({ href: raw, basePath, doc, children }: { href: string; basePath?: string; doc?: boolean; children: React.ReactNode }) {
  const sessionId = React.useContext(MarkdownSession);
  // A `file://` URL names a local file like an absolute path does.
  const href = fileUrlPath(raw) ?? raw;
  const sandbox = React.useContext(MarkdownSandbox);
  if (sandbox && !/^https?:\/\//i.test(href)) return <span title={tx('Host file previews are unavailable in Sandbox')}>{children} {tx('(preview unavailable)')}</span>;
  if (/^https?:\/\//i.test(href)) return <Link href={href} doc={doc}>{children}</Link>;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return <span>{children}</span>;
  if (href.startsWith('//') || href.startsWith('\\\\')) return <span>{children}</span>;
  if (href.startsWith('#') || (!basePath && !/^(?:[A-Za-z]:[\\/]|\/)/.test(href))) return <span className="text-ink-soft">{children}</span>;
  const target = basePath ? resolveRef(basePath, href) : href;
  return (
    <button
      type="button"
      className="wrap-break-word cursor-pointer underline"
      style={{ color: 'var(--accent)' }}
      title={`Open ${target}`}
      onClick={() => { useStore.getState().openFilePane(target, sessionId); }}
    >
      {children}
    </button>
  );
}

/**
 * Local images load as inert data URLs. Remote photos are fetched by the host
 * (never by the renderer) and mounted the same way; see RemoteImageCard for
 * when one loads by itself and when it waits for a click.
 */
function ImageRef({ alt, src, basePath }: { alt: string; src: string; basePath?: string }) {
  const label = alt || src.split(/[\\/]/).pop() || 'image';
  const sessionId = React.useContext(MarkdownSession);
  const sandbox = React.useContext(MarkdownSandbox);
  const away = useAwayChat(sessionId);
  const video = localVideoPath(src, basePath);
  if (video) return <span className="my-2 block"><VideoCard path={video} title={label} sessionId={sessionId} away={away} /></span>;
  if (sessionId && away && localImagePath(src, basePath)) {
    return sandbox ? <span>{label}</span> : <RemoteOutput key={sessionId + ':' + src} sessionId={sessionId} path={src} card={{ path: src, title: label, filename: src.split('/').pop() || label }} />;
  }
  if (localImagePath(src, basePath)) return <LocalImageCard src={src} title={label} basePath={basePath} />;
  const remote = remoteImageUrl(src);
  if (remote) return <RemoteImageCard key={remote} url={remote} alt={alt} />;
  return <span className="text-xs text-ink-soft">{label} {tx('(preview unavailable)')}</span>;
}

const IMAGE_ONLY_RE = /^\s*(?:!\[[^\]]*\]\([^\s)]+\)\s*)+$/;
const IMAGE_ALL_RE = /!\[([^\]]*)\]\(([^\s)]+)\)/g;

/**
 * Two or more remote photos with nothing else on their lines (a search
 * result's worth of pictures, one per line or side by side) become a gallery
 * of tiles that share one viewer, instead of a tall stack of full-width cards.
 */
function remoteGallery(lines: string[]): Array<{ url: string; alt: string }> | null {
  if (!lines.every((l) => IMAGE_ONLY_RE.test(l))) return null;
  const images: Array<{ url: string; alt: string }> = [];
  for (const l of lines) {
    for (const m of l.matchAll(IMAGE_ALL_RE)) {
      const url = remoteImageUrl(m[2]);
      if (!url) return null;
      images.push({ url, alt: m[1] });
    }
  }
  return images.length >= 2 ? images : null;
}

/**
 * Markdown is untrusted here - it arrives from model output, and from files and
 * PR bodies the agent read. Every caller happens to pass an http(s) URL today,
 * but the guard lives on the sink so a new caller can't turn a link target into
 * `javascript:`/`data:` script execution inside the renderer.
 */
export function safeHref(href: string): string | null {
  try {
    const url = new URL(href, 'about:blank');
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return null;
    return href.replace(/[<>"'`]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch {
    return null;
  }
}

export function linkContextActions(href: string): Array<{ label: string; run: () => void }> {
  const safe = safeHref(href);
  if (!safe) return [];
  const actions = [{ label: tx('Open in external browser'), run: () => { void window.nekko.openPath(safe); } }];
  if (/^https?:\/\//i.test(safe)) {
    actions.push({ label: tx('Open in in-app browser'), run: () => { useStore.getState().openBrowserPane(safe); } });
  }
  actions.push({ label: tx('Copy link'), run: () => { void navigator.clipboard.writeText(safe); } });
  return actions;
}

/** Draws `node` under the paragraph or list item `el` is in, so a player never splits its sentence. */
function afterBlock(el: HTMLElement | null, node: React.ReactNode): React.ReactNode {
  const block = el?.closest('p, li, blockquote, td');
  return block ? createPortal(node, block) : node;
}

function Link({ href, doc, children }: { href: string; doc?: boolean; children: React.ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState(false);
  const chip = React.useRef<HTMLSpanElement>(null);
  const safe = safeHref(href);
  if (!safe) return <span className="wrap-break-word text-ink-soft" title={href}>{children}</span>;
  const web = /^https?:\/\//i.test(safe);
  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  const menuNode = menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
    {linkContextActions(safe).map((action) => <ContextAction key={action.label} onClick={() => { setMenu(null); action.run(); }}>{action.label}</ContextAction>)}
  </ContextMenu>;
  // A PR or issue reads as its live state, so it needs no site preview.
  if (web && !doc && isPrUrl(safe)) return <><PrLinkChip href={safe} label={children === href ? undefined : children} onContextMenu={openMenu} />{menuNode}</>;
  if (web && !doc && isIssueUrl(safe)) return <><IssueLinkChip href={safe} label={children === href ? undefined : children} onContextMenu={openMenu} />{menuNode}</>;
  if (!web || doc) return <>
    <a href={safe} target="_blank" rel="noreferrer" className="wrap-break-word cursor-pointer underline text-accent" onContextMenu={openMenu}>{children}</a>
    {menuNode}
  </>;

  // The default card uses only text already in the reply or its URL. The
  // live frame (and its network request) still requires an explicit click.
  const host = new URL(safe).host;
  const displayHost = host.replace(/^www\./, '');
  const showHost = children !== href && children !== host && children !== displayHost;
  const video = videoEmbed(safe);
  const previewLabel = video ? (preview ? tx('Close video') : tx('Play here. This contacts {service}.', { service: video.service }))
    : `${preview ? 'Close' : 'Show'} live preview of ${safe}`;
  return (
    <>
      <span ref={chip} className="md-link-card" onContextMenu={openMenu}>
        <a href={safe} target="_blank" rel="noreferrer" title={safe} className="cursor-pointer" dir="auto">
          <span className="min-w-0 truncate">{children}</span>
          {showHost && <bdi className="md-link-card-host">{displayHost}</bdi>}
        </a>
        <button type="button" aria-expanded={preview} aria-label={previewLabel} title={previewLabel} onClick={() => setPreview(!preview)}>
          {video ? <GfPlayCircleIcon className="h-4 w-4" /> : <GfGlobeIcon className="h-4 w-4" />}
        </button>
      </span>
      {preview && video && afterBlock(chip.current, <VideoEmbedPlayer embed={video} href={safe} title={typeof children === 'string' && children !== href ? children : tx('{service} video', { service: video.service })} onClose={() => setPreview(false)} />)}
      {preview && !video && <span className="my-2 block overflow-hidden rounded-lg border border-line" style={{ background: 'var(--surface-2)' }}>
        <span className="flex items-center justify-between gap-2 border-b border-line px-2 py-1 text-xs text-ink-soft">
          <span className="min-w-0 truncate">Live site · {host}</span>
          <button type="button" className="shrink-0 underline hover:text-ink" onClick={() => useStore.getState().openBrowserPane(safe)}>Open in browser pane</button>
        </span>
        <iframe src={safe} title={`Preview of ${safe}`} className="block h-64 w-full bg-white" sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />
        <span className="block px-2 py-1 text-2xs text-ink-faint">Some sites block embedded previews. Open in browser pane if this stays blank.</span>
      </span>}
      {menuNode}
    </>
  );
}
