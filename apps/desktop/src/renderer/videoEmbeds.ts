/**
 * Links to a video on YouTube, TikTok or Instagram, and the page each service
 * offers for showing it elsewhere. Only the address is read here; nothing is
 * requested until the person plays it. The address of the player is built from
 * the video's id alone, so nothing else in a link reaches the frame.
 */
export interface VideoEmbed {
  service: 'YouTube' | 'TikTok' | 'Instagram';
  src: string;
  /** Taller than wide (Shorts, TikTok, Reels). */
  tall: boolean;
}

/** `t=90`, `t=90s` or `t=1h2m3s`, in seconds. */
function startAt(value: string | null): number {
  const m = /^(?:(\d{1,2})h)?(?:(\d{1,3})m)?(?:(\d{1,6})s?)?$/.exec(value ?? '');
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

export function videoEmbed(href: string): VideoEmbed | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|music)\./, '');
  const path = url.pathname;

  if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const named = host === 'youtu.be' ? /^\/([^/]+)\/?$/.exec(path) : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(path);
    const id = named?.[1] ?? (host === 'youtube.com' && /^\/watch\/?$/.test(path) ? url.searchParams.get('v') : null);
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    const start = startAt(url.searchParams.get('t') ?? url.searchParams.get('start'));
    return { service: 'YouTube', tall: path.startsWith('/shorts/'), src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0${start ? `&start=${start}` : ''}` };
  }
  if (host === 'tiktok.com') {
    // A short link (vm.tiktok.com/x, /t/x) doesn't say which video it is until it is opened.
    const id = /^\/(?:@[\w.-]+\/video|embed\/v2|player\/v1)\/(\d{6,24})\/?$/.exec(path)?.[1];
    return id ? { service: 'TikTok', tall: true, src: `https://www.tiktok.com/player/v1/${id}?autoplay=1&rel=0` } : null;
  }
  if (host === 'instagram.com') {
    const m = /^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]{5,40})\/?$/.exec(path);
    return m ? { service: 'Instagram', tall: true, src: `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/embed/` } : null;
  }
  return null;
}
