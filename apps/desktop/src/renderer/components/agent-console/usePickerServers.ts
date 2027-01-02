import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computerIdOf, type ComputerStatus, type EngineStatus, type GpuStats, type LoadParams, type ProviderConfig, type ResidentModel, type SystemStats } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { unqualify } from '../../computerChoices.js';
import { ENGINE_PROVIDER_ID, loadLocalModel, noteLocalModelsUsed } from '../engine/localModelShortcuts.js';
import { tx } from '../../texts.js';

const MIB = 1024 * 1024;
const HERE_MS = 2000;
const AWAY_MS = 5000;

/** The Model Server behind a provider: this computer's, or a connected computer's. */
export type PickerServerRef = { id: 'here' } | { id: string; computerId: string };

/**
 * Which Nekko Model Server answers for a provider. A chat on another computer
 * names that computer's providers `@computer:id`; a connected computer's
 * server also shows here as a provider of its own (`computerId`).
 */
export function serverOf(p: Pick<ProviderConfig, 'id' | 'computerId'>): PickerServerRef | null {
  const away = computerIdOf(p.id);
  if (away) return unqualify(away, p.id) === ENGINE_PROVIDER_ID ? { id: away, computerId: away } : null;
  if (p.computerId) return { id: p.computerId, computerId: p.computerId };
  return p.id === ENGINE_PROVIDER_ID ? { id: 'here' } : null;
}

/** One kind of memory as it is now. `shared`: the GPU's part of the RAM beside it (a Mac), not memory of its own. */
export interface MemoryPool { key: 'vram' | 'ram'; label: string; totalBytes: number; usedBytes: number; shared?: boolean }

export function memoryPools(gpu: GpuStats | null | undefined, system: SystemStats | null | undefined): MemoryPool[] {
  return [
    ...(gpu && gpu.totalMB > 0 ? [{ key: 'vram' as const, label: 'VRAM', totalBytes: gpu.totalMB * MIB, usedBytes: gpu.usedMB * MIB, ...(gpu.unified ? { shared: true } : {}) }] : []),
    ...(system && system.memTotalMB > 0 ? [{ key: 'ram' as const, label: 'RAM', totalBytes: system.memTotalMB * MIB, usedBytes: system.memUsedMB * MIB }] : []),
  ];
}

export interface PickerServer {
  running: boolean;
  resident: Map<string, ResidentModel>;
  /** Loads on their way in, 0 to 1 when the engine says how far. */
  loading: Map<string, number | undefined>;
  pools: MemoryPool[];
  /** That computer keeps its Model Server's choices to itself. */
  locked: boolean;
}

export type LoadState = 'loaded' | 'loading' | 'unloading' | 'idle';

