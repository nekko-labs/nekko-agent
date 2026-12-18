import React, { useState } from 'react';
import type { PartVersion, SpokenPart } from '@nekko-agent/shared';
import { QuietTabs } from '../primitives/Quiet.js';
import { voiceGroups, useVoiceList } from './VoiceConfigurations.js';
import { voiceLabel } from './MessageBubble.js';

/** What a redo asks the daemon for: nothing changed is left out so the part keeps its own. */
export interface RedoRequest { voiceId?: string | null; speed?: number; text?: string }

export type PartRedoHandlers = {
  /** Read part `part` of message `messageId` again. Settles when the new version is in. */
  onRedo: (messageId: string, part: number, request: RedoRequest) => Promise<void>;
  onVersion: (messageId: string, part: number, version: number) => Promise<void>;
};

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25];

const versionLabel = (v: PartVersion) => `v${v.n} · ${voiceLabel(v.voiceId)} · ${v.speed}×`;

/**
 * Under a part of a narration: Redo (words, voice, speed) and, once there is
 * more than one version, a switch between them. The joined recording follows
 * the choice (voice_redo.rs). A part from a reply made before parts kept their
 * own recordings has neither.
 */
export function PartRedo({ messageId, index, part, handlers, busy }: { messageId: string; index: number; part: SpokenPart; handlers: PartRedoHandlers; busy: boolean }) {
  const versions = part.versions ?? [];
  const on = versions.find((v) => v.n === part.version) ?? versions[versions.length - 1];
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(part.text);
  const [speed, setSpeed] = useState<number | null>(null);
  const [voice, setVoice] = useState<string>('same');
  const list = useVoiceList(open);
  if (!versions.length || !on) return null;
  const run = async () => {
    const edited = text.trim() !== part.text.trim() ? text.trim() : undefined;
    const request: RedoRequest = {
      ...(edited ? { text: edited } : {}),
      ...(speed !== null && speed !== on.speed ? { speed } : {}),
      ...(voice !== 'same' ? { voiceId: voice === 'default' ? null : voice } : {}),
    };
    await handlers.onRedo(messageId, index, request);
    setOpen(false);
    setSpeed(null);
    setVoice('same');
  };
  return (
    <span className="ml-1 inline-flex flex-wrap items-center gap-x-2 align-baseline text-2xs" data-part-redo={index}>
      <button type="button" className="text-accent hover:underline disabled:opacity-40" disabled={busy} aria-expanded={open} data-part-redo-open
        onClick={() => { setText(part.text); setOpen((o) => !o); }}>{busy ? 'Reading again…' : 'Redo'}</button>
      {versions.length > 1 && (
        <select className="quiet-field w-auto max-w-[200px] py-0 text-2xs" aria-label={`Version of part ${index + 1}`} data-part-version value={on.n} disabled={busy}
          onChange={(e) => void handlers.onVersion(messageId, index, Number(e.target.value))}>
          {versions.map((v) => <option key={v.n} value={v.n}>{versionLabel(v)}</option>)}
        </select>
      )}
      {open && (
        <span className="mt-1 flex w-full flex-col gap-2 rounded-md bg-[var(--q-wash)] p-2 text-xs" data-part-redo-form>
          <textarea className="quiet-field min-h-[56px] w-full text-xs" aria-label={`Words for part ${index + 1}`} value={text} onChange={(e) => setText(e.target.value)} />
          <span className="flex flex-wrap items-center gap-3">
            <QuietTabs items={SPEEDS.map((v) => ({ value: String(v), label: `${v}×` }))} value={String(speed ?? on.speed)} onChange={(v) => setSpeed(Number(v))} label="Speed" role="radiogroup" />
            <select className="quiet-field w-auto max-w-[200px] py-1 text-xs" aria-label="Voice for this part" data-part-redo-voice value={voice} onChange={(e) => setVoice(e.target.value)}>
              <option value="same">Same voice ({voiceLabel(on.voiceId)})</option>
              <option value="default">Default voice</option>
              {voiceGroups(list?.voices ?? []).map((g) => (
                <optgroup key={g.title} label={g.title}>{g.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>
              ))}
            </select>
            <button type="button" className="btn btn-ghost py-0.5 text-xs" disabled={busy || !text.trim()} data-part-redo-go onClick={() => void run()}>Read again</button>
            <button type="button" className="text-ink-faint hover:underline" onClick={() => setOpen(false)}>Cancel</button>
          </span>
        </span>
      )}
    </span>
  );
}
