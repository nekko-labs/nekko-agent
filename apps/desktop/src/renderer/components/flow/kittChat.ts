import type { AgentEvent, AutomationAnswer } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { initialChatBrain } from '../ChatPane.settings.js';
import { appName, KINDS, STATES, type FlowItem, type Names, type Tags } from './flowModel.js';
import { DRAFT_KEY, useFlowScope } from './flowScope.js';

/*
 * A message in Kitt's box that is more than "show me": it goes to a real chat,
 * with what is tagged on the map, and the reply and any draft come back to the
 * map. The chat stays in the list, so the talk can go on there. Kitt's own
 * voice and memory replace this file when they land (#4834); the join is `flowScope`.
 */

/** What the person had tagged or open, in words, before what they said. */
export function withScope(text: string, tags: Tags, item: FlowItem | undefined, step: string | undefined, names: Names): string {
  if (item) {
    const about = step ? tx('About my automation "{name}" ({id}), at "{step}":', { name: item.title, id: item.id, step }) : tx('About my automation "{name}" ({id}):', { name: item.title, id: item.id });
    return `${about}\n\n${text}`;
  }
  const picked = [
    names.people.find((p) => p.id === tags.person)?.name, names.computers.find((c) => c.id === tags.computer)?.name,
    tags.app && appName(tags.app), tags.kind && tx(KINDS[tags.kind]), tags.state && tx(STATES[tags.state]),
  ].filter(Boolean);
  return picked.length ? `${tx('Looking at {what} on my automations map:', { what: picked.join(', ') })}\n\n${text}` : text;
}

/** One chat for each thing talked about, so a second message about it carries on. */
const chats = new Map<string, string>();
let stop: (() => void) | null = null;

/** The reply so far: what was said since the last tool, without the markdown marks a short bubble has no use for. */
const plain = (s: string) => s.replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, '').trim();

export async function askAgent(text: string, names: Names): Promise<void> {
  const scope = useFlowScope.getState(), item = names.items.find((i) => i.key === scope.open), at = scope.step ?? undefined;
  const step = item?.stops.find((s) => s.key === at)?.name;
  const topic = scope.open ?? scope.page;
  let place = scope.open ?? 'map';
  // Only what is being looked at now may change the bubble: the person may have gone elsewhere since.
  const still = () => { const s = useFlowScope.getState(); return s.page === scope.page && (s.open ?? 'map') === place; };
  const say: typeof scope.say = (saying) => { if (still()) useFlowScope.getState().say(saying && { ...saying, at }); };
  stop?.();
  say({ text: '', busy: true });
  try {
    if (!useStore.getState().providers.length) await useStore.getState().refreshProviders();
    const { providerId, modelId } = initialChatBrain(null, useStore.getState());
    if (!providerId || !modelId) { say({ text: tx('Choose a model first, then I can change automations for you.') }); return; }
    let id = scope.draft?.sessionId ?? chats.get(topic);
    // It may have been deleted since.
    if (id && !(await window.nekko.getSession(id).catch(() => null))) id = undefined;
    if (!id) {
      id = (await window.nekko.createSession()).id;
      chats.set(topic, id);
      await window.nekko.setSessionOptions(id, { title: item ? item.title : tx('Automations'), mode: 'ask', orchestrate: false }, { chatOnly: true });
    }
    const chat = id;
    let words = '', drafted = false;
    const off = window.nekko.onAgentEvent((e: AgentEvent) => {
      if (!('sessionId' in e) || e.sessionId !== chat) return;
      if (e.type === 'text') { words += e.delta; say({ text: plain(words), busy: true, chat }); }
      else if (e.type === 'tool_call') words = '';
      else if (e.type === 'tool_result' && e.result.automation) {
        const proposal = e.result.automation, now = names.items.find((i) => i.workflow && proposal.kind === 'change' && i.id === proposal.workflowId);
        if (!still()) return;
        drafted = true;
        place = now?.key ?? DRAFT_KEY;
        useFlowScope.getState().propose({ proposal, callId: e.result.toolCallId, sessionId: chat, before: now?.workflow }, place);
      } else if (e.type === 'question' || e.type === 'tool_approval_required' || e.type === 'secret_request') say({ text: plain(words) || tx('I need an answer from you in the chat.'), chat, asks: true });
      else if (e.type === 'error') { stop?.(); say({ text: e.message, chat }); }
      else if (e.type === 'done') {
        stop?.();
        const s = useFlowScope.getState();
        if (drafted) { if (still()) s.say({ text: plain(words), chat }); } else say({ text: plain(words) || tx('Done.'), chat });
        void useStore.getState().refreshSessions();
      }
    });
    stop = () => { off(); stop = null; };
    await window.nekko.sendChat({ sessionId: chat, providerId, modelId, text: withScope(text, scope.tags, item, step, names) });
  } catch (e) {
    stop?.();
    say({ text: (e as Error).message });
  }
}

/** Note the person's answer on the chat the draft came from, so its own copy says the same. */
export async function noteAnswer(sessionId: string, callId: string, answer: AutomationAnswer): Promise<void> {
  const had = (await window.nekko.getSession(sessionId))?.automationAnswers;
  await window.nekko.setSessionOptions(sessionId, { automationAnswers: { ...had, [callId]: answer } }, { chatOnly: true });
}

export const forgetChats = () => { stop?.(); chats.clear(); };
