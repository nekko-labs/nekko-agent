import { useEffect, useRef, useState } from 'react';
import type { VoicePackStatus } from '@nekko-agent/shared';
import { useVisibleInterval } from '../visibleInterval.js';
import { SettingsSection } from './SettingsSection.js';

const mb = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

/** The voice packs' status, polled while visible (faster while one downloads). */
export function useVoicePacks(): [VoicePackStatus[] | null, (work: () => Promise<unknown>) => Promise<void>, string] {
  const [packs, setPacks] = useState<VoicePackStatus[] | null>(null);
  const [error, setError] = useState('');
  useVisibleInterval((live) => {
    window.nekko.voicePacks().then((s) => { if (live()) setPacks(s.packs); }).catch((e: Error) => { if (live()) setError(e.message); });
  }, 1000, { immediate: true });
  const act = async (work: () => Promise<unknown>) => {
    setError('');
    try { await work(); setPacks((await window.nekko.voicePacks()).packs); } catch (e) { setError((e as Error).message); }
  };
  return [packs, act, error];
}

/** One pack's action: Get it, its progress and Cancel, or Remove. */
export function PackAction({ pack, act, compact }: { pack: VoicePackStatus; act: (w: () => Promise<unknown>) => Promise<void>; compact?: boolean }) {
  if (pack.installing) {
    return (
      <span className="flex items-center gap-2 text-xs text-ink-soft" data-pack-progress={pack.id}>
        <progress className="h-1.5 w-24" max={1} value={pack.progress} aria-label={`${pack.label} download`} />
        {Math.round(pack.progress * 100)}%
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => void act(() => window.nekko.voicePackCancel(pack.id))}>Cancel</button>
      </span>
    );
  }
  if (pack.installed) {
    return compact ? null : (
      <button type="button" className="btn btn-ghost quiet-row-action py-1 text-xs text-danger-text"
        onClick={() => { if (window.confirm(`Remove ${pack.label}? You can get it again later.`)) void act(() => window.nekko.voicePackRemove(pack.id)); }}>Remove</button>
    );
  }
  return <button type="button" className={`btn ${compact ? 'btn-primary' : 'btn-ghost'} py-1 text-xs`} data-pack-install={pack.id} onClick={() => void act(() => window.nekko.voicePackInstall(pack.id))}>Get {compact ? 'them' : 'it'}</button>;
}

/**
 * The Kokoro offer for the voice row: shown until the pack is installed, with
 * its size and licence, and its progress while it downloads.
 */
export function KokoroSetupCard({ onInstalled }: { onInstalled?: () => void } = {}) {
  const [packs, act, error] = useVoicePacks();
  const kokoro = packs?.find((p) => p.id === 'kokoro');
  const was = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (kokoro?.installed && was.current === false) onInstalled?.();
    if (kokoro) was.current = kokoro.installed;
  }, [kokoro?.installed]);
  if (!kokoro || kokoro.installed) return null;
  return (
    <div className="flex flex-col gap-1" data-kokoro-setup>
      <div className="flex items-center gap-3 rounded-lg bg-wash px-2 py-1.5">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent">K</span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs text-ink">Kokoro voices</span>
          <span className="block text-2xs text-ink-faint">26 natural English voices, on this computer · {mb(kokoro.bytes)} · {kokoro.licence}</span>
        </span>
        <PackAction pack={kokoro} act={act} compact />
      </div>
      {(kokoro.error || error) && <p role="alert" className="text-2xs text-danger-text">{kokoro.error || error}</p>}
    </div>
  );
}

/** Settings: every voice download, its size, licence and notice, with Get and Remove. */
export function VoicePacksSection() {
  const [packs, act, error] = useVoicePacks();
  return (
    <SettingsSection id="voice-packs" title="Voice downloads" aria-label="Voice downloads">
      <p className="mt-(--q-tight) text-xs text-ink-faint">What Voice chats run on. Each download is pinned and checked before it is used, and runs only on this computer.</p>
      <ul className="-mx-2 mt-(--q-inline)">
        {(packs ?? []).map((pack) => (
          <li key={pack.id} className="quiet-row min-h-(--q-row) flex-wrap gap-2 px-2!" data-quiet-row data-voice-pack={pack.id}>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{pack.label}{pack.installed && <span className="ml-2 text-xs font-normal text-ink-soft">Ready</span>}</p>
              <p className="mt-(--q-tight) text-xs text-ink-faint">{mb(pack.bytes)} · {pack.licence} · {pack.version}</p>
              <p className="mt-(--q-tight) text-2xs text-ink-faint">{pack.notice}</p>
              {pack.error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{pack.error}</p>}
            </div>
            <PackAction pack={pack} act={act} />
          </li>
        ))}
        {packs?.length === 0 && <li className="px-2 py-(--q-inline) text-xs text-ink-faint">No voice downloads are available for this computer yet.</li>}
        {!packs && <li className="px-2 py-(--q-inline) text-xs text-ink-faint">Checking voice downloads…</li>}
      </ul>
      {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
    </SettingsSection>
  );
}
