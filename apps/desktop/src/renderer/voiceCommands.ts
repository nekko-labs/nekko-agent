import type { View } from './store.js';
import type { GoTarget } from './displays.js';
import { VOICE_LIMITS, type InterpretLanguage, type VoiceCommand } from '@nekko-agent/shared';

/**
 * A change to what is already in the message box: the last words or sentence, one phrase for another
 * (`to` empty removes it), or the last such change taken back. `text` is what was said: a phrase the
 * box does not hold is typed, never dropped.
 */
export type VoiceEdit = { op: 'delete'; unit: 'word' | 'sentence'; n: number } | { op: 'replace'; from: string; to: string; text: string } | { op: 'restore' };

export type VoiceIntent = ({ kind: 'edit' } & VoiceEdit) | { kind: 'dictation'; text: string } | { kind: 'new-session' } | { kind: 'archive-session' } | { kind: 'navigate'; view: View } | { kind: 'go'; target: GoTarget } | { kind: 'erase' } | { kind: 'clear' } | { kind: 'send' } | { kind: 'status' } | { kind: 'ship' } | { kind: 'open-chat'; query: string; text: string } | { kind: 'pick'; n: 1 | 2 | 3 } | { kind: 'yes' } | { kind: 'no' } | { kind: 'unknown'; text: string }
  /** Save a command: `say` is its phrase and `text` what it sends, when they were said along with it. */
  | { kind: 'add-command'; say?: string; text?: string }
  /** A command the user saved. */
  | { kind: 'custom'; id: string }
  /** Translate this chat from now on; without `from`, from the language the user speaks. */
  | { kind: 'translate'; from?: InterpretLanguage; to: InterpretLanguage } | { kind: 'stop-translating' };

