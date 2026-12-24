import React, { useSyncExternalStore } from 'react';
import { downloadBlob, pdfBlob } from './downloadTextFile.js';
import { placeOfChat } from '../chatPlace.js';
import { readRemoteOutput } from '../remoteArtifact.js';

// A receipt is history for this source in this profile, not a claim about the current revision.
type State = 'choosing' | 'reading' | number | 'saved' | 'started' | 'failed';
const states = new Map<string, State>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const keyFor = (path: string, remote?: string) => 'artifact-save:' + JSON.stringify([remote, path]);
function snapshot(key: string) {
  if (states.has(key)) return states.get(key);
  try { if (localStorage.getItem(key)) return 'saved'; } catch { /* Storage disabled. */ }
  return undefined;
}
function busy(state?: State) {
  return state === 'choosing' || state === 'reading' || typeof state === 'number';
}
export function useDownloading(path: string, remote?: string) {
  return useSyncExternalStore(subscribe, () => busy(states.get(keyFor(path, remote))), () => false);
}
export function DownloadStatus({ path, remote }: { path: string; remote?: string }) {
  const key = keyFor(path, remote);
  const state = useSyncExternalStore(subscribe, () => snapshot(key), () => undefined);
  const label = typeof state === 'number' ? 'Saving…' : state && {
    choosing: 'Choose where to save…', reading: 'Downloading…', saved: 'Downloaded on this device',
    started: 'Download started', failed: 'Download failed. Try again.',
  }[state];
  return <span role="status" className="block text-2xs text-ink-soft">{label}
    {busy(state) && <progress aria-label="Download progress" className="block h-1 w-full accent-current"
      value={typeof state === 'number' ? state : undefined} max={1} />}
  </span>;
}

async function original(path: string, text?: string, remote?: string) {
  if (text === undefined) {
    if (remote) {
      const file = await readRemoteOutput(remote, path, placeOfChat(remote));
      if (file.truncated) throw new Error('Incomplete file');
      if (file.kind === 'image' && file.imageDataUrl?.startsWith('data:image/')) {
        return (await fetch(file.imageDataUrl)).blob();
      }
      text = file.content;
    } else {
      const file = await window.nekko.readFile(path);
      if (!file.truncated && file.imageDataUrl?.startsWith('data:image/')) return (await fetch(file.imageDataUrl)).blob();
      if (file.truncated) throw new Error('Incomplete file');
      if (/\.pdf$/i.test(path) && file.pdfBase64) return pdfBlob(file.pdfBase64);
      if (!file.binary) text = file.content;
    }
  }
  if (text === undefined) throw new Error('Missing original');
  return new Blob([text], { type: /\.svg$/i.test(path) ? 'image/svg+xml' : 'text/plain;charset=utf-8' });
}

type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
export async function saveArtifact(path: string, text?: string, remote?: string, readBlob?: () => Promise<Blob>) {
  const key = keyFor(path, remote);
  const previous = snapshot(key);
  if (busy(previous)) return;
  function publish(state?: State) {
    if (state === undefined) states.delete(key);
    else states.set(key, state);
    listeners.forEach(notify => notify());
  }
  try {
    const host = window as Window & { showSaveFilePicker?: Picker };
    // Invoke under user activation, before waiting for a remote read.
    publish('choosing');
    const handle = await host.showSaveFilePicker?.({ suggestedName: path.split(/[\\/]/).pop() || 'artifact' });
    publish('reading');
    const blob = await (readBlob ? readBlob() : original(path, text, remote));
    if (!handle) {
      downloadBlob(path, blob);
      publish('started'); // A browser handoff has no completion event.
      return;
    }
    const stream = await handle.createWritable();
    try {
      const chunk = 256 * 1024;
      for (let offset = 0; offset < blob.size; offset += chunk) {
        await stream.write(blob.slice(offset, offset + chunk));
        publish(Math.min(1, (offset + chunk) / blob.size));
      }
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    try { localStorage.setItem(key, '1'); } catch { /* Keep the session receipt. */ }
    publish('saved');
  } catch (error) {
    if (states.get(key) === 'choosing' && (error as Error)?.name === 'AbortError') {
      publish(previous);
      return;
    }
    publish('failed');
    throw error;
  }
}
