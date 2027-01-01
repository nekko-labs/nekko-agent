import { useEffect, useMemo, useRef, useState } from 'react';
import { OVERLOAD_RESERVE_MB_DEFAULT, type EngineMemory, type EngineSettings, type LoadingModel, type LocalModel, type ResidentModel } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { formatBytes, formatTokens, placementLabel, placementTitle } from '../runtimes/verdict.js';
import { EngineLoadDrawer } from './EngineLoadDrawer.js';
import { ImageGeneration } from './ImageGeneration.js';
import { StatusDot } from '../primitives/index.js';
import { GfBeachIcon } from '../../gentleface-icons.js';
import { vramFill } from './loadingVram.js';
import { LiveMemory } from './LiveMemory.js';
import { tx, useTexts } from '../../texts.js';

/**
 * The models actually in memory right now.
 *
 * "Loaded" used to be a badge on a row halfway down the library, which answered
 * the wrong question. What is resident is its own concern: how much of the
 * machine it holds, how long until each is evicted, and the two verbs that
 * change that (unload, keep). It sits above the library because it is the
 * answer to "what is running" rather than "what do I have".
 *
 * Since the Models page rework it leads the local section as plain rows under
 * "Running now", above the library. Above the rows, a live bar per memory pool
 * shows what each loaded model holds, part by part (`LiveMemory`).
 */

/** Countdown text is live for a minute-scale value; five seconds is enough. */
const TICK_MS = 5000;

