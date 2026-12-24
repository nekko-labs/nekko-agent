import { useEffect, useRef, useState } from 'react';
import type { VoiceFfmpeg, VoicePackStatus } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { useVisibleInterval } from '../visibleInterval.js';
import { SettingsSection } from './SettingsSection.js';
import { tx, useTexts } from '../texts.js';

const mb = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

/** The voice packs' status, polled while visible (faster while one downloads). */
export function useVoicePacks(): [VoicePackStatus[] | null, (work: () => Promise<unknown>) => Promise<void>, string, VoiceFfmpeg | null] {
  const [packs, setPacks] = useState<VoicePackStatus[] | null>(null);
  const [ffmpeg, setFfmpeg] = useState<VoiceFfmpeg | null>(null);
  const [error, setError] = useState('');
  const take = (s: Awaited<ReturnType<typeof window.nekko.voicePacks>>) => { setPacks(s.packs); setFfmpeg(s.ffmpeg ?? null); };
  useVisibleInterval((live) => {
    window.nekko.voicePacks().then((s) => { if (live()) take(s); }).catch((e: Error) => { if (live()) setError(e.message); });
  }, 1000, { immediate: true });
  const act = async (work: () => Promise<unknown>) => {
    setError('');
    try { await work(); take(await window.nekko.voicePacks()); } catch (e) { setError((e as Error).message); }
  };
  return [packs, act, error, ffmpeg];
}

const FFMPEG_SOURCE: Record<VoiceFfmpeg['source'], string> = {
  setting: 'chosen below',
  system: 'found on this computer',
  pack: 'downloaded LGPL build',
};

/** Which ffmpeg Voice runs, and a path to one of the user's own. */
export function FfmpegRow({ ffmpeg }: { ffmpeg: VoiceFfmpeg | null }) {
  const chosen = useStore((s) => s.settings?.voice?.ffmpegPath);
  const pushToast = useStore((s) => s.pushToast);
  const save = async (path: string | undefined) => {
    try { const next = await window.nekko.updateSettings({ voice: { ...useStore.getState().settings?.voice, ffmpegPath: path } }); useStore.setState({ settings: next }); }
    catch (e) { pushToast('error', (e as Error).message); }
  };
  return <FfmpegRowView ffmpeg={ffmpeg} chosen={chosen} save={save} />;
}

export function FfmpegRowView({ ffmpeg, chosen, save }: { ffmpeg: VoiceFfmpeg | null; chosen?: string; save: (path: string | undefined) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? chosen ?? '';
  return (
    <div className="mt-(--q-inline) flex flex-col gap-1 px-0" data-ffmpeg-row>
      <p className="text-sm font-medium">ffmpeg</p>
      <p className="text-xs text-ink-faint" data-ffmpeg-in-use>
        {ffmpeg ? <>{tx('In use:')} <span className="font-mono text-ink-soft">{ffmpeg.path}</span> ({FFMPEG_SOURCE[ffmpeg.source]}).</> : tx('None yet: MP3 files, edits and voice overs need it. Get the LGPL build above, or choose your own.')}
      </p>
      <div className="flex items-center gap-2">
        <input className="quiet-field min-w-0 flex-1 py-1 text-xs" aria-label={tx('Your own ffmpeg')} placeholder={tx('Find it automatically')} value={value}
          onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (draft !== null) { void save(draft.trim() || undefined); setDraft(null); } }} />
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void window.nekko.openFilesDialog().then((f) => { if (f[0]) void save(f[0]); })}>{tx('Choose…')}</button>
        {chosen && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => { setDraft(null); void save(undefined); }}>{tx('Clear')}</button>}
      </div>
      <p className="text-2xs text-ink-faint">{tx('Your own build can be any ffmpeg, GPL ones with x264 included. Nekko Agent runs it as a separate program and never links it.')}</p>
    </div>
  );
}

