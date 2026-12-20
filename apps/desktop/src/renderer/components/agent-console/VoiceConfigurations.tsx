import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_VOICE_CHAT_PARAMS, subtitleModeOf, type Session, type SystemVoice, type VoiceChatParams, type VoiceTask } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { QuietTabs } from '../primitives/Quiet.js';
import { Toggle } from '../primitives/Toggle.js';
import { OptionRow, PhotoMenu } from './ImageModeControls.js';
import { ConfigPanelFrame, PersonaAvatar } from './ConfigPanelFrame.js';
import { SavedConfigurations } from './SavedConfigurations.js';
import { KokoroSetupCard, TranscribeSetupCard } from '../VoicePacks.js';
import { ConvertPersona, OpenVoiceSetupCard, VoiceLibraryDialog, isConvertTarget, refreshConvertVoices, useConvertVoices } from './VoiceConvert.js';

export const VOICE_TASKS: ReadonlyArray<{ value: VoiceTask; label: string }> = [
  { value: 'narrate', label: 'Narrate' },
  { value: 'voiceover', label: 'Voice over' },
  { value: 'edit', label: 'Edit' },
  { value: 'convert', label: 'Convert' },
  { value: 'transcribe', label: 'Transcribe' },
];

export const voiceParamsOf = (session: Pick<Session, 'voiceParams'>): VoiceChatParams => ({ ...DEFAULT_VOICE_CHAT_PARAMS, ...session.voiceParams, subtitles: subtitleModeOf(session.voiceParams?.subtitles) });

const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const AUDIO = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff?)$/i;

/**
 * What an attachment suggests a voice chat does: a video wants a voice-over, a
 * recording an edit, anything else (or nothing) is read aloud. Only a
 * suggestion: the caller applies it when the attachments change, and the
 * person can pick another task after.
 */
/** Whether a path is an audio or video recording Edit can take. */
export const isRecording = (path: string) => AUDIO.test(path) || VIDEO.test(path);

export function suggestVoiceTask(fileNames: readonly string[]): VoiceTask {
  if (fileNames.some((n) => VIDEO.test(n))) return 'voiceover';
  if (fileNames.some((n) => AUDIO.test(n))) return 'edit';
  return 'narrate';
}

/** The recordings and videos among `paths`: what Transcribe reads. */
export const mediaPathsOf = (paths: readonly string[]): string[] => paths.filter((p) => VIDEO.test(p) || AUDIO.test(p));

/** What the typed message is in Voice over, by the Script setting. */
export const VOICE_OVER_HINT: Record<VoiceChatParams['script'], string> = {
  write: 'Type what the voice over is about, or leave it empty to use what the video says.',
  mine: 'Type the words to say. Leave it empty to say the video\u2019s own words again, in this voice.',
  translate: 'Pick the language to translate into. Words you type are a note for the translation.',
};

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

/** Every task runs in this build; a task that cannot (a missing voice model) says so and keeps its settings. */
export const RUNNABLE_VOICE_TASKS: ReadonlySet<VoiceTask> = new Set(['narrate', 'voiceover', 'edit', 'convert', 'transcribe']);

/** Whisper's languages as offered in Transcribe, by code; `auto` detects. */
export const TRANSCRIBE_LANGUAGES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'auto', label: 'Detect' }, { value: 'en', label: 'English' }, { value: 'es', label: 'Spanish' }, { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' }, { value: 'it', label: 'Italian' }, { value: 'pt', label: 'Portuguese' }, { value: 'nl', label: 'Dutch' },
  { value: 'pl', label: 'Polish' }, { value: 'ru', label: 'Russian' }, { value: 'tr', label: 'Turkish' }, { value: 'ar', label: 'Arabic' },
  { value: 'hi', label: 'Hindi' }, { value: 'zh', label: 'Chinese' }, { value: 'ja', label: 'Japanese' }, { value: 'ko', label: 'Korean' },
];

/** The languages a voice can speak: Whisper's, without Detect. */
export const VOICE_LANGUAGES = TRANSCRIBE_LANGUAGES.filter((l) => l.value !== 'auto');

export const languageName = (code: string) => VOICE_LANGUAGES.find((l) => l.value === code)?.label ?? code;

/** The language a locale (`ja-JP`, `ja_JP`, espeak's `cmn`) speaks, as a code. */
export const localeLanguage = (locale: string): string => {
  const p = locale.split(/[-_]/)[0]!.toLowerCase();
  return p === 'cmn' || p === 'yue' ? 'zh' : p;
};

/**
 * The language a voice task speaks in: the pick (Narrate, Voice over), or for Translate the target
 * (English until one is picked). `null` follows the text. Only these tasks read in a voice.
 */