export function ResidentModels({
  providerId,
  resident,
  loading = [],
  models,
  settings,
  memory,
  onChanged,
  airllmBackend,
}: {
  providerId: string;
  /** The AirLLM build's backend, for the Load settings of a safetensors model. */
  airllmBackend?: import('@nekko-agent/shared').EngineBackend;
  /** The model memory budget, for the meter; none on a machine the engine cannot measure. */
  memory?: EngineMemory;
  resident: ResidentModel[];
  /** Loads still streaming in: they belong here before they count as resident. */
  loading?: LoadingModel[];
  models: Array<LocalModel & { loaded: boolean }>;
  settings: EngineSettings;
  onChanged: () => void;
}) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Set when the drawer was opened by a jump from another surface.
  const [jumped, setJumped] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const focus = useStore((s) => s.localModelFocus);
  const clearFocus = useStore((s) => s.clearLocalModelFocus);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  // Another surface (the Local models panel, the chat's model dock) asked for
  // one model's settings: unfold its drawer and bring the row into view. The
  // request waits until that model is in the resident list, since the first
  // status read can land after this page mounts, and is dropped once served.
  useEffect(() => {
    if (!focus || !resident.some((r) => r.id === focus) || !models.some((m) => m.id === focus)) return;
    setOpen(focus);
    setJumped(focus);
    clearFocus();
    requestAnimationFrame(() => rowRefs.current.get(focus)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }, [focus, resident, models, clearFocus]);

  const loadingRows = loading.filter((l) => !resident.some((r) => r.id === l.id));

  // A load's elapsed time and percentage want a livelier tick than idle text.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), loadingRows.length ? 1000 : TICK_MS);
    return () => clearInterval(t);
  }, [loadingRows.length]);

  const byId = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const reserveBytes = settings.overloadGuard === false ? null : (settings.overloadReserveMB ?? OVERLOAD_RESERVE_MB_DEFAULT) * 1024 ** 2;

  const unload = async (id: string) => {
    setBusy(id);
    const res = await window.nekko
      .unloadModel(providerId, id)
      .catch(() => ({ ok: false, message: tx("Couldn't unload it.") }));
    setBusy(null);
    pushToast(res.ok ? 'info' : 'error', res.message ?? tx('Unloaded.'));
    onChanged();
  };

  const setTtl = async (id: string, ttlSeconds: number) => {
    setBusy(id);
    const res = await window.nekko
      .engineSetResidentTtl(id, ttlSeconds)
      .catch((e: Error) => ({ ok: false, message: e.message }));
    setBusy(null);
    pushToast(res.ok ? 'success' : 'error', res.message);
    onChanged();
  };

  return (
    <div className="min-w-0" data-running-models>
      {/* The first group in the Model server panel: what is in memory is the
          first thing the server answers. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="quiet-group-label">{tx('Loaded models')}</h3>
        {(resident.length > 0 || loadingRows.length > 0) && (
          <p className="text-xs text-ink-faint">
            {[
              resident.length > 0
                ? Math.max(1, settings.maxLoaded) === 1
                  ? tx('{n} of {max} slot', { n: resident.length, max: 1 })
                  : tx('{n} of {max} slots', { n: resident.length, max: Math.max(1, settings.maxLoaded) })
                : null,
              loadingRows.length ? tx('{n} loading', { n: loadingRows.length }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
      </div>

      {/* What the machine holds right now, model by model, read live. */}
      {(resident.length > 0 || loadingRows.length > 0) && (
        <LiveMemory
          providerId={providerId}
          resident={resident}
          loading={loadingRows}
          models={byId}
          memory={memory}
          reserveBytes={reserveBytes}
        />
      )}
      {resident.length === 0 && loadingRows.length === 0 ? (
        <div className="mt-(--q-heading) flex items-center gap-3 py-(--q-inline)" data-icon-hover data-loaded-empty>
          <GfBeachIcon className="h-6 w-6 shrink-0 text-ink-soft" />
          <div className="min-w-0">
            <p className="text-sm font-medium">{tx('No models loaded')}</p>
            <p className="mt-(--q-tight) text-xs text-ink-faint">
              {settings.jitLoad
                ? tx('Load one below, or one loads itself when a request arrives.')
                : tx('Load one below. Load on demand is off.')}
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-(--q-tight)">
          {loadingRows.map((l) => (
            <LoadingRow
              key={l.id}
              load={l}
              name={byId.get(l.id)?.name ?? l.id}
              elapsedMs={now - l.startedAt}
              reserveBytes={reserveBytes}
              unified={memory?.kind === 'unified'}
            />
          ))}
          {resident.map((r) => {
            const model = byId.get(r.id);
            const idleFor = r.lastUsedAt ? now - r.lastUsedAt : 0;
            const evictIn = r.expiresAt ? r.expiresAt - now : undefined;
            const kept = !r.expiresAt;
            return (
              <div
                key={r.id}
                data-resident-row={r.id}
                className="scroll-mt-4"
                ref={(el) => {
                  if (el) rowRefs.current.set(r.id, el);
                  else rowRefs.current.delete(r.id);
                }}
              >
              <div className="-mx-2 flex min-h-(--q-row) flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-(--q-inline) transition-colors duration-(--dur-fast) hover:bg-(--q-wash)" data-quiet-row>
                <StatusDot tone="success" />
                {/* A basis, so on a narrow window the actions wrap under the
                    text instead of squeezing it to one word per line. */}
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-sm font-medium">{model?.name ?? r.id}</span>
                    {model?.quantization && <span className="shrink-0 text-xs text-ink-faint">{model.quantization}</span>}
                  </p>
                  <p className="mt-(--q-tight) text-xs text-ink-faint">
                    {[
                      formatBytes(r.vramBytes ?? r.sizeBytes ?? 0),
                      r.contextLength
                        ? model?.maxContext
                          ? tx('{tokens} of {max} context', { tokens: formatTokens(r.contextLength), max: formatTokens(model.maxContext) })
                          : tx('{tokens} context', { tokens: formatTokens(r.contextLength) })
                        : undefined,
                      model?.modality && model.modality !== 'chat' ? model.modality : undefined,
                      idleFor > 20_000 ? tx('idle {age}', { age: formatAge(idleFor) }) : tx('in use'),
                      evictIn !== undefined ? tx('unloads in {age}', { age: formatAge(Math.max(0, evictIn)) }) : tx('stays loaded'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {/* Where the weights live is the first thing to know about a
                      running model: all-GPU is fast, partly CPU much less so. */}
                  {r.loadedOn && (
                    <span
                      className={`text-xs ${r.loadedOn !== 'gpu' ? 'text-warning-text' : 'text-ink-faint'}`}
                      title={placementTitle(r)}
                    >
                      {placementLabel(r)}
                    </span>
                  )}
                  {model && (
                    <button
                      className={`btn btn-ghost py-1 text-xs ${open === r.id ? 'text-accent' : ''}`}
                      aria-expanded={open === r.id}
                      title={tx("Adjust this model's settings and reload it")}
                      onClick={() => { setJumped(null); setOpen(open === r.id ? null : r.id); }}
                    >
                      {tx('Settings')}
                    </button>
                  )}
                  <button
                    className="btn btn-ghost py-1 text-xs"
                    disabled={busy === r.id}
                    title={
                      kept
                        ? tx('Unload after {n}s idle instead of staying resident', { n: settings.idleTtlSeconds })
                        : tx('Keep this model loaded until you unload it')
                    }
                    onClick={() => void setTtl(r.id, kept ? settings.idleTtlSeconds : 0)}
                  >
                    {kept ? tx('Use idle limit') : tx('Keep loaded')}
                  </button>
                  <button
                    className="btn btn-ghost py-1 text-xs"
                    disabled={busy === r.id}
                    onClick={() => void unload(r.id)}
                  >
                    {busy === r.id ? tx('Unloading…') : tx('Unload')}
                  </button>
                </div>
              </div>
              {/* The model's own settings, one click from the row that says it
                  is loaded. The drawer folds shut the same way it opens, and
                  its primary verb reloads with whatever was changed. */}
              {/* A picture model's settings are its companion files and defaults,
                  not a context window or GPU layers. */}
              {open === r.id && model?.modality === 'image' && <ImageGeneration model={model} onChanged={onChanged} />}
              {open === r.id && model && model.modality !== 'image' && (
                <EngineLoadDrawer
                  providerId={providerId}
                  model={{ ...model, loaded: true }}
                  loadedParams={r.params}
                  onDone={() => { onChanged(); }}
                  onClose={() => setOpen(null)}
                  initialSurface={jumped === r.id ? 'advanced' : 'simple'}
                  airllmBackend={airllmBackend}
                />
              )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** "4 min", "1 hr 12 min", "2 days" — ages, not timestamps. */
function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return tx('{n} min', { n: m });
  const h = Math.floor(m / 60);
  if (h < 48) return `${h === 1 ? tx('1 hr') : tx('{n} hrs', { n: h })}${m % 60 ? ` ${tx('{n} min', { n: m % 60 })}` : ''}`;
  const d = Math.floor(h / 24);
  return d === 1 ? tx('1 day') : tx('{n} days', { n: d });
}

/**
 * One load still on its way into memory. The bar fills when the engine can
 * measure it — free VRAM sinking as tensors land — and runs as a plain moving
 * mark when it cannot (a CPU load, or a machine with no GPU probe), which is
 * more honest than a number that cannot be known.
 */
function LoadingRow({
  load,
  name,
  elapsedMs,
  reserveBytes,
  unified,
}: {
  load: LoadingModel;
  name: string;
  elapsedMs: number;
  /** Overload protection's floor, or null when it is off. */
  reserveBytes: number | null;
  /** Apple Silicon: the GPU's memory is the machine's. */
  unified: boolean;
}) {
  const pct = load.progress === undefined ? null : Math.round(load.progress * 100);
  const vram = load.phase === 'loading' && load.vram ? load.vram : null;
  return (
    <div className="-mx-2 rounded-lg px-2 py-(--q-inline) text-xs" data-quiet-row data-loading-row>
      <div className="flex items-center gap-3">
        <StatusDot color="var(--accent)" pulse />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
        <span className="shrink-0 font-mono text-2xs text-ink-faint">
          {load.phase === 'queued' ? tx('queued') : pct === null ? tx('loading') : `${pct}%`}
        </span>
      </div>
      {vram ? (
        <VramFillMeter vram={vram} name={name} reserveBytes={reserveBytes} unified={unified} />
      ) : load.phase === 'loading' && (
        <div
          className="mt-(--q-tight) ml-5 h-1.5 overflow-hidden rounded-full bg-surface-2"
          role="progressbar"
          aria-valuenow={pct ?? undefined}
          aria-label={tx('Loading {name}', { name })}
        >
          <div
            className="h-full w-full origin-left rounded-full transition-transform duration-200 ease-(--ease-out)"
            style={{
              transform: `scaleX(${pct === null ? 0.35 : Math.max(4, Math.min(100, pct)) / 100})`,
              background: 'var(--accent)',
              opacity: pct === null ? 0.5 : 1,
            }}
          />
        </div>
      )}
      {!vram && (
        <p className="mt-(--q-tight) ml-5 text-xs text-ink-faint">
          {load.phase === 'queued'
            ? tx('Loads run one at a time; this starts when the one ahead of it finishes.')
            : tx('Reading the file into memory · {age} so far', { age: formatAge(elapsedMs) })}
        </p>
      )}
    </div>
  );
}

/**
 * The graphics memory a load is filling, on the card's own scale: what
 * everything else held when it began (faint), what this model has taken
 * (accent), what it still needs (accent, light), and the tick where overload
 * protection's reserve starts. When what it needs runs into the reserve or
 * past the card, the still-needed part turns to a warning and the line says so.
 */
function VramFillMeter({
  vram,
  name,
  reserveBytes,
  unified,
}: {
  vram: NonNullable<LoadingModel['vram']>;
  name: string;
  reserveBytes: number | null;
  unified: boolean;
}) {
  const v = vramFill(vram, reserveBytes);
  const what = unified ? tx('memory') : tx('graphics memory');
  const warn = v.over !== 'none';
  const seg = 'block h-full transition-[width] duration-(--dur-slow) ease-(--ease-out)';
  return (
    <>
      <div
        className="relative mt-(--q-tight) ml-5 flex h-2 overflow-hidden rounded-full bg-surface-2"
        role="meter"
        aria-label={tx('{name} filling {pool}', { name, pool: what })}
        aria-valuemin={0}
        aria-valuemax={v.totalBytes}
        aria-valuenow={v.totalBytes - v.freeBytes}
        data-vram-fill={v.over}
      >
        <span className={seg} style={{ width: `${v.othersPct}%`, background: 'var(--ink-faint)', opacity: 0.45 }} />
        <span className={seg} style={{ width: `${v.landedPct}%`, background: 'var(--accent)' }} />
        <span className={seg} style={{ width: `${v.remainingPct}%`, background: warn ? 'var(--warning)' : 'var(--accent)', opacity: 0.35 }} />
        {v.reservePct !== null && (
          <span
            className="absolute inset-y-0 w-px"
            style={{ left: `${v.reservePct}%`, background: 'var(--danger)' }}
            title={`Overload protection keeps the last ${formatBytes(reserveBytes ?? 0)} free`}
            aria-hidden
          />
        )}
      </div>
      <p className={`mt-(--q-tight) ml-5 text-xs ${warn ? 'text-warning-text' : 'text-ink-faint'}`}>
        {!warn
          ? tx('{loaded} of about {needed} in · {free} of {total} {pool} free', { loaded: formatBytes(v.landedBytes), needed: formatBytes(v.needBytes), free: formatBytes(v.freeBytes), total: formatBytes(v.totalBytes), pool: what })
          : `${v.over === 'full'
              ? tx('Needs about {needed} with only {free} of {pool} free.', { needed: formatBytes(v.needBytes), free: formatBytes(vram.beforeBytes), pool: what })
              : tx('Needs about {needed} of the {free} of {pool} free.', { needed: formatBytes(v.needBytes), free: formatBytes(vram.beforeBytes), pool: what })} ` +
            (reserveBytes === null
              ? tx('The rest spills into slower memory.')
              : `Overload protection stops it if less than ${formatBytes(reserveBytes)} is left.`)}
      </p>
    </>
  );
}
