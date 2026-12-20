import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { DownloadJob, EngineStatus, LocalModel, ModelFolderStatus, ProviderConfig, Recommendations } from '@nekko-agent/shared';
import { PROVIDER_DEFAULTS } from '@nekko-agent/shared';
import { foundModels, type FoundModel, type FoundServer } from './modelsSetup.js';

export interface ModelsData {
  /** `null` while the engine answers; `'failed'` when it could not. */
  recs: Recommendations | null | 'failed';
  /** Models other apps keep, found by the engine's folder scan. `null` while it reads. */
  found: FoundModel[] | null;
  /** Servers already running on this computer. `null` while probing. */
  servers: FoundServer[] | null;
  models: LocalModel[];
  status: EngineStatus | null;
  refresh: () => Promise<void>;
}

/**
 * What the two model steps read from the engine, once each: the machine's
 * recommendations, the models the library found in Ollama's, LM Studio's, Jan's
 * and the other known folders (the engine seeds its folder list from them on
 * first start, so they are already in `engineModels`), and the servers running
 * on localhost. Nothing is written.
 */
export function useModelsData(): ModelsData {
  const [recs, setRecs] = useState<Recommendations | null | 'failed'>(null);
  const [found, setFound] = useState<FoundModel[] | null>(null);
  const [servers, setServers] = useState<FoundServer[] | null>(null);
  const [models, setModels] = useState<LocalModel[]>([]);
  const [status, setStatus] = useState<EngineStatus | null>(null);

  const refresh = useCallback(async () => {
    const [m, report, s] = await Promise.all([
      window.nekko.engineModels().catch(() => [] as LocalModel[]),
      window.nekko.engineFolders().catch(() => null),
      window.nekko.engineStatus().catch(() => null),
    ]);
    // An engine that answers with nothing still finishes the look: no models, rather than a page that waits forever.
    const list = Array.isArray(m) ? m : [];
    setModels(list);
    setFound(foundModels(list, (Array.isArray(report?.folders) ? report.folders : []) as ModelFolderStatus[]));
    if (s) setStatus(s);
  }, []);

  useEffect(() => {
    let live = true;
    void refresh();
    window.nekko.machineRecommendations().then((r) => live && setRecs(r ?? 'failed')).catch(() => live && setRecs('failed'));
    window.nekko
      .probeProviders()
      .then((list: ProviderConfig[]) => live && setServers((Array.isArray(list) ? list : []).map((c) => ({ id: c.id, label: PROVIDER_DEFAULTS[c.kind]?.label ?? c.label, baseUrl: c.baseUrl, config: c }))))
      .catch(() => live && setServers([]));
    return () => {
      live = false;
    };
  }, [refresh]);

  return { recs, found, servers, models, status, refresh };
}

/** How long a model page may hold setup's buttons back while it loads; after this they show anyway. */
export const LOADING_GRACE_MS = 10_000;

/**
 * Whether a page should still count as loading: `loading`, but never for longer than `graceMs`, so an
 * engine that never answers cannot leave someone in setup with no way on.
 */
export function useStillLoading(loading: boolean, graceMs = LOADING_GRACE_MS): boolean {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setExpired(true), graceMs);
    return () => clearTimeout(t);
  }, [graceMs]);
  return loading && !expired;
}

/**
 * Tells setup whether this page is still loading, and that it isn't once the page goes.
 * A layout effect, so the buttons are hidden before the page is first drawn rather than
 * showing for one frame.
 */
export function useReportBusy(busy: boolean, onBusy?: (busy: boolean) => void): void {
  useLayoutEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);
  useLayoutEffect(() => () => onBusy?.(false), [onBusy]);
}

/** The engine's downloads, kept current: pushed when they change, read every few seconds as a backstop. */
export function useDownloads(intervalMs = 2000): DownloadJob[] {
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  useEffect(() => {
    let live = true;
    const read = () => window.nekko.engineDownloads().then((j) => live && Array.isArray(j) && setJobs(j)).catch(() => undefined);
    void read();
    const t = setInterval(read, intervalMs);
    const off = window.nekko.onDownloadsUpdated((j) => live && setJobs(j));
    return () => {
      live = false;
      clearInterval(t);
      off();
    };
  }, [intervalMs]);
  return jobs;
}
