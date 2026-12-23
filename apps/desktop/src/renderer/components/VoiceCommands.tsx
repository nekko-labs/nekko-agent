import { useId, useState, type FormEvent } from 'react';
import { VOICE_LIMITS, type VoiceCommand, type VoiceSettings } from '@nekko-agent/shared';
import { commandPhrase } from '../voiceCommands.js';
import { SettingsLabel } from './SettingsSection.js';

/** Settings > Dictation > Your commands: "Nekko, <phrase>" sends the saved text to the chat in front. */
export function VoiceCommands({ voice, update }: { voice: VoiceSettings; update(patch: VoiceSettings): Promise<void> }) {
  const [phrase, setPhrase] = useState('');
  const [text, setText] = useState('');
  const [refused, setRefused] = useState('');
  const id = useId();
  const commands = voice.commands ?? [];
  const full = commands.length >= VOICE_LIMITS.commands;
  const add = (e: FormEvent) => {
    e.preventDefault();
    const say = commandPhrase(phrase);
    if (!say) { setRefused(`“${phrase.trim()}” already does something. Pick other words.`); return; }
    const old = commands.find((c) => c.say === say);
    const command: VoiceCommand = { id: old?.id ?? crypto.randomUUID(), say, text: [...text.trim()].slice(0, VOICE_LIMITS.text).join('') };
    setPhrase(''); setText(''); setRefused('');
    void update({ commands: [...commands.filter((c) => c !== old), command] });
  };
  return <>
    <SettingsLabel>Your commands</SettingsLabel>
    <p className="text-xs text-ink-faint">Say “Nekko, add a command for this” in a chat, or add one here.</p>
    {commands.length > 0 && <ul className="-mx-2 mt-(--q-inline)" aria-label="Your commands">
      {commands.map((c) => <li key={c.id} className="quiet-row min-h-(--q-row) gap-2 px-2!" data-quiet-row>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">Nekko, {c.say}</span>
          <span className="block truncate text-xs text-ink-faint" title={c.text}>{c.text}</span>
        </span>
        <button className="btn btn-ghost quiet-row-action py-1 text-xs text-danger-text" aria-label={`Remove ${c.say}`} onClick={() => void update({ commands: commands.filter((o) => o !== c) })}>Remove</button>
      </li>)}
    </ul>}
    <form className="mt-(--q-inline) flex flex-wrap items-center gap-2" onSubmit={add}>
      <input className="quiet-field max-w-[200px]" aria-label="What you say" aria-invalid={!!refused} aria-describedby={refused ? id : undefined} value={phrase} maxLength={VOICE_LIMITS.say} disabled={full} placeholder={full ? 'The list is full' : 'What you say'} onChange={(e) => { setPhrase(e.target.value); setRefused(''); }} />
      <input className="quiet-field min-w-[200px] flex-1" aria-label="What it sends" value={text} maxLength={VOICE_LIMITS.text} disabled={full} placeholder="What it sends" onChange={(e) => setText(e.target.value)} />
      <button className="btn btn-ghost py-1 text-xs" disabled={!phrase.trim() || !text.trim() || full}>Add</button>
    </form>
    {refused && <p id={id} role="alert" className="mt-1 text-xs text-(--danger)">{refused}</p>}
  </>;
}
