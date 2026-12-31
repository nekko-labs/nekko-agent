import type { AgentEvent, AutomationAnswer, AutomationProposal, ChatMessage } from '@nekko-agent/shared';
import { claimAgentEvents } from '../../agentSubscription.js';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { initialChatBrain } from '../ChatPane.settings.js';
import { providerConnected } from '../providers/providerSetup.js';
import { appName, KINDS, STATES, type FlowItem, type Names, type Tags } from './flowModel.js';
import { DRAFT_KEY, takenBack, useFlowScope } from './flowScope.js';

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
  // "Ask me before it posts" means nothing in a chat that does not know where it was said.
  return `${picked.length ? tx('Looking at {what} on my automations map:', { what: picked.join(', ') }) : tx('On my automations map:')}\n\n${text}`;
}

/** One chat for each thing talked about, so a second message about it carries on. */
const chats = new Map<string, string>();
let stop: (() => void) | null = null;

/** Agent apps bring their own tools, so their chats cannot draft an automation. */
const OWN_TOOLS = ['claude-code', 'acp-agent'];

/** The model a new chat would open on, or, when that one cannot draft, the first set up here that can. */
async function brain(): Promise<{ providerId: string; modelId: string } | string> {
  const state = useStore.getState(), usual = initialChatBrain(null, state);
  const kind = state.providers.find((p) => p.id === usual.providerId)?.kind;
  if (usual.providerId && usual.modelId && !OWN_TOOLS.includes(kind ?? '')) return { providerId: usual.providerId, modelId: usual.modelId };
  for (const p of state.providers) {
    if (OWN_TOOLS.includes(p.kind) || !providerConnected(p, 'any')) continue;
    const model = (await window.nekko.listModels(p.id).catch(() => []))[0];
    if (model) return { providerId: p.id, modelId: model.id };
  }
  const app = state.providers.find((p) => p.id === usual.providerId && OWN_TOOLS.includes(p.kind));
  return app ? tx('{name} cannot change automations from here yet. Add another model in Models, or use Edit.', { name: app.label }) : tx('Choose a model first, then I can change automations for you.');
}

/** What the chat holds since the person's last message: the answer, and a draft if there is one. */
function answerIn(messages: readonly ChatMessage[]): { text: string; draft?: { proposal: AutomationProposal; callId: string } } {
  const back = [...messages].reverse(), asked = back.findIndex((m) => m.role === 'user');
  const since = asked < 0 ? back : back.slice(0, asked);
  const made = since.find((m) => m.toolResult?.automation)?.toolResult;
  return { text: since.find((m) => m.role === 'assistant' && m.content?.trim())?.content ?? '', ...(made?.automation ? { draft: { proposal: made.automation, callId: made.toolCallId } } : {}) };
}

/** Stop the answer the map is waiting for. */
export async function stopAsking(chat: string): Promise<void> {
  stop?.();
  useFlowScope.getState().say({ text: tx('Stopped.'), chat });
  await window.nekko.abortChat(chat);
}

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
    const model = await brain();
    if (typeof model === 'string') { say({ text: model }); return; }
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
    const drew = (proposal: AutomationProposal, callId: string) => {
      const now = names.items.find((i) => i.workflow && proposal.kind === 'change' && i.id === proposal.workflowId);
      if (drafted || !still()) return;
      drafted = true;
      place = now?.key ?? DRAFT_KEY;
      useFlowScope.getState().propose({ proposal, callId, sessionId: chat, before: now?.workflow }, place);
    };
    say({ text: '', busy: true, chat });
    // A window is sent the words of the chats it shows only, and this one shows no chat.
    const release = claimAgentEvents(chat);
    const off = window.nekko.onAgentEvent((e: AgentEvent) => {
      if (!('sessionId' in e) || e.sessionId !== chat) return;
      if (e.type === 'text') { words += e.delta; say({ text: plain(words), busy: true, chat }); }
      else if (e.type === 'tool_call') { words = ''; say({ text: '', busy: true, chat }); }
      else if (e.type === 'tool_result' && e.result.automation) drew(e.result.automation, e.result.toolCallId);
      else if (e.type === 'question' || e.type === 'tool_approval_required' || e.type === 'secret_request') say({ text: plain(words) || tx('I need an answer from you in the chat.'), chat, asks: true });
      else if (e.type === 'error') { stop?.(); say({ text: e.message, chat }); }
      else if (e.type === 'done') {
        stop?.();
        // The saved chat has the whole answer, also when the first of it came before this window was sent any.
        void window.nekko.getSession(chat).catch(() => null).then((saved) => {
          const had = answerIn(saved?.messages ?? []);
          if (had.draft) drew(had.draft.proposal, had.draft.callId);
          if (still()) useFlowScope.getState().say({ text: plain(had.text || words) || (drafted ? '' : tx('No answer came back. The chat shows what happened.')), chat });
        });
        void useStore.getState().refreshSessions();
      }
    });
    stop = () => { off(); release(); stop = null; };
    await window.nekko.sendChat({ sessionId: chat, ...model, text: withScope(takenBack.delete(chat) ? `${tx('I took back your last change, so leave it out.')}\n${text}` : text, scope.tags, item, step, names) });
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

export const forgetChats = () => { stop?.(); chats.clear(); takenBack.clear(); };
