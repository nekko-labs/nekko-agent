import { useEffect, useId, useState, type FormEvent } from 'react';
import { VOICE_LIMITS, type LearnedWord, type VoiceSettings, type VoiceWord } from '@nekko-agent/shared';
import { SettingsLabel } from './SettingsSection.js';

/** How many picked-up names show before "Show all". */
const FEW = 6;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** One line, trimmed, cut to what the settings keep. */
const tidy = (s: string) => [...s.replace(/\s+/g, ' ').trim()].slice(0, VOICE_LIMITS.word).join('').trim();

export const addWord = (words: VoiceWord[], text: string): VoiceWord[] => {
  const word = tidy(text);
  return !word || words.length >= VOICE_LIMITS.words || words.some((w) => same(w.text, word)) ? words : [{ text: word }, ...words];
};
/** "get sue, gets you" as the list a word keeps. */
export const heardList = (typed: string): string[] => [...new Set(typed.split(',').map(tidy).filter(Boolean))].slice(0, VOICE_LIMITS.heard);

/** Settings > Dictation > Words: names speech should spell the user's way, and the ones picked up for them. */
export function VoiceWords({ voice, update }: { voice: VoiceSettings; update(patch: VoiceSettings): Promise<void> }) {
  const [typed, setTyped] = useState('');
  const [learned, setLearned] = useState<LearnedWord[]>([]);
  const [all, setAll] = useState(false);
  const field = useId();
  const words = voice.words ?? [];
  const ignored = voice.ignoredWords ?? [];
  useEffect(() => {
    let live = true;
    // An older computer has no picked-up names; the user's own list still works.
    window.nekko.voiceWords?.().then((r) => { if (live) setLearned(r?.learned ?? []); }, () => {});
    return () => { live = false; };
  }, []);
  const offered = learned.filter((l) => !words.some((w) => same(w.text, l.text)) && !ignored.some((i) => same(i, l.text)));
  const full = words.length >= VOICE_LIMITS.words;
  const add = (e: FormEvent) => {
    e.preventDefault();
    const next = addWord(words, typed);
    setTyped('');
    if (next !== words) void update({ words: next });
  };
  const setHeard = (word: VoiceWord, value: string) => {
    const heard = heardList(value);
    if (heard.join() === (word.heard ?? []).join()) return;
    void update({ words: words.map((w) => (w === word ? { text: w.text, ...(heard.length ? { heard } : {}) } : w)) });
  };
  return <>
    <SettingsLabel>Words</SettingsLabel>
    <label htmlFor={field} className="text-xs text-ink-faint">Names and terms to spell your way, like a project or a teammate.</label>
    <form className="mt-(--q-inline) flex items-center gap-2" onSubmit={add}>
      <input id={field} className="quiet-field max-w-[320px]" value={typed} maxLength={VOICE_LIMITS.word} disabled={full} placeholder={full ? 'The list is full' : 'Add a word'} onChange={(e) => setTyped(e.target.value)} />
      <button className="btn btn-ghost py-1 text-xs" disabled={!typed.trim() || full}>Add</button>
    </form>
    {words.length > 0 && <ul className="-mx-2 mt-(--q-inline)" aria-label="Your words">
      {words.map((w) => <li key={w.text} className="quiet-row min-h-(--q-row) flex-wrap gap-2 px-2!" data-quiet-row>
        <span className="min-w-32 flex-1 truncate text-sm font-medium">{w.text}</span>
        <label className="flex items-center gap-2 text-xs text-ink-faint"><span className="shrink-0">Also heard as</span>
          <input key={(w.heard ?? []).join()} className="quiet-field max-w-[200px] py-1.5 text-xs" aria-label={`${w.text}: also heard as`} defaultValue={(w.heard ?? []).join(', ')} onBlur={(e) => setHeard(w, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
        <button className="btn btn-ghost quiet-row-action py-1 text-xs text-danger-text" aria-label={`Remove ${w.text}`} onClick={() => void update({ words: words.filter((o) => o !== w) })}>Remove</button>
      </li>)}
    </ul>}
    {offered.length > 0 && <>
      <SettingsLabel>Picked up from your projects and chats</SettingsLabel>
      <p className="text-xs text-ink-faint">Already used as hints. Keep one to correct it every time, or ignore it.</p>
      <ul className="-mx-2 mt-(--q-inline)" aria-label="Picked-up words">
        {(all ? offered : offered.slice(0, FEW)).map((l) => <li key={l.text} className="quiet-row min-h-(--q-row) gap-2 px-2!" data-quiet-row>
          <span className="min-w-0 flex-1 truncate text-sm">{l.text}<span className="ml-2 text-xs text-ink-faint">{l.from === 'project' ? 'Project' : `In ${l.chats} chats`}</span></span>
          <button className="btn btn-ghost py-1 text-xs" aria-label={`Keep ${l.text}`} disabled={full} onClick={() => void update({ words: addWord(words, l.text) })}>Keep</button>
          <button className="btn btn-ghost py-1 text-xs" aria-label={`Ignore ${l.text}`} onClick={() => void update({ ignoredWords: [...ignored, l.text].slice(-VOICE_LIMITS.ignoredWords) })}>Ignore</button>
        </li>)}
      </ul>
      {!all && offered.length > FEW && <button className="btn btn-ghost mt-(--q-inline) py-1 text-xs" onClick={() => setAll(true)}>Show all {offered.length}</button>}
    </>}
  </>;
}