export function voiceLanguageOf(params: Pick<VoiceChatParams, 'task' | 'script' | 'voiceLanguage'>): string | null {
  if (params.task !== 'narrate' && params.task !== 'voiceover') return null;
  if (params.task === 'voiceover' && params.script === 'translate') return params.voiceLanguage === 'auto' ? 'en' : params.voiceLanguage;
  return params.voiceLanguage === 'auto' ? null : params.voiceLanguage;
}

/**
 * The voices that speak `language`, and why the list is what it is. Kokoro is English only, so for
 * any other language the list is the computer's own voices and says so.
 */
export function voicesForLanguage(voices: SystemVoice[], language: string | null, kokoro: boolean): { voices: SystemVoice[]; note?: string } {
  if (!language) return { voices };
  const fit = voices.filter((v) => localeLanguage(v.locale) === language && (language === 'en' || !isKokoro(v.id)));
  const name = languageName(language);
  if (language !== 'en') {
    if (!fit.length) return { voices: fit, note: `This computer has no ${name} voice. Kokoro voices are English only, so add a ${name} voice in your system's speech settings.` };
    return { voices: fit, note: `Kokoro voices are English only, so these are this computer\u2019s own ${name} voices.` };
  }
  return { voices: fit, note: !kokoro && !fit.length ? 'No English voices on this computer.' : undefined };
}

const RUNS_LONG: ReadonlyArray<{ value: VoiceChatParams['runsLong']; label: string }> = [
  { value: 'ask', label: 'Ask me' }, { value: 'speed', label: 'Speed up' }, { value: 'trim', label: 'Trim' }, { value: 'over', label: 'Let it run over' },
];

