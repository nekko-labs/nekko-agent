import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_VOICE_CHAT_PARAMS, type Session, type SystemVoice, type VoiceChatParams, type VoiceTask } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { SlidersIcon } from '../../icons.js';
import { QuietTabs } from '../primitives/Quiet.js';
import { Toggle } from '../primitives/Toggle.js';
import { PhotoMenu } from './ImageModeControls.js';
import { KokoroSetupCard } from '../VoicePacks.js';

export const VOICE_TASKS: ReadonlyArray<{ value: VoiceTask; label: string }> = [
  { value: 'narrate', label: 'Narrate' },
  { value: 'voiceover', label: 'Voice over' },
  { value: 'edit', label: 'Edit' },
  { value: 'convert', label: 'Convert' },
  { value: 'transcribe', label: 'Transcribe' },
];

export const voiceParamsOf = (session: Pick<Session, 'voiceParams'>): VoiceChatParams => ({ ...DEFAULT_VOICE_CHAT_PARAMS, ...session.voiceParams });

const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const AUDIO = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff?)$/i;

/**
 * What an attachment suggests a voice chat does: a video wants a voice-over, a
 * recording an edit, anything else (or nothing) is read aloud. Only a
 * suggestion: the caller applies it when the attachments change, and the
 * person can pick another task after.
 */
export function suggestVoiceTask(fileNames: readonly string[]): VoiceTask {
  if (fileNames.some((n) => VIDEO.test(n))) return 'voiceover';
  if (fileNames.some((n) => AUDIO.test(n))) return 'edit';
  return 'narrate';
}

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25];
// Loudness targets, for the title: Podcast is −16 LUFS, Video −14 LUFS (EBU R128 practice).

/** One setting row: words on the left, its control on the right. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-3 text-xs" data-voice-setting={label}>
      <span className="min-w-0 flex-1 text-ink">{label}</span>
      {children}
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void; disabled?: boolean;
}) {
  return (
    <Row label={label}>
      <QuietTabs items={options.map((o) => ({ ...o, disabled }))} value={value} onChange={onChange} label={label} role="radiogroup" className="justify-end" />
    </Row>
  );
}

function Switch({ label, value, onChange, disabled }: { label: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <Row label={label}><Toggle value={value} onChange={onChange} label={label} disabled={disabled} /></Row>;
}

/** Only Narrate can run in this build; the other tasks keep their settings for when a voice model can. */
export const RUNNABLE_VOICE_TASKS: ReadonlySet<VoiceTask> = new Set(['narrate']);

/** The computer's voices, for the Voice row: `null` while loading, `[]` when it has none. */
function VoicePick({ value, voices, onChange, disabled }: { value?: string; voices: SystemVoice[] | null; onChange: (v: string | undefined) => void; disabled?: boolean }) {
  return (
    <Row label="Voice">
      <select className="quiet-field w-auto max-w-[220px] py-1 text-xs" aria-label="Voice" data-voice-pick value={value ?? ''} disabled={disabled || !voices?.length}
        onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{voices === null ? 'Loading voices…' : voices.length ? 'System default' : 'No voices on this computer'}</option>
        {(voices ?? []).map((v) => <option key={v.id} value={v.id}>{v.name} · {v.locale}</option>)}
      </select>
    </Row>
  );
}