/** Only an explicit leading address can turn dictation into an app action. `commands` are the ones the user saved. */
export function parseVoiceIntent(text: string, commands: readonly VoiceCommand[] = []): VoiceIntent {
  const trimmed = text.trim();
  // Recognizers spell the wake word as they hear it: Nekko, Neko, Neco, Necko, Necco.
  const address = /^ne[ck][ck]?o\b[\s,:.!?-]*/i.exec(trimmed);
  if (!address) return { kind: 'dictation', text: trimmed };
  const spoken = trimmed.slice(address[0].length).replace(/[.!?]+$/, '').trim();
  const command = trimmed.slice(address[0].length).toLowerCase().replace(/\u2019/g, "'").replace(/[.!?]+$/, '').trim();
  if (/^(?:(?:create|start|open)(?: a)? new (?:session|chat|agent)|new (?:agent )?(?:session|chat|agent)|let's (?:make|start|create) a new (?:change|session|chat|task))$/.test(command)) return { kind: 'new-session' };
  if (/^(?:complete|finish|archive) (?:this|the current) (?:session|chat|agent)$/.test(command)) return { kind: 'archive-session' };
  if (/^(?:erase|scratch|cancel|undo) that$/.test(command)) return { kind: 'erase' };
  const edit = parseEdit(spoken, trimmed);
  if (edit) return { kind: 'edit', ...edit };
  const add = parseAdd(spoken);
  if (add) return add;
  const translate = parseTranslate(command);
  if (translate) return translate;
  if (/^clear(?: everything| all| it)?$/.test(command)) return { kind: 'clear' };
  if (/^send(?: it| that)?$/.test(command)) return { kind: 'send' };
  if (/^ship(?: it| that)?$/.test(command)) return { kind: 'ship' };
  if (/^(?:status|how(?:'s| is) it going|what's the status)$/.test(command)) return { kind: 'status' };
  if (/^(?:yes|yeah|yep|confirm|do it)$/.test(command)) return { kind: 'yes' };
  if (/^(?:no|nope|cancel|never ?mind)$/.test(command)) return { kind: 'no' };
  const pick = /^(?:the )?(first|second|third|one|two|three|1|2|3)(?: one)?$/.exec(command);
  if (pick) return { kind: 'pick', n: PICKS[pick[1]] };
  const go = parseGo(command);
  if (go) return { kind: 'go', target: go };
  const target = command.replace(/^(?:go to|open|show|switch to) (?:the )?/, '').replace(/ (?:tab|page)$/, '');
  if (target !== command && VIEWS[target]) return { kind: 'navigate', view: VIEWS[target] };
  // Everything built in wins over a saved command, except the loosest one below: any words after "open".
  const custom = commands.find((c) => phraseKey(c.say) === phraseKey(command));
  if (custom) return { kind: 'custom', id: custom.id };
  // Views and desktop/screen words keep winning; whatever else follows "open" or "switch to" names a chat.
  const chat = /^open the (?:other )?one (?:about|related to|on) (.+)$/.exec(command) ?? /^(?:switch to|open) (.+)$/.exec(command);
  const query = chat?.[1].replace(/^(?:the|a) /, '');
  if (query && !VIEWS[query.replace(/ (?:tab|page)$/, '')] && !/^(?:desktop|space|screen|monitor|display)/.test(query)) return { kind: 'open-chat', query, text: trimmed };
  return { kind: 'unknown', text: trimmed };
}

/** A phrase as commands are compared: lowercase words, however the recognizer punctuated them. */
const phraseKey = (s: string) => s.toLowerCase().replace(/[\u2019']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** "add a new command for this", "add a command called standup that says post the standup", "save this as a command". */
function parseAdd(spoken: string): VoiceIntent | null {
  const s = spoken.replace(/,/g, '');
  const m = /^(?:add|create|make|save)(?: me)?(?: an?| the)?(?: new)?(?: voice)? command(?:(?: for)? (?:this|that|it))?(?: (?:called|named) (.+?)(?: (?:that|which) (?:says?|sends?) (.+))?)?$/i.exec(s)
    ?? /^save (?:this|that|it) as (?:an? )?(?:new )?(?:voice )?command(?: (?:called|named) (.+))?$/i.exec(s);
  if (!m) return null;
  return { kind: 'add-command', ...(m[1] ? { say: m[1].trim() } : {}), ...(m[2] ? { text: m[2].trim() } : {}) };
}

/**
 * What the user said for a new command, as it is saved; null when it cannot be one: empty, too long,
 * or words "Nekko, ..." already does something with (a chat to open is not: a saved phrase wins over that).
 */
export function commandPhrase(said: string): string | null {
  const say = said.trim().replace(/^ne[ck][ck]?o\b/i, '').replace(/\u2019/g, "'").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/\s+/g, ' ').toLowerCase();
  if (!say || [...say].length > VOICE_LIMITS.say) return null;
  const taken = parseVoiceIntent(`Nekko ${say}`).kind;
  return taken === 'unknown' || taken === 'open-chat' ? say : null;
}

const LANGUAGE_NAMES: Record<string, InterpretLanguage> = { english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', dutch: 'nl', polish: 'pl', russian: 'ru', turkish: 'tr', arabic: 'ar', hindi: 'hi', chinese: 'zh', mandarin: 'zh', japanese: 'ja', korean: 'ko' };

/** "translate Japanese to English", "start translating between English and Spanish", "translate to French", "stop translating". */
function parseTranslate(command: string): VoiceIntent | null {
  if (/^stop (?:the )?(?:translating|interpreting|translation)$/.test(command)) return { kind: 'stop-translating' };
  const m = /^(?:start )?(?:translat(?:e|ing)|interpret(?:ing)?)(?: (?:this|everything|for us))?(?:(?: between| from)? (\w+) (?:and|to|into))? (?:(?:in)?to )?(\w+)$/.exec(command);
  if (!m) return null;
  const [from, to] = [m[1] && LANGUAGE_NAMES[m[1]], LANGUAGE_NAMES[m[2]]];
  if (!to || (m[1] && !from) || from === to) return null;
  return { kind: 'translate', ...(from ? { from } : {}), to };
}

const VIEWS: Record<string, View> = { 'agent board': 'command', 'command center': 'command', agents: 'command', models: 'models', 'model providers': 'models', 'model server': 'modelserver', settings: 'settings', connectors: 'connectors', plugins: 'plugins', git: 'git', 'pull requests': 'git', memory: 'memory', skills: 'skills', training: 'training', workflows: 'workflows', automations: 'workflows', 'scheduled tasks': 'workflows', design: 'design', library: 'artifacts', artifacts: 'artifacts' };

const PICKS: Record<string, 1 | 2 | 3> = { first: 1, one: 1, 1: 1, second: 2, two: 2, 2: 2, third: 3, three: 3, 3: 3 };

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

/** The most words one "delete the last N words" takes. */
const MOST_WORDS = 50;

/** "delete the last two words", "backspace", "change Tuesday to Friday", "delete the word really", "put it back". */
function parseEdit(spoken: string, text: string): VoiceEdit | null {
  if (/^backspace$/i.test(spoken)) return { op: 'delete', unit: 'word', n: 1 };
  if (/^(?:put (?:it|that) back|undo the (?:change|delete))$/i.test(spoken)) return { op: 'restore' };
  const tail = /^(?:delete|remove|erase) (?:the )?(?:last|previous) (?:(\w+) )?(word|sentence)s?$/i.exec(spoken);
  if (tail) {
    const said = tail[1]?.toLowerCase();
    const n = !said ? 1 : /^\d+$/.test(said) ? Number(said) : NUMBER_WORDS[said];
    return n && n <= MOST_WORDS ? { op: 'delete', unit: tail[2].toLowerCase() as 'word' | 'sentence', n } : null;
  }
  const change = /^(?:change (.+?) to|replace (.+?) with) (.+)$/i.exec(spoken);
  if (change) return { op: 'replace', from: change[1] ?? change[2], to: change[3], text };
  const word = /^(?:delete|remove|erase) the words? (.+)$/i.exec(spoken);
  return word ? { op: 'replace', from: word[1], to: '', text } : null;
}

/** The draft after `edit`, or null when there is nothing to change (`restore` belongs to whoever holds the draft). */
export function applyVoiceEdit(draft: string, edit: VoiceEdit): string | null {
  if (edit.op === 'restore') return null;
  if (edit.op === 'delete') {
    let kept = draft.trimEnd();
    if (!kept) return null;
    for (let i = 0; i < edit.n && kept; i++) {
      const from = edit.unit === 'word' ? kept.search(/\S+$/) : [...kept.matchAll(/(?<=[.!?])\s+|\n+/g)].at(-1)?.index ?? 0;
      kept = kept.slice(0, from).trimEnd();
    }
    return kept;
  }
  // The last place it was said: what someone corrects is usually what they just dictated.
  const phrase = edit.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = [...draft.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, 'giu'))].at(-1);
  if (!at) return null;
  const [before, after] = [draft.slice(0, at.index), draft.slice(at.index + at[0].length)];
  if (!edit.to) return /\s$/.test(before) || !before ? before + after.trimStart() : before + after;
  const capital = /^\p{Lu}/u.test(at[0]);
  return before + (capital ? edit.to[0].toUpperCase() + edit.to.slice(1) : edit.to) + after;
}

/**
 * "switch to desktop 2", "go to screen two", "next desktop", "previous space".
 * Desktops are macOS Spaces; screens are monitors. Recognizers hear "two" as "to".
 */
function parseGo(command: string): GoTarget | null {
  const step = /^(?:go to |switch to |move to )?(?:the )?(next|previous|last) (?:desktop|space)$/.exec(command);
  if (step) return { kind: 'desktop', step: step[1] === 'next' ? 1 : -1 };
  const to = /^(?:go to|switch(?: to)?|move to|show) (?:the )?(desktop|space|screen|monitor|display) (\w+)$/.exec(command);
  if (!to) return null;
  const n = /^\d+$/.test(to[2]) ? Number(to[2]) : NUMBER_WORDS[to[2]];
  if (!n || n > 16) return null;
  return /desktop|space/.test(to[1]) ? { kind: 'desktop', n } : { kind: 'screen', n };
}

const WAKE_ONLY = /^ne[ck][ck]?o\b[\s,:.!?-]*$/i;

/** The name is in no recognizer's vocabulary: Apple's writes "Neco", even with "Nekko" given as a contextual string. */
export const spellNekko = (text: string): string => text.replace(/\bne[ck][ck]?o\b/gi, 'Nekko');

/** Splits a transcript at sentence ends and parses each piece; adjacent dictation pieces rejoin. */
export function splitVoiceSegments(text: string, commands: readonly VoiceCommand[] = []): VoiceIntent[] {
  const out: VoiceIntent[] = [];
  const pieces = text.split(/(?<=[.!?])\s+/).filter(p => p.trim());
  for (let i = 0; i < pieces.length; i++) {
    // Recognizers punctuate a pause after the wake word ("Nekko. Send it."): it still addresses the next sentence.
    const piece = WAKE_ONLY.test(pieces[i].trim()) && i + 1 < pieces.length ? `${pieces[i]} ${pieces[++i]}` : pieces[i];
    const intent = parseVoiceIntent(piece, commands);
    const last = out[out.length - 1];
    if (intent.kind === 'dictation' && last?.kind === 'dictation') last.text += ` ${intent.text}`;
    else out.push(intent);
  }
  return out;
}

/**
 * A wake word said alone at the end of a segment ("Nekko." then a pause cuts it):
 * `wake` is carried to the next segment, `rest` is applied now.
 */
export function splitWakeTail(text: string): { rest: string; wake: string } {
  const tail = /(?:^|(?<=[.!?])\s+)(ne[ck][ck]?o\b[\s,:.!?-]*)$/i.exec(text.trim());
  return tail ? { rest: text.trim().slice(0, tail.index).trim(), wake: tail[1].trim() } : { rest: text.trim(), wake: '' };
}