function LanguagePick({ label, value, auto, languages = VOICE_LANGUAGES, onChange, disabled, attr }: {
  label: string; value: string; auto?: string; languages?: ReadonlyArray<{ value: string; label: string }>; onChange: (v: string) => void; disabled?: boolean; attr: string;
}) {
  return (
    <Row label={label}>
      <select className="quiet-field w-auto max-w-[220px] py-1 text-xs" aria-label={label} {...{ [attr]: true }} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {auto && <option value="auto">{auto}</option>}
        {languages.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
      </select>
    </Row>
  );
}

const SPEAKER_COUNTS = [0, 2, 3, 4, 5, 6];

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
  // A language the voice does not speak clears the voice, so the computer's voice for the language is used.
  const pickLanguage = (voiceLanguage: string) => {
    const mismatch = params.voiceId && voiceLanguage !== 'auto'
      && !voices?.some((v) => v.id === params.voiceId && localeLanguage(v.locale) === voiceLanguage);
    save({ voiceLanguage, ...(mismatch ? { voiceId: undefined } : {}) });
  };
  switch (params.task) {
    case 'narrate': return <>
      {withVoice && <VoicePick value={params.voiceId} voices={voices} disabled={disabled} onChange={(voiceId) => save({ voiceId })} />}
      <LanguagePick label="Language" value={params.voiceLanguage} auto="From the text" disabled={disabled} attr="data-voice-language" onChange={pickLanguage} />
      {speed}{style}{format}
      <Switch label="Skip code blocks" value={params.skipCode} disabled={disabled} onChange={(skipCode) => save({ skipCode })} />
      <Switch label="Pause at headings" value={params.pauseAtHeadings} disabled={disabled} onChange={(pauseAtHeadings) => save({ pauseAtHeadings })} />
    </>;
    case 'voiceover': return <>
      <Choice label="Script" value={params.script} disabled={disabled} onChange={(script) => save({ script })}
        options={[{ value: 'write', label: 'Write it' }, { value: 'mine', label: 'My words' }, { value: 'translate', label: 'Translate' }]} />
      {params.script === 'translate'
        ? <LanguagePick label="Translate to" value={params.voiceLanguage === 'auto' ? 'en' : params.voiceLanguage} disabled={disabled} attr="data-voice-language" onChange={pickLanguage} />
        : <LanguagePick label="Language" value={params.voiceLanguage} auto={params.script === 'mine' ? 'From the text' : 'Same as the video'} disabled={disabled} attr="data-voice-language" onChange={pickLanguage} />}
      {params.script !== 'mine' && <LanguagePick label="Video speaks" value={params.transcribeLanguage} auto="Detect" languages={VOICE_LANGUAGES} disabled={disabled} attr="data-transcribe-language" onChange={(transcribeLanguage) => save({ transcribeLanguage })} />}
      <Choice label="Original sound" value={params.originalSound} disabled={disabled} onChange={(originalSound) => save({ originalSound })}
        options={[{ value: 'lower', label: 'Lower' }, { value: 'mute', label: 'Mute' }, { value: 'keep', label: 'Keep' }]} />
      <Choice label="Subtitles" value={subtitleModeOf(params.subtitles)} disabled={disabled} onChange={(subtitles) => save({ subtitles })}
        options={[{ value: 'off', label: 'Off' }, { value: 'file', label: 'File' }, { value: 'soft', label: 'In the video (soft)' }, { value: 'burned', label: 'Burned in' }]} />
      {speed}{style}
      <Choice label="Runs long" value={params.runsLong} disabled={disabled} onChange={(runsLong) => save({ runsLong })} options={RUNS_LONG} />
    </>;
    case 'edit': return <>
      <Switch label="Remove background noise" value={params.denoise} disabled={disabled} onChange={(denoise) => save({ denoise })} />
      {params.denoise && <Choice label="Noise reduction" value={params.noiseStrength} disabled={disabled} onChange={(noiseStrength) => save({ noiseStrength })}
        options={[{ value: 'light', label: 'Light' }, { value: 'medium', label: 'Medium' }, { value: 'strong', label: 'Strong' }]} />}
      <Switch label="Cut low rumble" value={params.highPass} disabled={disabled} onChange={(highPass) => save({ highPass })} />
      <Switch label="Remove ums and uhs" value={params.removeFillers} disabled={disabled} onChange={(removeFillers) => save({ removeFillers })} />
      <Switch label="Shorten long pauses" value={params.shortenPauses} disabled={disabled} onChange={(shortenPauses) => save({ shortenPauses })} />
      {params.shortenPauses && <Choice label="Longest pause kept" value={String(params.maxPause)} disabled={disabled} onChange={(v) => save({ maxPause: Number(v) })}
        options={[0.5, 1, 2].map((v) => ({ value: String(v), label: `${v} s` }))} />}
      <Choice label="Loudness" value={params.loudness} disabled={disabled} onChange={(loudness) => save({ loudness })}
        options={[{ value: 'podcast', label: 'Podcast' }, { value: 'video', label: 'Video' }, { value: 'none', label: 'Leave' }]} />
      {format}
    </>;
    // OpenVoice keeps the words, rhythm and intonation of the original and changes only the voice,
    // so there is no pitch control to offer (the old "Keep my pitch" switch was removed).
    case 'convert': return <>{format}</>;
    case 'transcribe': return <>
      <Switch label="Name the speakers" value={params.speakers} disabled={disabled} onChange={(speakers) => save({ speakers })} />
      {params.speakers && <Choice label="Speakers" value={String(params.speakerCount)} disabled={disabled} onChange={(v) => save({ speakerCount: Number(v) })}
        options={SPEAKER_COUNTS.map((n) => ({ value: String(n), label: n ? String(n) : 'Auto' }))} />}
      <Switch label="Timestamps" value={params.timestamps} disabled={disabled} onChange={(timestamps) => save({ timestamps })} />
      <Row label="Language">
        <select className="quiet-field w-auto max-w-[220px] py-1 text-xs" aria-label="Language" data-transcribe-language value={params.transcribeLanguage} disabled={disabled}
          onChange={(e) => save({ transcribeLanguage: e.target.value })}>
          {TRANSCRIBE_LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
      </Row>
      <Choice label="Save as" value={params.transcriptFiles} disabled={disabled} onChange={(transcriptFiles) => save({ transcriptFiles })}
        options={[{ value: 'both', label: 'Text and SRT' }, { value: 'txt', label: 'Text' }, { value: 'srt', label: 'SRT' }]} />
    </>;
  }
}

type VoiceList = { voices: SystemVoice[]; kokoro: boolean };
let voicesAsked: Promise<VoiceList> | null = null;
const voiceListeners = new Set<() => void>();
/** Ask the engine again (after a voice pack is installed or removed). */
export function refreshVoices() { voicesAsked = null; voiceListeners.forEach((f) => f()); }

/** The voices Voice can read in (Kokoro first when installed): `null` while loading, `[]` when there are none. */
export function useVoiceList(enabled = true): VoiceList | null {
  const [list, setList] = useState<VoiceList | null>(null);
  const [ask, setAsk] = useState(0);
  useEffect(() => { const f = () => setAsk((n) => n + 1); voiceListeners.add(f); return () => { voiceListeners.delete(f); }; }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    voicesAsked ??= window.nekko.voiceSystemVoices().then((r) => ({ voices: r.voices, kokoro: !!r.kokoro })).catch(() => { voicesAsked = null; return { voices: [] as SystemVoice[], kokoro: false }; });
    void voicesAsked.then((v) => { if (live) setList(v); });
    return () => { live = false; };
  }, [enabled, ask]);
  return list;
}

export function useSystemVoices(enabled = true): SystemVoice[] | null {
  return useVoiceList(enabled)?.voices ?? null;
}