/** The settings each task shows. Nothing from another task is drawn, greyed or otherwise. */
export function VoiceTaskSettings({ params, save, disabled, voices = [] }: { params: VoiceChatParams; save: (p: Partial<VoiceChatParams>) => void; disabled?: boolean; voices?: SystemVoice[] | null }) {
  const speed = <Choice label="Speed" value={String(params.speed)} disabled={disabled} onChange={(v) => save({ speed: Number(v) })}
    options={SPEEDS.map((v) => ({ value: String(v), label: `${v}×` }))} />;
  const style = <Choice label="Style" value={params.style} disabled={disabled} onChange={(style) => save({ style })}
    options={[{ value: 'neutral', label: 'Neutral' }, { value: 'warm', label: 'Warm' }, { value: 'bright', label: 'Bright' }, { value: 'calm', label: 'Calm' }]} />;
  const format = <Choice label="File type" value={params.format} disabled={disabled} onChange={(format) => save({ format })}
    options={[{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }, { value: 'm4a', label: 'M4A' }]} />;
  switch (params.task) {
    case 'narrate': return <>
      <VoicePick value={params.voiceId} voices={voices} disabled={disabled} onChange={(voiceId) => save({ voiceId })} />
      {speed}{style}{format}
      <Switch label="Skip code blocks" value={params.skipCode} disabled={disabled} onChange={(skipCode) => save({ skipCode })} />
      <Switch label="Pause at headings" value={params.pauseAtHeadings} disabled={disabled} onChange={(pauseAtHeadings) => save({ pauseAtHeadings })} />
    </>;
    case 'voiceover': return <>
      <Choice label="Script" value={params.script} disabled={disabled} onChange={(script) => save({ script })}
        options={[{ value: 'write', label: 'Write it' }, { value: 'mine', label: 'My words' }, { value: 'translate', label: 'Translate' }]} />
      <Choice label="Original sound" value={params.originalSound} disabled={disabled} onChange={(originalSound) => save({ originalSound })}
        options={[{ value: 'lower', label: 'Lower' }, { value: 'mute', label: 'Mute' }, { value: 'keep', label: 'Keep' }]} />
      <Switch label="Subtitles" value={params.subtitles} disabled={disabled} onChange={(subtitles) => save({ subtitles })} />
      {speed}{style}
    </>;
    case 'edit': return <>
      <Switch label="Remove background noise" value={params.denoise} disabled={disabled} onChange={(denoise) => save({ denoise })} />
      <Switch label="Remove ums and uhs" value={params.removeFillers} disabled={disabled} onChange={(removeFillers) => save({ removeFillers })} />
      <Switch label="Shorten long pauses" value={params.shortenPauses} disabled={disabled} onChange={(shortenPauses) => save({ shortenPauses })} />
      <Choice label="Loudness" value={params.loudness} disabled={disabled} onChange={(loudness) => save({ loudness })}
        options={[{ value: 'podcast', label: 'Podcast' }, { value: 'video', label: 'Video' }, { value: 'none', label: 'Leave' }]} />
      {format}
    </>;
    case 'convert': return <>
      <Switch label="Keep my pitch" value={params.keepPitch} disabled={disabled} onChange={(keepPitch) => save({ keepPitch })} />
      {format}
    </>;
    case 'transcribe': return <>
      <Switch label="Name the speakers" value={params.speakers} disabled={disabled} onChange={(speakers) => save({ speakers })} />
      <Switch label="Timestamps" value={params.timestamps} disabled={disabled} onChange={(timestamps) => save({ timestamps })} />
    </>;
  }
}

/**
 * A voice chat's Configurations: the task first, then only that task's
 * settings. Saved on the chat, so the next prompt runs with them.
 */
export function VoiceConfigurations({ session, onChange, busy }: { session: Session; onChange: (s: Session) => void; busy?: boolean }) {
  const pushToast = useStore((s) => s.pushToast);
  const params = voiceParamsOf(session);
  const [voices, setVoices] = useState<SystemVoice[] | null>(null);
  const askedVoices = useRef(false);
  // Asked once, the first time the panel opens (listing voices starts a process).
  const loadVoices = () => {
    if (askedVoices.current) return;
    askedVoices.current = true;
    void window.nekko.voiceSystemVoices().then((r) => setVoices(r.voices)).catch(() => setVoices([]));
  };
  const task = VOICE_TASKS.find((t) => t.value === params.task) ?? VOICE_TASKS[0];
  const save = (patch: Partial<VoiceChatParams>) =>
    window.nekko.setSessionOptions(session.id, { voiceParams: { ...params, ...patch } }).then((s) => {
      if (!s) throw new Error('This voice chat could not be saved.');
      onChange(s);
    }).catch((e: Error) => pushToast('error', e.message));
  // A newly attached file suggests the task once (a video, Voice over; a recording, Edit). Opening the chat never does.
  const attached = (session.attachedPaths ?? []).join('\n');
  const seen = useRef(attached);
  useEffect(() => {
    if (attached === seen.current) return;
    const added = (session.attachedPaths ?? []).filter((p) => !seen.current.split('\n').includes(p));
    seen.current = attached;
    if (!added.length) return;
    const next = suggestVoiceTask(added);
    if (next !== 'narrate' && next !== params.task) void save({ task: next });
  }, [attached]);
  return (
    <PhotoMenu
      label={`Configurations: ${task.label}`}
      role="dialog"
      width={440}
      disabled={busy}
      className="ctl-menu lifted-chip"
      triggerProps={{ 'data-configurations-trigger': 'voice' }}
      trigger={<><SlidersIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" /><span className="whitespace-nowrap">{task.label}</span><span className="ctl-caret shrink-0">▾</span></>}
    >
      {() => { loadVoices(); return (
        <div className="flex flex-col gap-1 p-1" data-voice-configurations>
          <div className="px-1 pb-1 text-xs font-semibold text-ink-soft">Voice configuration</div>
          <QuietTabs items={VOICE_TASKS.map((t) => ({ ...t }))} value={params.task} onChange={(t) => void save({ task: t })} label="Task" role="radiogroup" className="pb-1" />
          {params.task === 'narrate' && <KokoroSetupCard />}
          <div className="flex flex-col px-1">
            <VoiceTaskSettings params={params} save={(p) => void save(p)} disabled={busy} voices={voices} />
          </div>
          {!RUNNABLE_VOICE_TASKS.has(params.task) && (
            <p className="px-1 pt-1 text-2xs text-ink-faint" data-voice-task-not-yet>{task.label} needs a voice model this build does not have yet. Your settings are kept.</p>
          )}
        </div>
      ); }}
    </PhotoMenu>
  );
}
