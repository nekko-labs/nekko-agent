import { useEffect, useState } from 'react';
import type { OcrStatus } from '@nekko-agent/shared';
import { useVisibleInterval } from './visibleInterval.js';

/** The optional model that reads scans and photos, kept current while `on`. */
export function useOcr(on = true) {
  const [status, setStatus] = useState<OcrStatus | null>(null);
  const [error, setError] = useState('');
  useVisibleInterval((live) => {
    window.nekko.ocrStatus().then((s) => { if (live()) setStatus(s); }, () => {});
  }, on ? (status?.installing ? 1000 : 5000) : null, { immediate: true, deps: [on, status?.installing] });
  useEffect(() => { if (!on) setError(''); }, [on]);
  const act = async (work: () => Promise<unknown>) => {
    setError('');
    try { await work(); setStatus(await window.nekko.ocrStatus()); }
    catch (e) { setError((e as Error).message); }
  };
  return {
    status,
    error: error || status?.error || '',
    /** `auto`: a file needs it and the user chose not to be asked; the daemon decides. */
    install: (auto = false) => act(() => auto ? window.nekko.ocrInstall({ auto }) : window.nekko.ocrInstall()),
    cancel: () => act(() => window.nekko.ocrCancelInstall()),
    uninstall: () => act(() => window.nekko.ocrUninstall()),
  };
}

/** What an install under way is doing. */
export const ocrProgress = (s: OcrStatus): string =>
  s.engine ? 'Installing llama.cpp first…' : `Downloading… ${Math.floor(s.progress * 100)}%`;
