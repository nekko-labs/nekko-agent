import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { GpuStats, MonitorKind, SystemStats } from '@nekko-agent/shared';
import { MONITOR_HINTS, MONITOR_KINDS, MONITOR_LABELS, computerColor, gpuMemoryLabel,monitorSources, resolveMonitors } from '@nekko-agent/shared';
import { readBrandKey } from '../brandStorage.js';
import { useStore } from '../store.js';
import { useShown } from '../simpleMode.js';
import { COMPUTER_ICON_GLYPHS, ChevronIcon, ComputerIcon } from '../icons.js';
import { thisComputerName } from './ComputerChip.js';
import { HoverTip } from './HoverTip.js';
import { BackgroundChip, useBackgroundState } from './BackgroundChip.js';
import { SimulatorChipSegment } from './Simulators.js';
import { RunningPanel, useRunningSummary } from './RunningMonitor.js';
import { fmtTok } from './agent-console/transcript.js';
import { usePopover } from './ModeViews.js';
import { formatBytes } from './runtimes/verdict.js';

/**
 * Resource monitoring: one sampler, two surfaces.
 *
 *  - `ResourceHud`, the always-on chip in the title bar after the update control
 *    (bottom-right where there is no title bar), on every tab but the Agent
 *    board, whose Monitors dock shows the same: a local model lives in VRAM, so
 *    these numbers matter everywhere. Opening it reveals the per-monitor toggles,
 *    a device breakdown and the Running monitor.
 *  - `ResourceDock`, the full monitoring section pinned to the foot of the chat's
 *    context panel. Where the chip floats, it warps into the dock while that is
 *    on screen instead of floating on top of it, so the two never overlap.
 *
 * Sampling follows the toggles: a monitor that is switched off is not polled, so
 * turning GPU and VRAM off really does stop spawning the GPU probe (`nvidia-smi`
 * on Windows and Linux, `ioreg` on macOS).
 */

/**
 * The daemon caches a GPU probe for 1 s (`probe.rs`), so a 2 s poll never found
 * the cache warm: every poll spawned `nvidia-smi` (or `ioreg`). Polling at 3 s
 * keeps the meter moving and spawns a third fewer probes; matching the cache
 * with a 1 s poll would have spawned three times as many.
 */
const POLL_MS = 3000;

export interface ResourceSample {
  gpu: GpuStats | null;
  system: SystemStats | null;
}

/* ── The shared sampler ───────────────────────────────────────────────────────
   Module-level so the chip and the dock read the same readings from a single
   poll instead of probing the host twice per tick. */

let sample: ResourceSample = { gpu: null, system: null };
let sources = { system: false, gpu: false };
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function publish(next: ResourceSample) {
  sample = next;
  for (const l of listeners) l();
}

/** The connected computer the readings are from; null is this one. */
let target: string | null = null;
const targetListeners = new Set<() => void>();

/** Point the readings at a connected computer. What this one read before is dropped, not shown as that one's. */
export function watchComputer(id: string | null) {
  target = id;
  for (const l of targetListeners) l();
  publish({ gpu: null, system: null });
  poll();
}

/** The computer the monitors read, null for this one: Hardware, Local models and Utilization all follow it. */
export function useWatchedComputer(): string | null {
  return useSyncExternalStore((fn) => { targetListeners.add(fn); return () => { targetListeners.delete(fn); }; }, () => target, () => target);
}

function poll() {
  // Nobody sees a meter while the window is hidden (in the tray, minimised):
  // each GPU sample starts `nvidia-smi`, so skip until it is back.
  if (typeof document !== 'undefined' && document.hidden) return;
  if (target) {
    const asked = target;
    window.nekko.computerStats(asked).then((s) => {
      if (target === asked) publish({ gpu: sources.gpu ? s.gpu : null, system: sources.system ? s.system : null });
    }).catch(() => {});
    return;
  }
  if (sources.system) {
    window.nekko.getSystemStats?.().then((s) => {
      if (sources.system) publish({ ...sample, system: s });
    }).catch(() => {});
  }
  if (sources.gpu) {
    window.nekko.getGpuStats?.().then((g) => {
      if (sources.gpu) publish({ ...sample, gpu: g });
    }).catch(() => {});
  }
}

