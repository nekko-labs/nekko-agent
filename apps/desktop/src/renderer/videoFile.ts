import React from 'react';
import { localMediaPath } from './localImages.js';

/** Recordings the player opens. The engine checks the same names, and the content (`files::read_video_part`). */
export const LOCAL_VIDEO_EXT = /\.(?:webm|mp4|m4v|mov|ogv)$/i;

export const localVideoPath = (src: string, basePath?: string): string | null => localMediaPath(src, LOCAL_VIDEO_EXT, basePath);

/** Up to this size a recording is read as its card comes into view; a bigger one waits for Play. */
export const AUTO_LOAD_BYTES = 32_000_000;
/** More than this is opened in the computer's own player instead. */
export const MAX_VIDEO_BYTES = 1_000_000_000;

export class VideoError extends Error {
  constructor(readonly reason: 'missing' | 'unsupported' | 'too-large' | 'failed') { super(reason); }
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/**
 * The whole recording, read in parts so no single message holds it. Null when it
 * is over `limit`: the caller asks the person first. A file that changes while it
 * is read is started again once, so two versions are never joined.
 */
export async function readVideo(path: string, { signal, onPart, limit = Infinity }: {
  signal?: AbortSignal; onPart?: (read: number, size: number) => void; limit?: number;
} = {}): Promise<Blob | null> {
  const read = window.nekko.readVideoPart;
  if (!read) throw new VideoError('unsupported');
  for (let attempt = 0; attempt < 2; attempt++) {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let at = 0;
    let version = '';
    for (;;) {
      const part = await read(path, at);
      signal?.throwIfAborted();
      if (part.state !== 'ok') throw new VideoError(part.state);
      if (part.size > MAX_VIDEO_BYTES) throw new VideoError('too-large');
      const now = `${part.size}:${part.modified}`;
      if (version && now !== version) break;
      version = now;
      if (part.size > limit) { onPart?.(0, part.size); return null; }
      const bytes = bytesOf(part.bytesBase64);
      if (!bytes.length && at < part.size) throw new VideoError('failed');
      parts.push(bytes);
      at += bytes.length;
      onPart?.(at, part.size);
      if (at >= part.size) return new Blob(parts, { type: part.mime });
    }
  }
  throw new VideoError('failed');
}

export type VideoState =
  | { status: 'idle' }
  | { status: 'loading'; done: number }
  /** Too big to read without being asked. */
  | { status: 'waiting'; size: number }
  | { status: 'ready'; url: string }
  | { status: 'error'; reason: VideoError['reason'] };

/** A recording for a player: read once `near`, or after `load()` when it is big. Its memory goes with the player. */
export function useVideoFile(path: string, near: boolean): [VideoState, load: () => void] {
  const [asked, setAsked] = React.useState(0);
  const [state, setState] = React.useState<VideoState>({ status: 'idle' });
  React.useEffect(() => {
    if (!near) return;
    const stop = new AbortController();
    let url = '';
    setState({ status: 'loading', done: 0 });
    let size = 0;
    readVideo(path, {
      signal: stop.signal,
      limit: asked ? Infinity : AUTO_LOAD_BYTES,
      onPart: (read, total) => { size = total; if (read < total) setState({ status: 'loading', done: read / total }); },
    }).then((blob) => {
      if (stop.signal.aborted) return;
      if (!blob) { setState({ status: 'waiting', size }); return; }
      url = URL.createObjectURL(blob);
      setState({ status: 'ready', url });
    }, (error: unknown) => {
      if (!stop.signal.aborted) setState({ status: 'error', reason: error instanceof VideoError ? error.reason : 'failed' });
    });
    return () => { stop.abort(); if (url) URL.revokeObjectURL(url); };
  }, [path, near, asked]);
  return [state, () => setAsked((n) => n + 1)];
}
