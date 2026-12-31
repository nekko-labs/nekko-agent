import React from 'react';
import { tx, useTexts } from '../texts.js';

type Choice = 'always' | 'ignore' | null;
const changed = 'nekko-image-source-change';

// Never trust sibling domains, different ports, or insecure schemes by association.
export function imageSource(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.host : null;
  } catch { return null; }
}

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener('storage', refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener('storage', refresh);
  };
}

export function useImageSource(url?: string) {
  const host = url && imageSource(url);
  const key = 'nekko.chat.imageSource:' + host;
  const [failed, setFailed] = React.useState(false);
  const choice = React.useSyncExternalStore(subscribe, (): Choice => {
    if (!host) return null;
    try {
      const value = localStorage.getItem(key);
      return value === 'always' || value === 'ignore' ? value : null;
    } catch { return null; }
  }, () => null);
  function save(value: Choice) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      setFailed(false);
      window.dispatchEvent(new Event(changed));
    } catch { setFailed(true); }
  }
  return { host, choice, save, failed };
}

export function ImageChoices({ source, load }: { source: ReturnType<typeof useImageSource>; load?: () => void }) {
  useTexts();
  const questionId = React.useId();
  const { host, choice, save, failed } = source;
  return <span className="flex flex-wrap items-center justify-center gap-1 text-xs">
    {load && choice !== 'ignore' && <button type="button" className="btn btn-outline h-7 px-3 text-xs" onClick={load}>{tx('Load image')}</button>}
    {host && !choice && <span role="group" aria-labelledby={questionId} className="flex w-full flex-wrap items-center justify-center gap-1 text-center">
      <span id={questionId} className="text-ink-soft">Automatically load images from this source?</span>
      <span className="inline-flex items-center gap-1">
        <button type="button" className="btn btn-ghost h-7 px-2 text-xs" title={'Automatically load images from ' + host + ' in all chats on this device'} onClick={() => save('always')}>Always load</button>
        <button type="button" className="btn btn-ghost h-7 px-2 text-xs" title={'Block images from ' + host + ' in all chats on this device'} onClick={() => save('ignore')}>Ignore</button>
      </span>
    </span>}
    {choice && <>
      <span>{choice === 'ignore' ? 'Ignored' : 'Always load'}</span>
      <button type="button" className="btn btn-ghost h-7 px-2 text-xs" title={'Reset image preference for ' + host} onClick={() => save(null)}>Reset</button>
    </>}
    {failed && <span role="alert">Could not save your image preference.</span>}
  </span>;
}