/** With no voice chosen, Narrate reads in Kokoro's Heart when Kokoro is installed, else the computer's own voice. */
export const DEFAULT_KOKORO_VOICE = 'kokoro:af_heart';
export const effectiveVoice = (id: string | undefined, kokoro: boolean) => id ?? (kokoro ? DEFAULT_KOKORO_VOICE : undefined);
const isKokoro = (id?: string) => !!id?.startsWith('kokoro:');

/** The voice shown must match the language-specific engine default. */
export function configuredVoice(params: VoiceChatParams, voices: SystemVoice[], kokoro: boolean): string | undefined {
  const language = voiceLanguageOf(params);
  if (!language || language === 'en') return effectiveVoice(params.voiceId, kokoro);
  const fitting = voicesForLanguage(voices, language, kokoro).voices;
  return fitting.find((v) => v.id === params.voiceId)?.id ?? fitting[0]?.id;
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
  const list = useVoiceList();
  const voices = list?.voices ?? null;
  const kokoro = !!list?.kokoro;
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
  const persona = TASKS_WITH_VOICE.has(params.task);
  const language = voiceLanguageOf(params);
  const fitting = voicesForLanguage(voices ?? [], language, kokoro);
  const nonEnglish = !!language && language !== 'en';
  const voice = configuredVoice(params, voices ?? [], kokoro);
  const name = nonEnglish && !voice ? 'No matching voice' : voiceName(voices, voice);
  const converting = params.task === 'convert';
  const made = useConvertVoices(converting);
  const [managing, setManaging] = useState(false);
  const convertNote = converting && made && !made.openvoice ? 'Get OpenVoice to convert.' : converting && made && !made.ffmpeg ? 'Convert needs ffmpeg: Settings > Voice downloads.' : undefined;
  return (
    <ConfigPanelFrame
      kind="voice"
      busy={busy}
      onFold={onFold}
      saved={<SavedConfigurations mode="voice" session={session} onChange={onChange} busy={busy} />}
      note={!RUNNABLE_VOICE_TASKS.has(params.task) ? <span data-voice-task-not-yet>{task.label} needs a voice model this build does not have yet. Your settings are kept.</span> : convertNote ? <span data-voice-convert-note>{convertNote}</span> : params.task === 'voiceover' ? <span data-voiceover-hint>{VOICE_OVER_HINT[params.script]}</span> : undefined}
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
                <span className="config-persona-line max-w-full truncate">{isKokoro(voice) && !nonEnglish ? 'Kokoro voice' : params.voiceId && params.voiceId === voice ? 'System voice' : 'The computer’s own voice'}{(!params.voiceId || params.voiceId !== voice) && ' · default'}{language ? ` · ${languageName(language)}` : ''} · this computer</span>
              </span>
              <span className="ctl-caret shrink-0">▾</span>
            </>}
          >
            {(close) => <>
              {fitting.note && <div className="px-2 pt-2 text-2xs text-ink-faint" data-voice-language-note>{fitting.note}</div>}
              <OptionRow selected={!params.voiceId || params.voiceId !== voice} onPick={() => { close(); void save({ voiceId: undefined }); }} data-voice-option="">
                <span className="flex min-w-0 flex-col items-start"><span className="text-xs font-medium">Default</span><span className="text-2xs text-ink-faint">{kokoro && !nonEnglish ? `${voiceName(voices, DEFAULT_KOKORO_VOICE)} (Kokoro)` : nonEnglish ? `The computer’s ${languageName(language!)} voice` : 'The computer’s own voice'}</span></span>
              </OptionRow>
              {/* Grouped by where each voice runs: Kokoro first, then the computer's own. */}
              {voiceGroups(fitting.voices).map((g) => <div key={g.title} role="group" aria-label={g.title}>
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
        {persona && !kokoro && list && !nonEnglish && <KokoroSetupCard onInstalled={refreshVoices} />}
        {(params.task === 'transcribe' || (params.task === 'edit' && params.removeFillers)) && <TranscribeSetupCard />}
        {converting && <>
          <ConvertPersona voiceId={isConvertTarget(params.voiceId) ? params.voiceId : undefined} data={made} busy={busy}
            kokoroVoices={(voices ?? []).filter((v) => v.engine === 'kokoro')} onPick={(voiceId) => void save({ voiceId })} onManage={() => setManaging(true)} />
          {made && !made.openvoice && <OpenVoiceSetupCard onInstalled={refreshConvertVoices} />}
          {!kokoro && list && <KokoroSetupCard onInstalled={refreshVoices} />}
          {managing && made && <VoiceLibraryDialog data={made} onClose={() => setManaging(false)}
            onDeleted={(id) => { if (params.voiceId === id) void save({ voiceId: undefined }); }} />}
        </>}
        <div className="config-panel-grid">
          <VoiceTaskSettings params={params} save={(p) => void save(p)} disabled={busy} voices={voices} withVoice={false} />
        </div>
      </div>
    </ConfigPanelFrame>
  );
}
