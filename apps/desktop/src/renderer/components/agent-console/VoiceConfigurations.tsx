import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_VOICE_CHAT_PARAMS, type Session, type SystemVoice, type VoiceChatParams, type VoiceTask } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { QuietTabs } from '../primitives/Quiet.js';
import { Toggle } from '../primitives/Toggle.js';
import { OptionRow, PhotoMenu } from './ImageModeControls.js';
import { ConfigPanelFrame, PersonaAvatar } from './ConfigPanelFrame.js';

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
export function VoiceTaskSettings({ params, save, disabled, voices = [], withVoice = true }: { params: VoiceChatParams; save: (p: Partial<VoiceChatParams>) => void; disabled?: boolean; voices?: SystemVoice[] | null; /** False when the panel's persona row already holds the voice. */ withVoice?: boolean }) {
  const speed = <Choice label="Speed" value={String(params.speed)} disabled={disabled} onChange={(v) => save({ speed: Number(v) })}
    options={SPEEDS.map((v) => ({ value: String(v), label: `${v}×` }))} />;
  const style = <Choice label="Style" value={params.style} disabled={disabled} onChange={(style) => save({ style })}
    options={[{ value: 'neutral', label: 'Neutral' }, { value: 'warm', label: 'Warm' }, { value: 'bright', label: 'Bright' }, { value: 'calm', label: 'Calm' }]} />;
  const format = <Choice label="File type" value={params.format} disabled={disabled} onChange={(format) => save({ format })}
    options={[{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }, { value: 'm4a', label: 'M4A' }]} />;
  switch (params.task) {
    case 'narrate': return <>
      {withVoice && <VoicePick value={params.voiceId} voices={voices} disabled={disabled} onChange={(voiceId) => save({ voiceId })} />}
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

let voicesAsked: Promise<SystemVoice[]> | null = null;
/** The computer's voices, listed once (listing starts a process): `null` while loading. */
export function useSystemVoices(enabled = true): SystemVoice[] | null {
  const [voices, setVoices] = useState<SystemVoice[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    voicesAsked ??= window.nekko.voiceSystemVoices().then((r) => r.voices).catch(() => { voicesAsked = null; return [] as SystemVoice[]; });
    void voicesAsked.then((v) => { if (live) setVoices(v); });
    return () => { live = false; };
  }, [enabled]);
  return voices;
}

/** The voice's name for the folded chip and the persona row. */
export const voiceName = (voices: SystemVoice[] | null, id?: string) => !id ? 'System default' : voices?.find((v) => v.id === id)?.name ?? id;

/** The voice list by engine: Kokoro first, then the computer's own voices. */
export function voiceGroups(voices: SystemVoice[]): Array<{ title: string; voices: SystemVoice[] }> {
  const kokoro = voices.filter((v) => (v as { engine?: string }).engine === 'kokoro');
  const own = voices.filter((v) => (v as { engine?: string }).engine !== 'kokoro');
  return [
    ...(kokoro.length ? [{ title: 'On this computer · Kokoro', voices: kokoro }] : []),
    ...(own.length ? [{ title: 'This computer\u2019s own voices', voices: own }] : []),
  ];
}

/** Tasks that read in a voice: the persona row is theirs. */
const TASKS_WITH_VOICE: ReadonlySet<VoiceTask> = new Set(['narrate', 'voiceover']);

/**
 * A voice chat's Configurations panel, inside the message box: the task
 * first, then the voice (the persona row), then only that task's settings in
 * two columns. Saved on the chat, so the next prompt runs with them.
 */
export function VoiceConfigurations({ session, onChange, busy, onFold }: { session: Session; onChange: (s: Session) => void; busy?: boolean; onFold?: () => void }) {
  const pushToast = useStore((s) => s.pushToast);
  const params = voiceParamsOf(session);
  const voices = useSystemVoices();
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
  const name = voiceName(voices, params.voiceId);
  const persona = TASKS_WITH_VOICE.has(params.task);
  return (
    <ConfigPanelFrame
      kind="voice"
      busy={busy}
      onFold={onFold}
      note={!RUNNABLE_VOICE_TASKS.has(params.task) ? <span data-voice-task-not-yet>{task.label} needs a voice model this build does not have yet. Your settings are kept.</span> : undefined}
      tasks={<QuietTabs items={VOICE_TASKS.map((t) => ({ ...t, disabled: busy }))} value={params.task} onChange={(t) => void save({ task: t })} label="Task" role="radiogroup" />}
    >
      <div data-voice-configurations>
        {persona && (
          <PhotoMenu
            label="Voice"
            disabled={busy || !voices}
            width={340}
            className="config-persona"
            triggerProps={{ 'data-voice-pick': true, 'data-config-persona': 'voice' }}
            trigger={<>
              <PersonaAvatar name={name} />
              <span className="flex min-w-0 flex-1 flex-col items-start">
                <span className="config-persona-name max-w-full truncate">{voices === null ? 'Loading voices…' : name}</span>
                <span className="config-persona-line max-w-full truncate">{params.voiceId ? 'System voice' : 'The computer’s own voice'} · this computer</span>
              </span>
              <span className="ctl-caret shrink-0">▾</span>
            </>}
          >
            {(close) => <>
              <OptionRow selected={!params.voiceId} onPick={() => { close(); void save({ voiceId: undefined }); }} data-voice-option="">
                <span className="flex min-w-0 flex-col items-start"><span className="text-xs font-medium">System default</span><span className="text-2xs text-ink-faint">The computer’s own voice</span></span>
              </OptionRow>
              {/* Grouped by where each voice runs once the engine says (Kokoro first); today every voice is the computer's own. */}
              {voiceGroups(voices ?? []).map((g) => <div key={g.title} role="group" aria-label={g.title}>
                <div className="px-2 pt-2 text-2xs text-ink-faint">{g.title}</div>
                {g.voices.map((v) => (
                  <OptionRow key={v.id} selected={v.id === params.voiceId} onPick={() => { close(); void save({ voiceId: v.id }); }} data-voice-option={v.id}>
                    <span className="flex min-w-0 flex-col items-start"><span className="text-xs font-medium">{v.name}</span><span className="text-2xs text-ink-faint">{v.locale}</span></span>
                  </OptionRow>
                ))}
              </div>)}
            </>}
          </PhotoMenu>
        )}
        <div className="config-panel-grid">
          <VoiceTaskSettings params={params} save={(p) => void save(p)} disabled={busy} voices={voices} withVoice={false} />
        </div>
      </div>
    </ConfigPanelFrame>
  );
}
