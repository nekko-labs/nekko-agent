import React from 'react';
import { useChatPlace } from '../chatPlace.js';
import { GfPlayCircleIcon } from '../gentleface-icons.js';
import { useStore } from '../store.js';
import { tx, useTexts } from '../texts.js';
import { readVideo, useVideoFile, type VideoError } from '../videoFile.js';
import { ChatArtifactFooter, DownloadArtifactButton, OpenArtifactButton } from './ChatArtifactFooter.js';
import { MarkdownSandbox } from './Markdown.js';
import { VideoStage } from './VideoStage.js';

/** Whether this page can hand a file to the computer's own apps: the desktop app can, a browser can't. Null until known. */
function useOpensFiles(needed: boolean): boolean | null {
  const [opens, setOpens] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (!needed) return;
    let live = true;
    void window.nekko.getAppInfo().then((info) => { if (live) setOpens(info.edition !== 'web'); }, () => {});
    return () => { live = false; };
  }, [needed]);
  return opens;
}

function problem(reason: VideoError['reason']): string {
  return reason === 'missing' ? tx('File not found')
    : reason === 'unsupported' ? tx("This video can't be played here.")
    : reason === 'too-large' ? tx('This video is over 1 GB, too big to play here.')
    : tx('Could not read the video');
}

/**
 * The player for a recording on this computer. Nothing of the file is read until
 * the person presses Play or Expand, or opens it beside the chat. It plays from
 * memory: the page never gets an address it could read other files from.
 */
export function LocalVideo({ path, title, expanded, onClose, onProblem, fill }: {
  path: string; title: string; expanded?: boolean; onClose?: () => void;
  /** Why it can't play here, or null once it can. */
  onProblem?: (reason: VideoError['reason'] | null) => void;
  /** Fills a file pane, which the person opened, instead of a card. */
  fill?: boolean;
}) {
  useTexts();
  const video = React.useRef<HTMLVideoElement>(null);
  const [played, setPlayed] = React.useState('');
  const asked = played === path || !!expanded;
  React.useEffect(() => { if (expanded) setPlayed(path); }, [expanded, path]);
  const state = useVideoFile(path, !!fill || asked);
  const [broken, setBroken] = React.useState(false);
  const [ratio, setRatio] = React.useState(16 / 9);
  React.useEffect(() => { setBroken(false); }, [path]);

  const reason = broken ? 'unsupported' : state.status === 'error' ? state.reason : null;
  const opensFiles = useOpensFiles(!!reason && reason !== 'missing');
  const tell = React.useRef(onProblem);
  tell.current = onProblem;
  React.useEffect(() => { tell.current?.(reason); }, [reason]);

  const ready = (v: HTMLVideoElement) => {
    if (v.videoWidth && v.videoHeight) setRatio(v.videoWidth / v.videoHeight);
    const start = () => { v.currentTime = 0; if (asked) void v.play().catch(() => {}); };
    if (Number.isFinite(v.duration)) { if (asked) start(); return; }
    // A screen recording is often saved without its length, which leaves the player no
    // timeline. Going past the end makes the browser work it out.
    v.addEventListener('seeked', start, { once: true });
    v.currentTime = 1e9;
  };

  const body = reason ? <span className="video-note" role="status">{problem(reason)}{opensFiles === false && <span>{tx('Open this chat in the desktop app to play it in another app.')}</span>}</span>
    : state.status === 'ready' ? <video ref={video} src={state.url} controls controlsList="nodownload" playsInline preload="metadata" aria-label={title} className="video-fill"
      onLoadedMetadata={(e) => ready(e.currentTarget)} onError={() => setBroken(true)} />
    : state.status === 'idle' ? <button type="button" className="video-play" aria-label={tx('Play {title}', { title })} onClick={() => setPlayed(path)} data-video-play>
      <GfPlayCircleIcon className="h-8 w-8" />
    </button>
    : <span className="video-note" role="status">{tx('Loading video…')}
      {state.status === 'loading' && state.done > 0 && <span className="video-progress" aria-hidden><span style={{ transform: `scaleX(${state.done})` }} /></span>}
    </span>;
  return <span className={fill ? 'video-pane' : 'video-box'} data-video-state={broken ? 'error' : state.status}>
    <VideoStage title={title} ratio={ratio} expanded={!!expanded} onClose={onClose ?? (() => {})}>{body}</VideoStage>
  </span>;
}

/** A recording a reply links: plays in the chat, and Expand fills the window with it. */
export function VideoCard({ path, title, sessionId, away = false }: { path: string; title: string; sessionId?: string; away?: boolean }) {
  useTexts();
  const sandbox = React.useContext(MarkdownSandbox);
  const { name } = useChatPlace(sessionId ?? '');
  const [expanded, setExpanded] = React.useState(false);
  const filename = path.split(/[\\/]/).at(-1)!;
  const here = !sandbox && !away;
  const [stuck, setStuck] = React.useState<VideoError['reason'] | null>(null);
  const opensFiles = useOpensFiles(!!stuck && stuck !== 'missing');
  return <span className="artifact-card video-card flex min-w-0 flex-col overflow-hidden" role="group" aria-label={title} data-video-card>
    {here ? <LocalVideo path={path} title={title} expanded={expanded} onClose={() => setExpanded(false)} onProblem={setStuck} />
      : <span className="video-box"><span className="video-note">{sandbox ? tx('Host file previews are unavailable in Sandbox')
        : tx('This recording is on {device}. Open the chat there to play it.', { device: name || tx('Another computer') })}</span></span>}
    <ChatArtifactFooter title={title} filename={filename} copySource={here ? { path } : undefined} actions={here && stuck !== 'missing' && <>
      {!stuck && <button type="button" className="artifact-card-action min-h-7 px-2 text-xs" aria-label={tx('Expand {title}', { title })} onClick={() => setExpanded(true)} data-video-expand>{tx('Expand')}</button>}
      <span className="flex items-center gap-2">
        {!stuck && <OpenArtifactButton filename={filename} onOpen={() => useStore.getState().openFilePane(path, sessionId)} />}
        {stuck && opensFiles && <button type="button" className="artifact-card-action min-h-7 px-2 text-xs" onClick={() => void window.nekko.openPath(path)} data-video-open-file>{tx('Open file')}</button>}
        {stuck !== 'too-large' && <DownloadArtifactButton path={path} filename={filename} blob={() => readVideo(path)} />}
      </span>
    </>} />
  </span>;
}
