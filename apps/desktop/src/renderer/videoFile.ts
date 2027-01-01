import React from 'react';
import { localMediaPath } from './localImages.js';

/** Recordings the player opens. The engine checks the same names, and the content (`files::read_video_part`). */
export const LOCAL_VIDEO_EXT = /\.(?:webm|mp4|m4v|mov|ogv)$/i;

export const localVideoPath = (src: string, basePath?: string): string | null => localMediaPath(src, LOCAL_VIDEO_EXT, basePath);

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
 * The whole recording, read in parts. Each part becomes a blob at once, which the
 * browser keeps outside the page and on disk when it is big, so the page itself
 * never holds more than one. A file that changes while it is read is started again
 * once, so two versions are never joined.
 */
export async function readVideo(path: string, { signal, onPart }: {
  signal?: AbortSignal; onPart?: (read: number, size: number) => void;
} = {}): Promise<Blob> {
  const read = window.nekko.readVideoPart;
  if (!read) throw new VideoError('unsupported');
  for (let attempt = 0; attempt < 2; attempt++) {
    const parts: Blob[] = [];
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
      const bytes = bytesOf(part.bytesBase64);
      if (!bytes.length && at < part.size) throw new VideoError('failed');
      parts.push(new Blob([bytes]));
      at += bytes.length;
      onPart?.(at, part.size);
      if (at >= part.size) return new Blob(parts, { type: part.mime });
    }
  }
  throw new VideoError('failed');
}

export type VideoState =
  /** Nothing is read until the person asks. */
  | { status: 'idle' }
  | { status: 'loading'; done: number }
  | { status: 'ready'; url: string }
  | { status: 'error'; reason: VideoError['reason'] };

/** A recording for a player, read once `asked`. Its memory goes with the player. */
export function useVideoFile(path: string, asked: boolean): VideoState {
  const [state, setState] = React.useState<VideoState>({ status: 'idle' });
  React.useEffect(() => {
    if (!asked) { setState({ status: 'idle' }); return; }
    const stop = new AbortController();
    let url = '';
    setState({ status: 'loading', done: 0 });
    readVideo(path, {
      signal: stop.signal,
      onPart: (read, size) => { if (read < size) setState({ status: 'loading', done: read / size }); },
    }).then((blob) => {
      if (stop.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setState({ status: 'ready', url });
    }, (error: unknown) => {
      if (!stop.signal.aborted) setState({ status: 'error', reason: error instanceof VideoError ? error.reason : 'failed' });
    });
    return () => { stop.abort(); if (url) URL.revokeObjectURL(url); };
  }, [path, asked]);
  return state;
}
