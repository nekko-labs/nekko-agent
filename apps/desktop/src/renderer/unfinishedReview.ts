import { OTHER_CHATS_MARK, type Session, type SessionSummary, type SkillDef } from '@nekko-agent/shared';
import { needsYou, unfinishedWork, type ReviewChat } from './nextUp.js';
import { useStore } from './store.js';

/**
 * What `/unfinished` sends besides its own text: the unfinished chats, as
 * facts. It goes in the message, not through a tool, so a Claude Code or Codex
 * chat can use it too (they don't get `search_chats` and `read_chat`).
 */

/** About 6,000 tokens, the same cap as What I did's digest. */
export const UNFINISHED_LIST_CAP = 24_000;
const ASK_CAP = 200;

const line = (text: string | undefined, max: number) => {
  const folded = (text ?? '').replace(/\s+/g, ' ').trim();
  return folded.length > max ? `${folded.slice(0, max).trimEnd()}…` : folded;
};

function block(chat: ReviewChat, s: SessionSummary): string {
  const rows = [
    `### ${line(chat.title, 120)}`,
    `id: ${s.id} · updated ${new Date(s.updatedAt).toISOString().slice(0, 10)} · ${chat.why}`,
  ];
  const ask = line(s.firstUserText, ASK_CAP);
  if (ask) rows.push(`Asked: ${ask}`);
  if (chat.steps.length) rows.push(`Open: ${chat.steps.map((t) => line(t, 120)).join('; ')}`);
  if (chat.suggestions.length) rows.push(`Suggested: ${chat.suggestions.map((t) => line(t, 120)).join('; ')}`);
  const reply = line(s.lastReplyText, 200);
  if (reply) rows.push(`Latest reply: ${reply}`);
  // The newest are last; an old chat can name dozens.
  if (s.prUrls?.length) rows.push(`Pull requests: ${s.prUrls.slice(-5).join(', ')}`);
  return rows.join('\n');
}

/** The list: unfinished work first, then chats that only suggest something, newest first in each. */
export function unfinishedList(rows: ReviewChat[], sessions: SessionSummary[]): string {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const open = rows.filter((c) => c.stopped || c.steps.length);
  const ordered = [...open, ...rows.filter((c) => !open.includes(c))];
  if (!ordered.length) return 'Nekko found no unfinished chats. Say so, and stop.';
  const blocks: string[] = [];
  let used = 0;
  for (const chat of ordered) {
    const s = byId.get(chat.sessionId);
    if (!s) continue;
    const text = block(chat, s);
    if (used + text.length > UNFINISHED_LIST_CAP) break;
    used += text.length + 2;
    blocks.push(text);
  }
  const left = ordered.length - blocks.length;
  return [
    `## Unfinished chats (${ordered.length})`, OTHER_CHATS_MARK, ...blocks,
    ...(left ? [`${left} older ${left === 1 ? 'chat is' : 'chats are'} not shown, to keep this short.`] : []),
  ].join('\n\n');
}

/** Whether `/unfinished` is attached. By id: an installed skill may share the name. */
export const hasUnfinished = (skills: readonly SkillDef[]) => skills.some((s) => s.id === 'unfinished');

/** Never queued: the list would be kept as text, and go out even if Read other chats was turned off meanwhile. */
export const UNFINISHED_BUSY = 'This agent is busy. Send /unfinished when it finishes, or start it in a new agent.';
/** Fleet takes the typed words only, so the command would be lost. */
export const UNFINISHED_ON_FLEET = 'Fleet can’t run /unfinished yet. Choose a computer under Run on, then send it again.';

type Reader = Pick<Session, 'id' | 'incognito' | 'readOtherChats' | 'executionMode'>;

/** The prompt's skills, with the list added to `/unfinished` as it is sent (never when queued). Others pass through untouched. */
export async function withUnfinishedChats(skills: SkillDef[], chat: Reader | null | undefined): Promise<SkillDef[]> {
  const at = skills.findIndex((s) => s.id === 'unfinished');
  if (at < 0) return skills;
  let list: string;
  if (!chat || chat.incognito || chat.readOtherChats === false || chat.executionMode === 'sandbox') {
    list = 'This chat may not read my other chats, so there is no list. Tell me to run /unfinished in a chat with Read other chats on, and stop.';
  } else {
    const [pending, running] = await Promise.all([window.nekko.pendingInput().catch(() => ({})), window.nekko.runningSessions().catch(() => [])]);
    const sessions = useStore.getState().sessions.filter((s) => s.id !== chat.id && !s.incognito && !s.trainingRunId && !s.workflowRunId);
    list = unfinishedList(unfinishedWork(sessions, new Set(running), needsYou(pending, sessions)), sessions);
  }
  return skills.map((s, i) => (i === at ? { ...s, template: `${s.template}\n\n${list}` } : s));
}
