import React, { useEffect, useRef, useState } from 'react';
import type { ConvertVoices, MadeVoice, SystemVoice, VoicePackStatus } from '@nekko-agent/shared';
import { Modal } from '../primitives/Modal.js';
import { PackAction, useVoicePacks } from '../VoicePacks.js';
import { PersonaAvatar } from './ConfigPanelFrame.js';
import { OptionRow, PhotoMenu } from './ImageModeControls.js';

/** Convert changes a voice into a Kokoro voice or one the person made; the computer's own voices cannot be a target. */
export const isConvertTarget = (id?: string): id is string => !!id && (id.startsWith('kokoro:') || /^voice_[0-9a-z]+$/.test(id));

const AUDIO_OR_VIDEO = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff?|mp4|mov|m4v|webm|mkv|avi)$/i;

/** The one recording or video Convert works on, from what is attached; `error` says what to fix. */
export function convertSource(paths: readonly string[]): { path: string } | { error: string } {
  const files = paths.filter((p) => AUDIO_OR_VIDEO.test(p));
  if (!files.length) return { error: 'Attach the recording or video whose voice you want to change.' };
  if (files.length > 1) return { error: 'Convert takes one recording at a time. Attach just one.' };
  return { path: files[0] };
}

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const mb = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

let asked: Promise<ConvertVoices> | null = null;
const listeners = new Set<() => void>();
/** Ask the engine again (after a voice is made, renamed or deleted, or OpenVoice is installed). */
export function refreshConvertVoices() { asked = null; listeners.forEach((f) => f()); }

/** The voices made here and whether Convert is ready: `null` while loading. */
export function useConvertVoices(enabled = true): ConvertVoices | null {
  const [data, setData] = useState<ConvertVoices | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => { const f = () => setAgain((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    asked ??= window.nekko.voiceConvertVoices().catch(() => { asked = null; return { voices: [], consent: [], openvoice: false, ffmpeg: false } as ConvertVoices; });
    void asked.then((v) => { if (live) setData(v); });
    return () => { live = false; };
  }, [enabled, again]);
  return data;
}

/** The OpenVoice offer: its size and licences before anything downloads, then progress and setup. */
export function OpenVoiceSetupCardView({ pack, act, error }: { pack: VoicePackStatus; act: (w: () => Promise<unknown>) => Promise<void>; error?: string }) {
  return (
    <div className="flex flex-col gap-1" data-openvoice-setup>
      <div className="flex items-center gap-3 rounded-lg bg-wash px-2 py-1.5">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent" aria-hidden="true">O</span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-ink">Voice conversion (OpenVoice)</span>
          <span className="block text-2xs text-ink-faint" data-openvoice-facts>Changes a voice on this computer · {mb(pack.bytes)} download · OpenVoice is MIT ({pack.licence})</span>
        </span>
        {pack.installing && pack.finishing
          ? <span className="text-xs text-ink-soft" data-pack-finishing>Setting up…</span>
          : <PackAction pack={pack} act={act} compact noun="it" />}
      </div>
      {(pack.error || error) && <p role="alert" className="text-2xs text-danger-text">{pack.error || error}</p>}
    </div>
  );
}

/** Shown in the Convert panel until OpenVoice is installed. */
export function OpenVoiceSetupCard({ onInstalled }: { onInstalled?: () => void } = {}) {
  const [packs, act, error] = useVoicePacks();
  const pack = packs?.find((p) => p.id === 'openvoice');
  const was = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (pack?.installed && was.current === false) onInstalled?.();
    if (pack) was.current = pack.installed;
  }, [pack?.installed]);
  if (packs && !pack) return <p className="text-2xs text-ink-faint" data-openvoice-unavailable>Voice conversion is not available for this computer yet.</p>;
  if (!pack || pack.installed) return null;
  return <OpenVoiceSetupCardView pack={pack} act={act} error={error} />;
}

/* ---------- Making a voice: consent first, then the clip ---------- */

export type Basis = 'own' | 'permission';