const busyKey = (server: string, model: string) => `${server}::${model}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * What every Model Server in the picker holds right now, and loading and
 * unloading on each. Read only while the picker shows.
 */
export function usePickerServers(providers: readonly ProviderConfig[], on: boolean, onChanged: (providerId: string) => void) {
  const computers: ComputerStatus[] = useStore((s) => s.computers);
  const [servers, setServers] = useState<Record<string, PickerServer>>({});
  const [busy, setBusy] = useState<Record<string, 'loading' | 'unloading'>>({});
  const ids = useMemo(() => [...new Set(providers.map((p) => serverOf(p)?.id).filter((id): id is string => !!id))].sort().join('\n'), [providers]);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const read = useCallback(async (id: string) => {
    const here = id === 'here';
    const [status, stats] = await Promise.all([
      (here ? window.nekko.engineStatus() : window.nekko.computerEngineStatus(id)).catch(() => null) as Promise<Partial<EngineStatus> | null>,
      here
        ? Promise.all([window.nekko.getGpuStats?.().catch(() => null), window.nekko.getSystemStats?.().catch(() => null)]).then(([gpu, system]) => ({ gpu, system }))
        : window.nekko.computerStats(id).catch(() => null),
    ]);
    if (!alive.current) return;
    setServers((prev) => {
      const pools = memoryPools(stats?.gpu, stats?.system);
      const was = prev[id];
      if (!status && !was) return prev;
      return { ...prev, [id]: {
        running: status ? !!status.running : was!.running,
        resident: status ? new Map((status.resident ?? []).map((r) => [r.id, r])) : was!.resident,
        loading: status ? new Map((status.loading ?? []).map((l) => [l.id, l.progress])) : was!.loading,
        // A hidden window answers with nothing: keep the last reading.
        pools: pools.length ? pools : was?.pools ?? [],
        locked: !here && (status?.settings as { clientModelSettings?: boolean } | undefined)?.clientModelSettings === false,
      } };
    });
  }, []);

  useEffect(() => {
    if (!on || !ids) return;
    const timers = ids.split('\n').map((id) => {
      void read(id);
      return setInterval(() => { if (!document.hidden) void read(id); }, id === 'here' ? HERE_MS : AWAY_MS);
    });
    return () => timers.forEach(clearInterval);
  }, [on, ids, read]);

  const act = async (p: ProviderConfig, modelId: string, doing: 'loading' | 'unloading', work: () => Promise<{ ok?: boolean; message?: string } | null | undefined>) => {
    const server = serverOf(p);
    if (!server) return false;
    const key = busyKey(server.id, modelId);
    setBusy((prev) => ({ ...prev, [key]: doing }));
    let ok = false;
    try {
      const result = await work();
      ok = result?.ok !== false;
      if (!ok) useStore.getState().pushToast('error', result?.message ?? (doing === 'loading' ? tx("Couldn't load the model.") : tx("Couldn't unload the model.")));
    } catch (e) { useStore.getState().pushToast('error', message(e)); }
    // The status first, then the optimistic mark goes, so the row moves once.
    await read(server.id);
    if (alive.current) setBusy(({ [key]: _done, ...rest }) => rest);
    onChanged(p.id);
    return ok;
  };

  return {
    of: (p: ProviderConfig): PickerServer | undefined => { const s = serverOf(p); return s ? servers[s.id] : undefined; },
    /** Whether Load and Unload can be offered: the server is ours to ask, and lets us. */
    canLoad: (p: ProviderConfig): boolean => {
      const s = serverOf(p);
      if (!s) return false;
      if (s.id === 'here') return true;
      const computer = computers.find((c) => 'computerId' in s && c.id === s.computerId);
      return computer?.state === 'online' && computer.change !== false && !!servers[s.id] && !servers[s.id]!.locked;
    },
    stateOf: (p: ProviderConfig, modelId: string, listed?: boolean): LoadState => {
      const s = serverOf(p);
      const now = s && servers[s.id];
      const doing = s && busy[busyKey(s.id, modelId)];
      if (doing) return doing;
      if (now?.loading.has(modelId)) return 'loading';
      return (now ? now.resident.has(modelId) : listed) ? 'loaded' : 'idle';
    },
    /** `params`: what the details show; without them, the model's saved settings. */
    load: (p: ProviderConfig, modelId: string, params?: LoadParams) => act(p, modelId, 'loading', async () => {
      const server = serverOf(p)!;
      if ('computerId' in server) return await window.nekko.computerModelServer(server.computerId, 'model:load', [ENGINE_PROVIDER_ID, modelId]) as { ok?: boolean; message?: string } | null;
      noteLocalModelsUsed([{ id: modelId, at: Date.now() }]);
      if (params) return window.nekko.runtimeLoad(ENGINE_PROVIDER_ID, modelId, params);
      const model = (await window.nekko.engineModels()).find((m) => m.id === modelId);
      return model ? loadLocalModel(ENGINE_PROVIDER_ID, model) : { ok: false, message: tx('This model is no longer in the library.') };
    }),
    unload: (p: ProviderConfig, modelId: string) => act(p, modelId, 'unloading', async () => {
      const server = serverOf(p)!;
      if ('computerId' in server) return await window.nekko.computerModelServer(server.computerId, 'model:unload', [ENGINE_PROVIDER_ID, modelId]) as { ok?: boolean; message?: string } | null;
      return window.nekko.unloadModel(ENGINE_PROVIDER_ID, modelId);
    }),
  };
}
export type PickerServers = ReturnType<typeof usePickerServers>;
