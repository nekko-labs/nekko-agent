import type { ChatMessage, ToolCall } from './chat.js';

/**
 * The pages a reply drew on (#4677): every page a turn fetched, and every
 * result its web searches returned, in the order they came in. Shown as a
 * numbered Sources row under the turn's reply. A port lives in the iPhone app
 * (NekkoProtocol/ReplySources.swift); keep the two in step.
 */
export interface ReplySource {
  url: string;
  /** The page title, when the search result gave one. */
  title?: string;
  /** The host without `www.`, as the pill shows it. */
  host: string;
}

/** Tools whose calls or results name web pages. `fetch_url` is Nekko's (and Claude Code's WebFetch); `web_search` is Claude Code's WebSearch. */
export const FETCH_TOOLS = new Set(['fetch_url', 'web_fetch']);
export const SEARCH_TOOLS = new Set(['web_search']);
export const isSourceTool = (name: string) => FETCH_TOOLS.has(name) || SEARCH_TOOLS.has(name);

function source(raw: string, title?: string): ReplySource | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.hash = '';
  const clean = title?.replace(/\s+/g, ' ').trim();
  return { url: url.toString(), host: url.hostname.replace(/^www\./, ''), ...(clean ? { title: clean } : {}) };
}

/** The pages one tool call names: a fetch's URL, or a search's results. */
export function sourcesOf(call: Pick<ToolCall, 'name' | 'input'>, output?: string): ReplySource[] {
  if (FETCH_TOOLS.has(call.name)) {
    const url = typeof call.input?.url === 'string' ? source(call.input.url) : null;
    return url ? [url] : [];
  }
  if (!SEARCH_TOOLS.has(call.name) || !output) return [];
  // Claude Code's WebSearch: `Links: [{"title":"…","url":"…"}, …]` on one line.
  // Plain index scans, not regexes: the output is untrusted and may be huge.
  const at = output.indexOf('Links:');
  if (at >= 0) {
    const open = output.indexOf('[', at);
    const end = output.indexOf('\n', at);
    const line = output.slice(open, end < 0 ? undefined : end).trimEnd();
    if (open >= 0 && (end < 0 || open < end) && line.endsWith(']')) {
      try {
        const list = JSON.parse(line) as Array<{ title?: unknown; url?: unknown }>;
        const found = list.flatMap((l) => (typeof l?.url === 'string' ? [source(l.url, typeof l.title === 'string' ? l.title : undefined)] : []));
        if (found.some(Boolean)) return found.filter((s): s is ReplySource => !!s);
      } catch { /* fall through to links in the text */ }
    }
  }
  const out: ReplySource[] = [];
  for (const m of output.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
    let url = m[0];
    while (url && '.,;:!?'.includes(url[url.length - 1])) url = url.slice(0, -1);
    // A markdown link `[title](url)`: the title sits just before `](`.
    const start = m.index ?? 0;
    let title: string | undefined;
    if (output.slice(start - 2, start) === '](') {
      const opened = output.lastIndexOf('[', start - 3);
      const text = opened >= 0 ? output.slice(opened + 1, start - 2) : '';
      if (opened >= 0 && start - 3 - opened <= 200 && !text.includes('\n') && !text.includes(']')) title = text;
    }
    const s = source(url, title);
    if (s) out.push(s);
  }
  return out;
}

/** Add `more` to `list`, skipping pages already in it (a later title fills a missing one). */
export function mergeSources(list: readonly ReplySource[], more: readonly ReplySource[]): ReplySource[] {
  if (!more.length) return list as ReplySource[];
  const out = [...list];
  for (const s of more) {
    const at = out.findIndex((o) => o.url === s.url);
    if (at < 0) out.push(s);
    else if (!out[at].title && s.title) out[at] = { ...out[at], title: s.title };
  }
  return out;
}

/**
 * Each turn's sources, keyed by the id of the turn's reply: its last
 * assistant message with text. A turn runs from one user message to the next.
 */
export function sourcesByReply(messages: readonly ChatMessage[]): Map<string, ReplySource[]> {
  const byReply = new Map<string, ReplySource[]>();
  let sources: ReplySource[] = [];
  let reply: string | undefined;
  const calls = new Map<string, ToolCall>();
  const close = () => {
    if (reply && sources.length) byReply.set(reply, sources);
    sources = [];
    reply = undefined;
  };
  for (const m of messages) {
    if (m.role === 'user') { close(); continue; }
    if (m.role === 'assistant') {
      for (const call of m.toolCalls ?? []) {
        if (!isSourceTool(call.name)) continue;
        calls.set(call.id, call);
        sources = mergeSources(sources, sourcesOf(call));
      }
      if (m.content?.trim()) reply = m.id;
      continue;
    }
    const result = m.toolResult;
    const call = result && calls.get(result.toolCallId);
    if (call && !result.isError) sources = mergeSources(sources, sourcesOf(call, result.output));
  }
  close();
  return byReply;
}