/** Step 1. Nothing is recorded, chosen or extracted until this is confirmed. */
export function ConsentStep({ statements, basis, speaker, confirmed, onBasis, onSpeaker, onConfirmed, onContinue, onCancel }: {
  statements: ConvertVoices['consent'];
  basis: Basis;
  speaker: string;
  confirmed: boolean;
  onBasis: (b: Basis) => void;
  onSpeaker: (s: string) => void;
  onConfirmed: (c: boolean) => void;
  onContinue: () => void;
  onCancel: () => void;
}) {
  const statement = statements.find((s) => s.basis === basis)?.statement ?? '';
  const ready = confirmed && (basis === 'own' || speaker.trim().length > 0);
  return (
    <div className="flex flex-col gap-3" data-voice-consent>
      <p className="text-xs text-ink-soft">A voice can be copied only with its owner's say-so. Say whose voice this is before you add a clip. Nothing is learned from a clip until you confirm.</p>
      <div role="radiogroup" aria-label="Whose voice is it" className="flex flex-col gap-1">
        {statements.map((s) => (
          <label key={s.basis} className="flex min-h-8 items-center gap-2 text-xs text-ink">
            <input type="radio" name="voice-basis" checked={basis === s.basis} onChange={() => onBasis(s.basis)} data-consent-basis={s.basis} />
            {s.basis === 'own' ? 'It is my own voice' : 'It is someone else’s voice and I have their permission'}
          </label>
        ))}
      </div>
      {basis === 'permission' && (
        <input className="quiet-field py-1 text-xs" aria-label="Whose voice" placeholder="Whose voice is it?" value={speaker} onChange={(e) => onSpeaker(e.target.value)} data-consent-speaker />
      )}
      <label className="flex items-start gap-2 text-xs text-ink">
        <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => onConfirmed(e.target.checked)} data-consent-confirm />
        <span><span className="font-medium">I confirm:</span> <span data-consent-statement>{statement}</span></span>
      </label>
      <p className="text-2xs text-ink-faint">Your name on this computer, the time, these words and a fingerprint of the clip are saved with the voice. The clip never leaves this computer.</p>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-primary py-1 text-xs" disabled={!ready} onClick={onContinue} data-consent-continue>Continue</button>
      </div>
    </div>
  );
}

/** Step 2: a clip of the voice (a few seconds of clear speech, at least 3), and its name. */
export function ClipStep({ name, clipLabel, recording, busy, error, onName, onChoose, onRecord, onMake, onBack }: {
  name: string;
  clipLabel: string | null;
  recording: boolean;
  busy: boolean;
  error: string;
  onName: (n: string) => void;
  onChoose: () => void;
  onRecord: () => void;
  onMake: () => void;
  onBack: () => void;
}) {
  return (
    <div className="flex flex-col gap-3" data-voice-clip>
      <p className="text-xs text-ink-soft">Use 10 to 60 seconds of one person speaking clearly, without music or other voices.</p>
      <div className="flex items-center gap-2">
        <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy || recording} onClick={onChoose} data-clip-choose>Choose a file…</button>
        <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={onRecord} data-clip-record>{recording ? 'Stop recording' : 'Record'}</button>
        <span className="min-w-0 flex-1 truncate text-2xs text-ink-faint" data-clip-label>{recording ? 'Recording…' : clipLabel ?? 'No clip yet'}</span>
      </div>
      <input className="quiet-field py-1 text-xs" aria-label="Voice name" placeholder="Name this voice" value={name} maxLength={60} onChange={(e) => onName(e.target.value)} disabled={busy} data-voice-name />
      {error && <p role="alert" className="text-2xs text-danger-text">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={onBack}>Back</button>
        <button type="button" className="btn btn-primary py-1 text-xs" disabled={busy || recording || !clipLabel || !name.trim()} onClick={onMake} data-voice-make>{busy ? 'Learning the voice…' : 'Make the voice'}</button>
      </div>
    </div>
  );
}

type Clip = { path: string } | { base64: string; name: string };

const blobBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** Make a voice: consent, then the clip, then the daemon learns it. */
export function MakeVoiceDialog({ statements, onClose, onMade }: { statements: ConvertVoices['consent']; onClose: () => void; onMade: (v: MadeVoice) => void }) {
  const [step, setStep] = useState<'consent' | 'clip'>('consent');
  const [basis, setBasis] = useState<Basis>('own');
  const [speaker, setSpeaker] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [name, setName] = useState('');
  const [clip, setClip] = useState<Clip | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(stopTimer.current); stream.current?.getTracks().forEach((t) => t.stop()); }, []);

  const choose = async () => {
    setError('');
    const files = await window.nekko.openFilesDialog().catch(() => [] as string[]);
    if (files[0]) { setClip({ path: files[0] }); setName((n) => n || fileName(files[0]).replace(/\.[^.]+$/, '')); }
  };
  const record = async () => {
    setError('');
    if (recording) { recorder.current?.stop(); return; }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = media;
      const rec = new MediaRecorder(media);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        clearTimeout(stopTimer.current);
        media.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        void blobBase64(blob).then((base64) => setClip({ base64, name: `recording.${blob.type.includes('mp4') ? 'm4a' : 'webm'}` })).catch(() => setError('That recording could not be read.'));
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
      stopTimer.current = setTimeout(() => rec.state === 'recording' && rec.stop(), 90_000);
    } catch {
      setError('This computer’s microphone could not be used. Choose a file instead.');
    }
  };
  const make = async () => {
    if (!clip) return;
    setBusy(true); setError('');
    try {
      const voice = await window.nekko.voiceMake({ name: name.trim(), clip, consent: basis === 'own' ? { basis } : { basis, speaker: speaker.trim() } });
      refreshConvertVoices();
      onMade(voice);
    } catch (e) {
      setError((e as Error).message.replace(/^voice:voiceMake: /, ''));
    } finally { setBusy(false); }
  };
  const clipLabel = clip ? ('path' in clip ? fileName(clip.path) : 'Your recording') : null;
  return (
    <Modal title="Make a voice" onClose={onClose} closeOnScrimClick={false} className="card mx-4 w-full max-w-md p-5">
      <div data-make-voice>
        {step === 'consent'
          ? <ConsentStep statements={statements} basis={basis} speaker={speaker} confirmed={confirmed} onBasis={setBasis} onSpeaker={setSpeaker} onConfirmed={setConfirmed} onContinue={() => setStep('clip')} onCancel={onClose} />
          : <ClipStep name={name} clipLabel={clipLabel} recording={recording} busy={busy} error={error} onName={setName} onChoose={() => void choose()} onRecord={() => void record()} onMake={() => void make()} onBack={() => setStep('consent')} />}
      </div>
    </Modal>
  );
}

