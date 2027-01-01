import React from 'react';
import { connectionAllowed } from '@nekko-agent/shared';
import { GfCloseIcon } from '../gentleface-icons.js';
import { useStore } from '../store.js';
import { tx, useTexts } from '../texts.js';
import type { VideoEmbed } from '../videoEmbeds.js';
import { VideoStage } from './VideoStage.js';

/**
 * A YouTube, TikTok or Instagram video, in the service's own player. Mounted only
 * after the person asks for it: that is the first request the service gets.
 */
export function VideoEmbedPlayer({ embed, href, title, onClose }: { embed: VideoEmbed; href: string; title: string; onClose: () => void }) {
  useTexts();
  const [expanded, setExpanded] = React.useState(false);
  const allowed = useStore((s) => connectionAllowed(s.settings?.connections, 'browser-pane'));
  const { service, src, tall } = embed;
  const openPage = () => { void window.nekko.openPath(href); };
  return <span className="artifact-card video-embed" data-video-embed={service} data-tall={tall || undefined} role="group" aria-label={tx('{service} video', { service })}>
    <span className="video-box">
      {allowed ? <VideoStage title={title} ratio={tall ? 9 / 16 : 16 / 9} expanded={expanded} onClose={() => setExpanded(false)}>
        {/* Its own origin, which the services' players need, is never the app's. YouTube and TikTok refuse a page that sends no referrer. */}
        <iframe src={src} title={title} className="video-fill" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
          allow="autoplay; encrypted-media; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin" data-video-frame />
      </VideoStage> : <span className="video-note" role="status">{tx('The in-app browser is off in Settings > Connections, so videos from the web stay off too.')}</span>}
    </span>
    <span className="flex flex-wrap items-center justify-end gap-2 p-2">
      {allowed && <button type="button" className="artifact-card-action min-h-7 px-2 text-xs" onClick={() => setExpanded(true)} data-video-expand>{tx('Expand')}</button>}
      <button type="button" className="artifact-card-action min-h-7 px-2 text-xs" onClick={openPage}>{tx('Open on {service}', { service })}</button>
      <button type="button" className="artifact-card-action inline-flex min-h-7 items-center px-2" aria-label={tx('Close video')} title={tx('Close video')} onClick={onClose}><GfCloseIcon className="h-3.5 w-3.5" /></button>
    </span>
  </span>;
}