function syncTimer() {
  const wanted = sources.system || sources.gpu;
  if (wanted && !timer) {
    poll();
    timer = setInterval(poll, POLL_MS);
  } else if (!wanted && timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** Surfaces that read the processor load whatever the monitor switches say (the status bar's CPU item). */
let forcedSystem = 0;
/** What the enabled monitors asked for, before anything forced on top. */
let wanted = { system: false, gpu: false };

/** Point the sampler at exactly the probes the enabled monitors need. */
function setSources(want: { system: boolean; gpu: boolean }) {
  wanted = want;
  const next = { system: want.system || forcedSystem > 0, gpu: want.gpu };
  if (next.system === sources.system && next.gpu === sources.gpu) return;
  const started = { system: next.system && !sources.system, gpu: next.gpu && !sources.gpu };
  sources = next;
  // Drop readings for a source nobody watches, so a re-enabled monitor shows a
  // fresh number rather than a stale one from minutes ago.
  publish({
    system: next.system ? sample.system : null,
    gpu: next.gpu ? sample.gpu : null,
  });
  syncTimer();
  if (timer && (started.system || started.gpu)) poll();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    // Last surface unmounted: stop sampling entirely.
    if (listeners.size === 0) setSources({ system: false, gpu: false });
  };
}

/* ── Preferences ─────────────────────────────────────────────────────────── */

/** The user's monitor switches, filled out from the defaults. */
export function useMonitors(): Record<MonitorKind, boolean> {
  const prefs = useStore((s) => s.settings?.monitors);
  return useMemo(() => resolveMonitors(prefs), [prefs]);
}

/** Flip one monitor on/off (persisted; the sampler follows on the next render). */
function setMonitor(current: Record<MonitorKind, boolean>, kind: MonitorKind, on: boolean) {
  window.nekko.updateSettings({ monitors: { ...current, [kind]: on } })
    .then(() => useStore.getState().refreshSettings())
    .catch(() => {});
}

/**
 * Latest readings for the enabled monitors. Returns nulls for anything switched
 * off (and for a probe the host can't answer, e.g. a PC with no NVIDIA driver).
 */
export function useResourceSample(): ResourceSample {
  const ready = useStore((s) => s.settings !== null);
  const monitors = useMonitors();
  const need = monitorSources(monitors);
  const wantSystem = ready && need.system;
  const wantGpu = ready && need.gpu;
  useEffect(() => {
    setSources({ system: wantSystem, gpu: wantGpu });
  }, [wantSystem, wantGpu]);
  return useSyncExternalStore(subscribe, () => sample, () => sample);
}

/**
 * This computer's (or the watched one's) processor load, or null before the first reading. Unlike
 * `useResourceSample` it keeps sampling when the CPU monitor is switched off: whoever shows it asked for it.
 */
export function useCpuPct(): number | null {
  const ready = useStore((s) => s.settings !== null);
  useEffect(() => {
    if (!ready) return;
    forcedSystem += 1;
    setSources(wanted);
    return () => { forcedSystem -= 1; setSources(wanted); };
  }, [ready]);
  const s = useSyncExternalStore(subscribe, () => sample, () => sample);
  return s.system?.cpuPct ?? null;
}

/* ── Formatting ──────────────────────────────────────────────────────────── */

const GB = (mb: number) => (mb / 1024).toFixed(mb / 1024 >= 10 ? 0 : 1);
const pctOf = (used: number, total: number) => (total ? (used / total) * 100 : 0);
/** Load color, on the shared severity scale (quiet → warn → danger). */
const loadColor = (pct: number) => (pct > 90 ? 'var(--danger)' : pct > 70 ? 'var(--warning)' : 'var(--success)');

/** A labelled meter row: name, value, bar. The shared vocabulary of both surfaces. */
function Meter({ label, value, pct, sub }: { label: string; value: string; pct: number; sub?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-ink-soft">{label}</span>
        <span className="shrink-0 tabular-nums text-ink-faint">{value}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
        <span
          className="block h-full w-full origin-left rounded-full transition-transform duration-200 ease-(--ease-out)"
          // A live-but-idle reading (1% CPU) still gets a visible sliver, so an
          // empty track always means "no data", never "nothing happening".
          // Scaled, not sized: a width change re-lays the dock out every tick.
          style={{ transform: `scaleX(${pct > 0 ? Math.max(0.02, Math.min(100, pct) / 100) : 0})`, background: loadColor(pct) }}
        />
      </div>
      {sub && <div className="mt-0.5 text-2xs tabular-nums text-ink-faint">{sub}</div>}
    </div>
  );
}

/* ── The dock: full monitoring section in the chat's context panel ────────── */

/**
 * The chat window's monitoring section: CPU load, memory use, and (when the host
 * can read a GPU) its utilization and memory, aggregate plus per device. Pinned
 * at the foot of the context panel so it stays put while the sources above
 * scroll.
 *
 * It publishes its own rectangle to the store, which is what lets the floating
 * chip warp into this section instead of covering it.
 */
const DOCK_OPEN_KEY = 'nekko.resourceDock.open';

export function ResourceDock({ standalone = false }: { standalone?: boolean } = {}) {
  const configured = useMonitors();
  const monitors = standalone ? { cpu: true, memory: true, gpu: true, vram: true } : configured;
  const { gpu, system } = useResourceSample();
  const setDockRect = useStore((s) => s.setMonitorDockRect);
  const ref = useRef<HTMLDivElement>(null);
  // Collapsible, because the meters are tall and the panel above them (folders,
  // file tree, context) is where the work happens.
  const [open, setOpen] = useState(() =>
    standalone || typeof window === 'undefined' ? true : readBrandKey(window.localStorage, DOCK_OPEN_KEY) !== 'off');
  const toggle = () => setOpen((v) => {
    const next = !v;
    try { window.localStorage.setItem(DOCK_OPEN_KEY, next ? 'on' : 'off'); } catch { /* best effort */ }
    return next;
  });
  const anyOn = MONITOR_KINDS.some((k) => monitors[k]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (standalone || !el || !anyOn || !open) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      setDockRect({ x: r.left, y: r.top, w: r.width, h: r.height });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    window.addEventListener('resize', report);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', report);
      setDockRect(null);
    };
  }, [anyOn, open, standalone, setDockRect]);

  // Everything off: the chip takes over (it's the only way back on), so the
  // section stays out of the way entirely.
  if (!anyOn) return null;

  const vramPct = gpu ? pctOf(gpu.usedMB, gpu.totalMB) : 0;
  const gpuUtil = gpu ? Math.max(0, ...gpu.devices.map((d) => d.utilizationPct ?? 0)) : 0;
  // "VRAM" is a lie on Apple Silicon, where the GPU draws from the same pool as
  // the CPU, so the meter takes its name from what it is actually reading.
  const memLabel = gpuMemoryLabel(gpu);

  return (
    <div ref={ref} className={`monitor-absorb shrink-0 border-t border-line px-4 text-2xs ${open ? 'py-4' : 'py-2'}`}>
      <button
        className="flex w-full items-center justify-between text-left"
        onClick={toggle}
        aria-expanded={open}
        title={open ? 'Collapse the resource meters' : 'Show the resource meters'}
      >
        <span className="flex items-center gap-2 text-xs font-medium text-ink-soft">
          <ChevronIcon className={`h-3 w-3 shrink-0 transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
          Resources
          {gpu && (monitors.gpu || monitors.vram) && (
            <span className="chip text-2xs">{gpu.devices.length} GPU{gpu.devices.length === 1 ? '' : 's'}</span>
          )}
        </span>
        {/* Collapsed, the header still carries the numbers worth glancing at. */}
        <span className="flex shrink-0 items-center gap-2 text-2xs tabular-nums text-ink-faint">
          {!open && monitors.cpu && system && <span>CPU {system.cpuPct}%</span>}
          {!open && monitors.vram && gpu && <span>{memLabel} {Math.round(pctOf(gpu.usedMB, gpu.totalMB))}%</span>}
          {open && 'live'}
        </span>
      </button>

      {!open ? null : (
      <>
      <div className="mt-2 space-y-2">
        {monitors.cpu && (
          <Meter
            label="CPU"
            value={system ? `${system.cpuPct}%` : '—'}
            pct={system?.cpuPct ?? 0}
            sub={system ? `${system.cpuCores} cores${system.cpuModel ? ` · ${system.cpuModel}` : ''}` : undefined}
          />
        )}
        {monitors.memory && (
          <Meter
            label="Memory"
            value={system ? `${Math.round(pctOf(system.memUsedMB, system.memTotalMB))}%` : '—'}
            pct={system ? pctOf(system.memUsedMB, system.memTotalMB) : 0}
            sub={system ? `${GB(system.memUsedMB)} / ${GB(system.memTotalMB)} GB used` : undefined}
          />
        )}
        {monitors.gpu && gpu && (
          <Meter label="GPU" value={`${gpuUtil}%`} pct={gpuUtil} sub="utilization" />
        )}
        {monitors.vram && gpu && (
          <Meter
            label={memLabel}
            value={`${Math.round(vramPct)}%`}
            pct={vramPct}
            sub={`${GB(gpu.usedMB)} / ${GB(gpu.totalMB)} GB used${gpu.unified ? ' · unified with system RAM' : ''}`}
          />
        )}
      </div>

      {monitors.vram && gpu && gpu.devices.length > 0 && (
        <div className="mt-2 max-h-32 space-y-2 overflow-y-auto border-t border-line pt-2">
          {gpu.devices.map((d, i) => {
            const dp = pctOf(d.memoryUsedMB, d.memoryTotalMB);
            return (
              <div key={i}>
                <div className="flex items-center justify-between text-2xs text-ink-faint">
                  <span className="min-w-0 truncate" title={d.name}>{d.name}</span>
                  {d.utilizationPct != null && <span className="shrink-0 tabular-nums">{d.utilizationPct}% util</span>}
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
                  <span className="block h-full rounded-full" style={{ width: `${dp}%`, background: loadColor(dp) }} />
                </div>
                <div className="mt-0.5 flex justify-between text-2xs tabular-nums text-ink-faint">
                  <span>{GB(d.memoryUsedMB)} GB used</span>
                  <span>{GB(d.memoryFreeMB)} GB free</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {(monitors.gpu || monitors.vram) && !gpu && (
        <p className="mt-2 text-2xs text-ink-faint">No GPU stats available on this machine.</p>
      )}
      {/* Name the probes, so a number can be checked against the tool it came from. */}
      <p className="mt-2 text-right text-2xs text-ink-faint">
        {(monitors.gpu || monitors.vram) && gpu ? `os + ${gpu.source}` : 'os'}
      </p>
      </>
      )}
    </div>
  );
}

/* ── The chip: the monitor in the title bar ──────────────────────────────── */

/** Where the chip sits: in the desktop title bar after the update control, or floating bottom-right where there is no title bar (web). */
export type ResourceHudPlacement = 'titlebar' | 'floating';

/**
 * The resource chip. In the desktop shell it sits in the title bar after the
 * update control: the enabled monitors' readings, a divider, then what Nekko
 * runs in a few words (memory, agents, local models). Clicking it opens the
 * panel where each monitor can be switched off, which also stops its polling,
 * with the full Running monitor under it.
 *
 * Without a title bar (the web build) it floats bottom-right, opens on hover,
 * and flies into the chat's `ResourceDock` while that is on screen, so the same
 * numbers are never shown twice on top of each other.
 */
export function ResourceHud({ placement = 'floating' }: { placement?: ResourceHudPlacement } = {}) {
  return placement === 'titlebar' ? <TitlebarHud /> : <FloatingHud />;
}

function TitlebarHud() {
  // Tall enough for every Running line open; the menu caps it at the room below.
  const { open, setOpen, anchor, pop, style } = usePopover(288, 4000);
  return (
    <span className="resource-hud-titlebar">
      <button
        ref={anchor}
        type="button"
        className="resource-hud-titlebar__chip"
        aria-label="Resource monitors"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChipReadings />
        <RunningSummaryLine />
      </button>
      {open && createPortal(
        <div
          ref={pop}
          style={{ ...style, background: 'var(--surface)', boxShadow: 'var(--shadow-md)', overscrollBehavior: 'contain' }}
          className="fixed z-[100] overflow-y-auto rounded-xl border border-line p-3 text-2xs"
          role="dialog"
          aria-label="Resource monitors"
          data-hud-panel
        >
          <MonitorsPanel />
        </div>,
        document.body,
      )}
    </span>
  );
}

function FloatingHud() {
  const dock = useStore((s) => s.monitorDockRect);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [warp, setWarp] = useState<{ dx: number; dy: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!dock) {
      setWarp(null);
      return;
    }
    // Offsets, not getBoundingClientRect: the chip may already be mid-flight, and
    // a measured rect would include its own transform and compound the offset.
    // offsetLeft/offsetTop are layout-only, so the origin is always where the chip
    // rests (it is `position: fixed`, so these are viewport coordinates).
    const cx = el.offsetLeft + el.offsetWidth / 2;
    const cy = el.offsetTop + el.offsetHeight / 2;
    setWarp({ dx: dock.x + dock.w / 2 - cx, dy: dock.y + dock.h / 2 - cy });
  }, [dock]);

  // The panel would hang in mid-air mid-flight.
  useEffect(() => {
    if (warp) setOpen(false);
  }, [warp]);

  return (
    <div
      ref={ref}
      className="monitor-chip fixed bottom-20 right-4 z-30 md:bottom-4"
      style={{
        transform: warp ? `translate(${warp.dx}px, ${warp.dy}px) scale(0.34)` : undefined,
        opacity: warp ? 0 : 1,
        filter: warp ? 'blur(3px)' : undefined,
        // `visibility` is in the transition too, so it flips only once the flight
        // finishes: the chip stays paintable on the way out, then leaves the tab
        // order and the a11y tree entirely while the dock owns these numbers.
        visibility: warp ? 'hidden' : 'visible',
        pointerEvents: warp ? 'none' : undefined,
      }}
      aria-hidden={warp ? true : undefined}
      onMouseEnter={() => !warp && setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      {open && (
        <div
          className="absolute bottom-full right-0 mb-2 w-72 overflow-y-auto rounded-xl border border-line p-3 text-2xs"
          // It grows upward with what the Running lines open, and scrolls inside past the window's top.
          style={{ background: 'var(--surface)', boxShadow: 'var(--shadow-md)', maxHeight: 'calc(100dvh - 64px)', overscrollBehavior: 'contain' }}
        >
          <MonitorsPanel />
        </div>
      )}

      <button
        className="flex items-center gap-2 rounded-full border border-line px-3 py-1 text-2xs tabular-nums text-ink-faint"
        style={{ background: 'var(--surface)', boxShadow: 'var(--shadow-sm)' }}
        aria-label="Resource monitors"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChipReadings />
        <RunningSummaryLine />
      </button>
    </div>
  );
}

/** The chip's readings: background and simulator state, then one segment per enabled monitor. */
function ChipReadings() {
  const monitors = useMonitors();
  const { gpu, system } = useResourceSample();
  const background = useBackgroundState();
  const anyOn = MONITOR_KINDS.some((k) => monitors[k]);
  const memPct = system ? Math.round(pctOf(system.memUsedMB, system.memTotalMB)) : null;
  const gpuUtil = gpu ? Math.max(0, ...gpu.devices.map((d) => d.utilizationPct ?? 0)) : null;
  const vramPct = gpu ? pctOf(gpu.usedMB, gpu.totalMB) : 0;
  return (
    <>
      <BackgroundChip state={background} compact />
      <SimulatorChipSegment />
      {!anyOn && <span className="text-ink-faint">Monitors off</span>}
      {monitors.cpu && (
        <span className="flex items-center gap-1">
          <span className="font-semibold text-ink-soft">CPU</span>
          {system ? `${system.cpuPct}%` : '—'}
        </span>
      )}
      {monitors.memory && (
        <span className="flex items-center gap-1">
          <span className="font-semibold text-ink-soft">RAM</span>
          {memPct != null ? `${memPct}%` : '—'}
        </span>
      )}
      {monitors.gpu && (
        <span className="flex items-center gap-1">
          <span className="font-semibold text-ink-soft">GPU</span>
          {gpuUtil != null ? `${gpuUtil}%` : '—'}
        </span>
      )}
      {monitors.vram && (
        <span className="flex items-center gap-2">
          <span className="h-1.5 w-10 overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
            <span
              className="block h-full w-full origin-left rounded-full transition-transform duration-200 ease-(--ease-out)"
              style={{ transform: `scaleX(${Math.min(100, Math.max(0, vramPct)) / 100})`, background: loadColor(vramPct) }}
            />
          </span>
          {gpu ? `${GB(gpu.usedMB)}/${GB(gpu.totalMB)} GB` : '—'}
        </span>
      )}
    </>
  );
}

/**
 * After a divider, what Nekko runs in a few words: the memory it holds, then
 * agents and local models while there are any. The panel has the detail.
 */
function RunningSummaryLine() {
  const { bytes, agents, models, tokPerMin, heavy } = useRunningSummary();
  const parts = [
    bytes != null ? formatBytes(bytes) : '',
    agents ? `${agents} agent${agents === 1 ? '' : 's'}` : '',
    models ? `${models} model${models === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  if (!parts.length && !tokPerMin) return null;
  // Tokens per minute only while a chat uses any; in the warning colour while one uses far more than usual.
  return (
    <>
      <span aria-hidden className="resource-hud-divider" />
      <span className="whitespace-nowrap" data-hud-summary title="What Nekko runs: memory in use, agents running, local models loaded and tokens used in the last minute">
        {parts.join(' · ')}
        {tokPerMin > 0 && <span data-hud-tokens data-heavy={heavy || undefined} style={heavy ? { color: 'var(--warning-text)' } : undefined}>{parts.length ? ' · ' : ''}{fmtTok(tokPerMin)} tok/min</span>}
      </span>
    </>
  );
}

/** The chip's panel: a switch per monitor, the GPUs, and the Running monitor. */
export function MonitorsPanel() {
  const monitors = useMonitors();
  const { gpu, system } = useResourceSample();
  const memPct = system ? Math.round(pctOf(system.memUsedMB, system.memTotalMB)) : null;
  const gpuUtil = gpu ? Math.max(0, ...gpu.devices.map((d) => d.utilizationPct ?? 0)) : null;
  const memLabel = gpuMemoryLabel(gpu);
  return (
    <>
      <div className="mb-2 flex items-center justify-between font-semibold text-ink">
        <span>Monitors</span>
        <span className="font-normal text-ink-faint">off = not sampled</span>
      </div>
      <div role="group" aria-label="Resource monitors" className="space-y-0.5">
        {MONITOR_KINDS.map((kind) => (
          <button
            key={kind}
            role="switch"
            aria-checked={monitors[kind]}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-surface-2"
            title={MONITOR_HINTS[kind]}
            onClick={() => setMonitor(monitors, kind, !monitors[kind])}
          >
            <span
              className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[4px] border text-2xs font-bold"
              style={
                monitors[kind]
                  ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--surface)' }
                  : { borderColor: 'var(--line)', color: 'transparent' }
              }
            >
              ✓
            </span>
            <span className={`min-w-0 flex-1 ${monitors[kind] ? 'text-ink-soft' : 'text-ink-faint'}`}>
              {kind === 'vram' ? memLabel : MONITOR_LABELS[kind]}
            </span>
            <span className="shrink-0 tabular-nums text-ink-faint">
              {!monitors[kind] ? 'off'
                : kind === 'cpu' ? (system ? `${system.cpuPct}%` : '—')
                : kind === 'memory' ? (memPct != null ? `${memPct}%` : '—')
                : kind === 'gpu' ? (gpuUtil != null ? `${gpuUtil}%` : '—')
                : gpu ? `${GB(gpu.usedMB)}/${GB(gpu.totalMB)} GB` : '—'}
            </span>
          </button>
        ))}
      </div>
      {(monitors.gpu || monitors.vram) && gpu && (
        <div className="mt-2 space-y-1 border-t border-line pt-2">
          {gpu.devices.map((d, i) => {
            const dp = pctOf(d.memoryUsedMB, d.memoryTotalMB);
            return (
              <div key={i}>
                <div className="flex justify-between">
                  <span className="min-w-0 truncate text-ink-soft" title={d.name}>{d.name}</span>
                  {d.utilizationPct != null && <span className="shrink-0 tabular-nums text-ink-faint">{d.utilizationPct}% util</span>}
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
                  <span className="block h-full rounded-full" style={{ width: `${dp}%`, background: loadColor(dp) }} />
                </div>
                <div className="mt-0.5 flex justify-between tabular-nums text-ink-faint">
                  <span>{GB(d.memoryUsedMB)} GB used</span>
                  <span>{GB(d.memoryFreeMB)} GB free</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {(monitors.gpu || monitors.vram) && !gpu && (
        <p className="mt-2 border-t border-line pt-2 text-ink-faint">No GPU stats available on this machine.</p>
      )}
      {/* What Nekko runs, as the Agent board's Running monitor shows it (#4008). */}
      <div className="mt-2 border-t border-line pt-1" data-hud-running><RunningPanel /></div>
    </>
  );
}

/**
 * Which computer the monitors read: one icon per computer, this one first, on a
 * pill that slides to the chosen one; the name is the tooltip. Absent with none
 * connected. An offline computer stays in the row, faint, and says why it can't
 * be picked instead of going missing.
 */
export function MonitorComputerSwitch() {
  const computers = useStore((s) => s.computers) ?? [];
  const hereIcon = useStore((s) => s.settings?.machineIcon);
  const chosen = useWatchedComputer() ?? '';
  const shown = useShown('computers', { computers: computers.length > 0 });
  const group = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const options = [
    { id: '', name: thisComputerName(), icon: hereIcon, color: undefined as string | undefined, online: true },
    ...computers.map((c) => ({ id: c.id, name: c.name, icon: c.icon, color: computerColor(c), online: c.state === 'online' })),
  ];
  useLayoutEffect(() => {
    const on = group.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    setPill(on ? { x: on.offsetLeft, w: on.offsetWidth } : null);
  }, [chosen, computers.length, shown]);
  if (!shown) return null;
  const pick = (id: string) => { if (id !== chosen) watchComputer(id || null); };
  const step = (from: number, dir: 1 | -1) => {
    for (let i = 1; i <= options.length; i++) {
      const next = options[(from + dir * i + options.length) % options.length];
      if (next.online) { pick(next.id); group.current?.querySelector<HTMLElement>(`[data-computer-option="${next.id || 'here'}"]`)?.focus(); return; }
    }
  };
  return (
    <div ref={group} role="radiogroup" aria-label="Computer the monitors read" className="monitors-computer-switch">
      {pill && <span aria-hidden className="monitors-computer-switch__pill" style={{ width: pill.w, transform: `translateX(${pill.x}px)` }} />}
      {options.map((o, i) => {
        const on = o.id === chosen;
        const Glyph = (o.icon && COMPUTER_ICON_GLYPHS[o.icon as keyof typeof COMPUTER_ICON_GLYPHS]) || ComputerIcon;
        return (
          <HoverTip key={o.id || 'here'} label={o.online ? o.name : `${o.name} is offline`}>
            <button
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={o.name}
              aria-disabled={!o.online || undefined}
              tabIndex={on ? 0 : -1}
              data-computer-option={o.id || 'here'}
              style={on && o.color ? { color: o.color } : undefined}
              onClick={() => { if (o.online) pick(o.id); }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); step(i, 1); }
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); step(i, -1); }
              }}
            >
              <Glyph className="monitors-dock__icon" />
            </button>
          </HoverTip>
        );
      })}
    </div>
  );
}