/** One pack's action: Get it, its progress and Cancel, or Remove. */
export function PackAction({ pack, act, compact, noun }: { pack: VoicePackStatus; act: (w: () => Promise<unknown>) => Promise<void>; compact?: boolean; /** What "Get" gets: "it" for one download, "them" for a set of voices. */ noun?: string }) {
  if (pack.installing && pack.finishing) {
    return <span className="text-xs text-ink-soft" data-pack-finishing={pack.id}>{tx('Setting up…')}</span>;
  }
  if (pack.installing) {
    return (
      <span className="flex items-center gap-2 text-xs text-ink-soft" data-pack-progress={pack.id}>
        <progress className="h-1.5 w-24" max={1} value={pack.progress} aria-label={tx('Download: {name}', { name: pack.label })} />
        {Math.round(pack.progress * 100)}%
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void act(() => window.nekko.voicePackCancel(pack.id))}>{tx('Cancel')}</button>
      </span>
    );
  }
  if (pack.installed) {
    return compact ? null : (
      <button type="button" className="btn btn-ghost quiet-row-action py-1 text-xs text-danger-text"
        onClick={() => { if (window.confirm(tx('Remove {name}? You can get it again later.', { name: pack.label }))) void act(() => window.nekko.voicePackRemove(pack.id)); }}>{tx('Remove')}</button>
    );
  }
  return <button type="button" className={`btn ${compact ? 'btn-primary' : 'btn-ghost'} py-1 text-xs`} data-pack-install={pack.id} onClick={() => void act(() => window.nekko.voicePackInstall(pack.id))}>{noun ? tx('Get {what}', { what: noun }) : tx('Get')}</button>;
}

/**
 * A pack's offer inside a task's panel: shown until the pack is installed,
 * with its size and licence, and its progress while it downloads.
 */
function PackSetupCard({ id, glyph, title, line, onInstalled }: { id: string; glyph: string; title: string; line: (pack: VoicePackStatus) => string; onInstalled?: () => void }) {
  const [packs, act, error] = useVoicePacks();
  const pack = packs?.find((p) => p.id === id);
  const was = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (pack?.installed && was.current === false) onInstalled?.();
    if (pack) was.current = pack.installed;
  }, [pack?.installed]);
  if (!pack || pack.installed) return null;
  return (
    <div className="flex flex-col gap-1" data-pack-setup={id}>
      <div className="flex items-center gap-3 rounded-lg bg-wash px-2 py-1.5">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent">{glyph}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-ink">{title}</span>
          <span className="block text-2xs text-ink-faint">{line(pack)}</span>
        </span>
        <PackAction pack={pack} act={act} compact />
      </div>
      {(pack.error || error) && <p role="alert" className="text-2xs text-danger-text">{pack.error || error}</p>}
    </div>
  );
}

/** The Kokoro offer for the voice row. */
export function KokoroSetupCard({ onInstalled }: { onInstalled?: () => void } = {}) {
  return <PackSetupCard id="kokoro" glyph="K" title={tx('Kokoro voices')} line={(p) => `26 natural English voices, on this computer · ${mb(p.bytes)} · ${p.licence}`} onInstalled={onInstalled} />;
}

/** The Transcribe offer: speech and speaker models, on this computer. */
export function TranscribeSetupCard({ onInstalled }: { onInstalled?: () => void } = {}) {
  return <PackSetupCard id="transcribe" glyph="T" title={tx('Transcribe models')} line={(p) => `Speech, timestamps and who is speaking, on this computer · ${mb(p.bytes)} · ${p.licence}`} onInstalled={onInstalled} />;
}

/** Settings: every voice download, its size, licence and notice, with Get and Remove. */
export function VoicePacksSection() {
  useTexts();
  const [packs, act, error, ffmpeg] = useVoicePacks();
  return (
    <SettingsSection id="voice-packs" title={tx('Voice downloads')} aria-label={tx('Voice downloads')}>
      <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('What Voice chats run on. Each download is pinned and checked before it is used, and runs only on this computer.')}</p>
      <ul className="-mx-2 mt-(--q-inline)">
        {(packs ?? []).map((pack) => (
          <li key={pack.id} className="quiet-row min-h-(--q-row) flex-wrap gap-2 px-2!" data-quiet-row data-voice-pack={pack.id}>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{pack.label}{pack.installed && <span className="ml-2 text-xs font-normal text-ink-soft">{tx('Ready')}</span>}</p>
              <p className="mt-(--q-tight) text-xs text-ink-faint">{mb(pack.bytes)} · {pack.licence} · {pack.version}</p>
              <p className="mt-(--q-tight) text-2xs text-ink-faint">{pack.notice}</p>
              {pack.error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{pack.error}</p>}
            </div>
            <PackAction pack={pack} act={act} />
          </li>
        ))}
        {packs?.length === 0 && <li className="px-2 py-(--q-inline) text-xs text-ink-faint">{tx('No voice downloads are available for this computer yet.')}</li>}
        {!packs && <li className="px-2 py-(--q-inline) text-xs text-ink-faint">{tx('Checking voice downloads…')}</li>}
      </ul>
      <FfmpegRow ffmpeg={ffmpeg} />
      {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
    </SettingsSection>
  );
}