/** The voices a person made: rename and delete, and make another. */
export function VoiceLibraryList({ voices, onRename, onDelete, onMake }: {
  voices: MadeVoice[];
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onMake: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  return (
    <div className="flex flex-col gap-1" data-voice-library>
      {voices.length === 0 && <p className="text-xs text-ink-faint">You have not made a voice yet.</p>}
      <ul>
        {voices.map((v) => (
          <li key={v.id} className="quiet-row min-h-8 gap-2" data-made-voice={v.id}>
            {editing === v.id
              ? <input className="quiet-field min-w-0 flex-1 py-1 text-xs" aria-label="Voice name" autoFocus value={draft} maxLength={60}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && draft.trim()) { onRename(v.id, draft.trim()); setEditing(null); } if (e.key === 'Escape') setEditing(null); }}
                  onBlur={() => setEditing(null)} />
              : <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-ink">{v.name}</span>
                  <span className="block truncate text-2xs text-ink-faint">{v.consent.basis === 'own' ? 'Your own voice' : `${v.consent.speaker ?? 'Someone else'}, with permission`}</span>
                </span>}
            <button type="button" className="btn btn-ghost py-1 text-2xs" onMouseDown={(e) => e.preventDefault()} onClick={() => { setDraft(v.name); setEditing(v.id); }}>Rename</button>
            <button type="button" className="btn btn-ghost py-1 text-2xs text-danger-text"
              onClick={() => { if (window.confirm(`Delete ${v.name}? Its clip, its fingerprint and its consent record are removed.`)) onDelete(v.id); }}>Delete</button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn-ghost self-start py-1 text-xs" onClick={onMake} data-make-voice-open>Make a voice…</button>
    </div>
  );
}

/** Rename and delete the voices a person made, and make another, in one dialog. */
export function VoiceLibraryDialog({ data, onClose, onDeleted }: { data: ConvertVoices; onClose: () => void; onDeleted?: (id: string) => void }) {
  const [making, setMaking] = useState(false);
  const [error, setError] = useState('');
  const act = async (work: () => Promise<unknown>) => { setError(''); try { await work(); refreshConvertVoices(); } catch (e) { setError((e as Error).message); } };
  if (making) return <MakeVoiceDialog statements={data.consent} onClose={() => setMaking(false)} onMade={() => setMaking(false)} />;
  return (
    <Modal title="My voices" onClose={onClose} className="card mx-4 w-full max-w-md p-5">
      <VoiceLibraryList voices={data.voices} onMake={() => setMaking(true)}
        onRename={(id, name) => void act(() => window.nekko.voiceRename(id, name))}
        onDelete={(id) => void act(async () => { await window.nekko.voiceDelete(id); onDeleted?.(id); })} />
      {error && <p role="alert" className="mt-2 text-2xs text-danger-text">{error}</p>}
      <div className="mt-3 flex justify-end"><button type="button" className="btn btn-ghost py-1 text-xs" onClick={onClose}>Done</button></div>
    </Modal>
  );
}

/** The voice a conversion goes to, as the persona row says it. */
export function convertTargetName(id: string | undefined, kokoroVoices: SystemVoice[], mine: MadeVoice[]): string | null {
  if (!isConvertTarget(id)) return null;
  return id.startsWith('kokoro:') ? `${kokoroVoices.find((v) => v.id === id)?.name ?? id.slice(7)} (Kokoro)` : mine.find((v) => v.id === id)?.name ?? null;
}

/**
 * Convert's persona row: the voice to change into. My voices first (and the way
 * to make or manage them), then Kokoro's when installed.
 */
export function ConvertPersona({ voiceId, kokoroVoices, data, busy, onPick, onManage }: {
  voiceId?: string;
  kokoroVoices: SystemVoice[];
  data: ConvertVoices | null;
  busy?: boolean;
  onPick: (id: string) => void;
  onManage: () => void;
}) {
  const mine = data?.voices ?? [];
  const name = convertTargetName(voiceId, kokoroVoices, mine);
  return (
    <PhotoMenu
      label="Convert to"
      disabled={busy || !data}
      width={340}
      className="config-persona"
      triggerProps={{ 'data-voice-pick': true, 'data-config-persona': 'convert' }}
      trigger={<>
        <PersonaAvatar name={name ?? '?'} />
        <span className="flex min-w-0 flex-1 flex-col items-start">
          <span className="config-persona-name max-w-full truncate">{name ?? 'Choose a voice'}</span>
          <span className="config-persona-line max-w-full truncate">{name ? 'Convert to this voice' : 'The voice the recording becomes'} · this computer</span>
        </span>
        <span className="ctl-caret shrink-0">▾</span>
      </>}
    >
      {(close) => <>
        <div role="group" aria-label="My voices">
          <div className="px-2 pt-2 text-2xs text-ink-faint">My voices</div>
          {mine.map((v) => (
            <OptionRow key={v.id} selected={v.id === voiceId} onPick={() => { close(); onPick(v.id); }} data-voice-option={v.id}>
              <span className="flex min-w-0 flex-col items-start"><span className="text-xs font-medium">{v.name}</span><span className="text-2xs text-ink-faint">{v.consent.basis === 'own' ? 'Your own voice' : 'With permission'}</span></span>
            </OptionRow>
          ))}
          <OptionRow selected={false} onPick={() => { close(); onManage(); }} data-voice-option="manage">
            <span className="text-xs font-medium">{mine.length ? 'Make or manage voices…' : 'Make a voice…'}</span>
          </OptionRow>
        </div>
        {kokoroVoices.length > 0 && <div role="group" aria-label="Kokoro">
          <div className="px-2 pt-2 text-2xs text-ink-faint">On this computer · Kokoro</div>
          {kokoroVoices.map((v) => (
            <OptionRow key={v.id} selected={v.id === voiceId} onPick={() => { close(); onPick(v.id); }} data-voice-option={v.id}>
              <span className="flex min-w-0 flex-col items-start"><span className="text-xs font-medium">{v.name}</span><span className="text-2xs text-ink-faint">{v.locale}</span></span>
            </OptionRow>
          ))}
        </div>}
      </>}
    </PhotoMenu>
  );
}
