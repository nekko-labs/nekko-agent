import React from 'react';
import { createPortal } from 'react-dom';
import type { ContextBundle, ContextItem, EffortLevel, ModelInfo, Session } from '@nekko-agent/shared';
import { chatEffort, effectiveEffort, modelEffortLevels } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { sourceMeta } from '../contextSources.js';
import { fillTone } from './contextTone.js';
import { useFloatingMenu } from './floatingMenu.js';
import { EffortDial, usePopover } from './ModeViews.js';

const FREE_COLOR = 'var(--surface-2)';

export const formatContextTokens = (n: number) => n >= 1_000_000
  ? `${Number((n / 1_000_000).toFixed(1))}m`
  : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;

/**
 * `n.toLocaleString()`, with the formatter built once. The gauge repaints as a
 * reply streams, and toLocaleString() constructs a new formatter on every call.
 */
let numberFormat: Intl.NumberFormat | undefined;
const num = (n: number) => (numberFormat ??= new Intl.NumberFormat()).format(n);

/**
 * Compact context-window gauge for the composer footer: usage bar + count with
 * a hover/focus breakdown of where the tokens go (mirrors the Context
 * Inspector's color vocabulary). The chat's cost is the usage chip beside it. Keyboard
 * users reach the breakdown by focusing the gauge. It floats in a portal: a new
 * chat's frosted drawer sits under the card and masks what rises above it, so
 * a breakdown drawn in there is cut off.
 */
export function ContextGauge({
  bundle,
  skill,
  draftTokens = 0,
  liveTokens = 0,
  contextWindow,
  windowReported = false,
  reported,
}: {
  bundle: ContextBundle | null;
  /** The skill armed in the composer, folded into the token count when present. */
  skill?: { name: string; tokens: number } | null;
  /** Tokens of the unsent draft, so the gauge tracks what you're typing. */
  draftTokens?: number;
  /**
   * Tokens the running turn has produced since the bundle was built. The agent's
   * own replies and tool traffic are replayed in the next request, so they are
   * window usage the moment they exist, not once the turn ends.
   */
  liveTokens?: number;
  /**
   * The picked model's real window, which beats the bundle's id-based guess and
   * updates the instant the model changes rather than on the next reply.
   */
  contextWindow?: number;
  /** True only when the provider catalog reported this exact window. */
  windowReported?: boolean;
  /**
   * A Claude Agent chat's context as Claude Code reported it after its last
   * turn. It replaces the bundle's estimate (which misses Claude Code's own
   * prompt and tools, and its compactions), and its window beats any guess.
   */
  reported?: { used: number; window?: number };
}) {
  const anchor = React.useRef<HTMLDivElement>(null);
  const tooltipId = React.useId();
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const open = hovered || focused;
  const style = useFloatingMenu(open, anchor, 288, 520);
  const included = reported ? [] : (bundle?.items ?? []).filter((i: ContextItem) => i.included);
  const base = reported ? reported.used : included.reduce((s, i) => s + i.tokens, 0);
  const used = base + (skill?.tokens ?? 0) + draftTokens + liveTokens;
  const windowTokens = reported?.window ?? contextWindow ?? bundle?.contextWindow ?? 0;
  const windowKnown = windowReported || !!reported?.window;
  const pct = windowTokens ? Math.min(100, (used / windowTokens) * 100) : 0;

  const bySource = included.reduce<Record<string, number>>((acc, i) => {
    acc[i.source] = (acc[i.source] ?? 0) + i.tokens;
    return acc;
  }, {});
  if (reported?.used) bySource['claude-code'] = reported.used;
  if (skill?.tokens) bySource.skill = (bySource.skill ?? 0) + skill.tokens;
  if (draftTokens) bySource.draft = (bySource.draft ?? 0) + draftTokens;
  if (liveTokens) bySource.reply = (bySource.reply ?? 0) + liveTokens;

  // Rows for the breakdown, biggest first, each with its share of the window.
  const rows = Object.entries(bySource)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([src, n]) => ({
      src,
      n,
      meta: sourceMeta(src),
      pctWin: windowTokens ? (n / windowTokens) * 100 : 0,
    }));
  const free = windowTokens ? Math.max(0, windowTokens - used) : 0;
  const freePct = windowTokens ? (free / windowTokens) * 100 : 0;

  return (
    <div
      ref={anchor}
      className="flex min-w-0 shrink-0 items-center text-2xs text-ink-faint"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {/* The count, with a thin bar under it that fills as the window does.
          `~` marks a window guessed from the model family rather than
          reported. */}
      <span
        className="context-bar flex h-6 cursor-default flex-col items-stretch justify-center gap-1 rounded-md px-2 tabular-nums outline-hidden focus-visible:ring-2 focus-visible:ring-(--ring)"
        tabIndex={0}
        aria-label={`Context window: ${num(used)}${windowTokens ? ` of ${num(windowTokens)}` : ''} tokens in use`}
        aria-describedby={open ? tooltipId : undefined}
        data-context-meter
      >
        <span className="leading-none text-ink-soft" style={pct >= 60 ? { color: fillTone(pct) } : undefined}>
          {formatContextTokens(used)}{windowTokens ? ` / ${!windowKnown ? '~' : ''}${formatContextTokens(windowTokens)}` : ''}
        </span>
        <span aria-hidden="true" className="relative block h-0.5 w-full overflow-hidden rounded-full" style={{ background: FREE_COLOR }} data-context-meter-bar>
          {/* Filled by scaling, so a streaming reply repaints the bar without re-laying out the row. */}
          {windowTokens > 0 && <span className="absolute inset-0 origin-left rounded-full transition-transform duration-300" style={{ transform: `scaleX(${pct / 100})`, background: fillTone(pct) }} />}
        </span>
      </span>
      {/* Expanded breakdown: segmented bar + per-source rows with %, plus free space. */}
      {open && createPortal(
        <div
          id={tooltipId}
          className="pointer-events-none fixed z-[100] overflow-hidden rounded-xl border border-line p-3 text-2xs shadow-(--shadow-float)"
          style={{ ...style, background: 'var(--surface)' }}
          role="tooltip"
          data-context-breakdown
        >
          <div className="mb-2 flex items-baseline justify-between">
            <span className="font-semibold text-ink">Context window</span>
            <span className="text-ink-faint">
              {windowTokens ? `${num(used)} / ${num(windowTokens)}` : num(used)}
              {windowTokens ? <span className="ml-1 text-ink-soft">({Math.round(pct)}%)</span> : null}
            </span>
          </div>
          <p className="mb-2 text-ink-faint">{reported
            ? `Reported by Claude Code after its last model call.${reported.window ? '' : ' Window estimated from model family.'}`
            : windowReported ? 'Window reported by the model catalog. Usage is estimated.' : 'Window estimated from model family; the provider has not reported its exact limit.'}</p>
          {/* Segmented usage bar */}
          {windowTokens > 0 && (
            <div className="mb-2 flex h-2 w-full overflow-hidden rounded-full" style={{ background: FREE_COLOR }}>
              {rows.map((r) => (
                <span key={r.src} title={`${r.meta.label}: ${num(r.n)} tok`} style={{ width: `${r.pctWin}%`, background: r.meta.color }} />
              ))}
            </div>
          )}
          {included.length === 0 && !reported?.used && !skill?.tokens && <div className="text-ink-faint">Nothing in context yet.</div>}
          {rows.map((r) => (
            <div key={r.src} className="flex items-center gap-2 py-0.5">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.meta.color }} />
              <span className="min-w-0 flex-1 truncate text-ink-soft">{r.meta.label}</span>
              <span className="shrink-0 tabular-nums text-ink-faint">{num(r.n)} tok</span>
              {windowTokens > 0 && <span className="w-9 shrink-0 text-right tabular-nums text-ink-faint">{r.pctWin < 0.1 ? '<0.1' : r.pctWin.toFixed(1)}%</span>}
            </div>
          ))}
          {windowTokens > 0 && (
            <div className="flex items-center gap-2 py-0.5">
              <span className="h-2 w-2 shrink-0 rounded-full border border-line" style={{ background: FREE_COLOR }} />
              <span className="min-w-0 flex-1 truncate text-ink-soft">Free space</span>
              <span className="shrink-0 tabular-nums text-ink-faint">{num(free)} tok</span>
              <span className="w-9 shrink-0 text-right tabular-nums text-ink-faint">{freePct.toFixed(1)}%</span>
            </div>
          )}
          <div className="mt-1 flex justify-between border-t border-line pt-1 font-medium text-ink">
            <span>Total in use</span>
            <span className="tabular-nums">{num(used)} tok</span>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export const EFFORT_LABEL: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  normal: 'Normal',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export const effortLabel = (level: EffortLevel): string => EFFORT_LABEL[level] ?? level;

/** Only provider-advertised stops. An unspecified default is not a synthetic rung. */
export function effortRungs(saved: EffortLevel, modelId: string | undefined, metadata?: ModelInfo['effort']): { options: EffortLevel[]; index: number; shown: string } {
  const options = modelEffortLevels(modelId, metadata);
  const effective = effectiveEffort(saved, modelId, metadata);
  const index = options.indexOf(effective);
  return { options, index, shown: !options.length ? 'Unavailable' : index < 0 ? 'Provider default' : effortLabel(effective) };
}

type EffortProps = {
  modelId?: string;
  metadata?: ModelInfo['effort'];
  onChanged?: () => void;
  session?: Pick<Session, 'id' | 'effort'> | null;
  onSessionChange?: (s: Session) => void;
};

/**
 * The chat's effort (or the app-wide one without a chat), and setting it.
 *
 * A drag across the slider picks a level per step. The slider shows the
 * picked level at once (`draft`) and only the newest pick is written: one
 * write runs at a time and a pick made meanwhile replaces the one waiting.
 * Before, every step waited on the chat write and a settings refresh before
 * the slider moved, and queued its own pair of round trips, so a drag lagged
 * behind the pointer and replayed every step after it.
 */
function useEffort({ modelId, metadata, onChanged, session, onSessionChange }: EffortProps) {
  const appEffort = useStore((s) => s.settings?.effort);
  const saved = (session ? chatEffort(session, appEffort) : appEffort) ?? 'normal';
  const [draft, setDraft] = React.useState<EffortLevel | null>(null);
  const writes = React.useRef<{ running: boolean; next: EffortLevel | null }>({ running: false, next: null });
  const target = React.useRef({ session, onSessionChange });
  target.current = { session, onSessionChange };
  // The draft is done once what is saved catches up with it, or the chat changes.
  React.useEffect(() => { if (draft && draft === saved) setDraft(null); }, [draft, saved]);
  React.useEffect(() => { setDraft(null); writes.current.next = null; }, [session?.id]);

  const flush = async () => {
    const w = writes.current;
    if (w.running) return;
    w.running = true;
    try {
      while (w.next) {
        const level = w.next;
        w.next = null;
        const { session: chat, onSessionChange: changed } = target.current;
        if (chat) {
          const s = await window.nekko.setSessionOptions(chat.id, { effort: level });
          if (!s) { setDraft(null); continue; }
          changed?.(s);
        }
        // The app-wide effort follows the last pick only.
        if (!w.next) {
          await window.nekko.updateSettings({ effort: level });
          await useStore.getState().refreshSettings();
        }
      }
    } catch (e) {
      w.next = null;
      setDraft(null);
      useStore.getState().pushToast('error', String(e));
    } finally {
      w.running = false;
    }
  };

  const current = draft ?? saved;
  const pick = (level: EffortLevel) => {
    if (level === current) return;
    if (!draft) onChanged?.();
    setDraft(level);
    writes.current.next = level;
    void flush();
  };

  return { pick, ...effortRungs(current, modelId, metadata) };
}

/** Effort runs cool to hot: sky, indigo, violet, pink, amber. */
export const EFFORT_RAMP = ['#38bdf8', '#818cf8', '#a855f7', '#ec4899', '#f97316'] as const;
/** The ramp colour for a level at `f` (0 lowest, 1 highest) of however many rungs the provider offers. */
export function effortColor(f: number): string {
  return EFFORT_RAMP[Math.round(Math.max(0, Math.min(1, f)) * (EFFORT_RAMP.length - 1))];
}
/** A stop's centre on the track: the 4px handle's half-width in from each end. */
const stop = (f: number) => `calc(2px + (100% - 4px) * ${f})`;

/** Lit rungs take the slider's ramp colour at their own place on it; the rest stay faint. Index -1 (no choice yet) lights none. */
export function effortBarColors(index: number, count: number): (string | null)[] {
  return Array.from({ length: count }, (_, i) => i <= index ? effortColor(count > 1 ? i / (count - 1) : 0) : null);
}

/**
 * Effort at a glance as a thin bar under the model chip's name, one segment per
 * level, lit in the Effort slider's colours (the phone's Model and effort
 * button has the same bar). It takes no width; the level is set in the model
 * menu's Effort section.
 */
export function EffortChipBar(props: EffortProps) {
  const { options, index, shown } = useEffort(props);
  return (
    // `contents`: the bar places itself against the chip, not this wrapper.
    <span className="contents" data-effort-gauge data-effort-index={index} data-effort-count={options.length}>
      <span className="sr-only">Effort {shown},</span>
      {options.length > 0 && (
        <span aria-hidden="true" className="effort-chip-bar">
          {effortBarColors(index, options.length).map((c, i) => <i key={i} style={c ? { background: c } : undefined} data-lit={c ? true : undefined} />)}
        </span>
      )}
    </span>
  );
}

/** Effort as a section of the model menu, as the phone's Model and effort panel has it. */
export function EffortSection(props: EffortProps) {
  const { pick, options, index, shown } = useEffort(props);
  const { metadata, session } = props;
  const f = options.length > 1 ? Math.max(0, index) / (options.length - 1) : 0;
  const color = effortColor(f);
  const detail = !options.length
    ? metadata ? 'This provider reports no selectable effort choices for this model.' : 'This provider has not reported effort choices for this model.'
    : session && session.effort == null ? `${shown}. Following this computer’s effort setting.` : shown;
  return (
    <div className="grid min-h-(--q-row-dense) grid-cols-[auto_1fr] items-center gap-x-2 px-2" data-effort-section>
      <span className="shrink-0 text-2xs font-semibold text-ink-faint">Effort</span>
      {options.length > 0 && (
        <span className="effort-track pointer-coarse:h-11" style={{ '--effort-c': color } as React.CSSProperties} data-effort-color={color}>
          <input
            type="range" min={0} max={options.length - 1} step={1} value={Math.max(0, index)}
            disabled={options.length === 1}
            aria-label="Reasoning effort" aria-valuetext={shown}
            onChange={(e) => { const level = options[Number(e.currentTarget.value)]; if (level) pick(level); }}
          />
          {/* Hotter levels glow under the fill. */}
          {f >= 0.75 && options.length >= 4 && <span aria-hidden="true" className="effort-track__glow" style={{ width: stop(f), opacity: f === 1 ? 0.45 : 0.25 }} />}
          <span aria-hidden="true" className="effort-track__seg effort-track__fill" style={{ width: `max(0px, calc((100% - 4px) * ${f} - 4px))`, background: `linear-gradient(90deg, ${EFFORT_RAMP[0]}, ${color})` }} />
          <span aria-hidden="true" className="effort-track__seg effort-track__rest" style={{ width: `max(0px, calc((100% - 4px) * ${1 - f} - 4px))` }} />
          {options.map((o, i) => i > Math.max(0, index) && i < options.length - 1 && <span key={o} aria-hidden="true" className="effort-track__dot" style={{ left: stop(i / (options.length - 1)) }} />)}
          {index >= 0 && <span aria-hidden="true" className="effort-track__handle" style={{ left: stop(f) }} />}
        </span>
      )}
      {/* The level reads right under the slider, in the track's column. */}
      <div className="col-start-2 flex min-w-0 items-center gap-2 pb-1">
        <span title={detail} data-effort-level className={`min-w-0 truncate text-xs font-semibold ${index < 0 ? 'text-ink-soft' : 'text-ink'}`} style={index >= 0 ? { color: `color-mix(in srgb, ${color} 75%, var(--ink))` } : undefined}>{shown}</span>
        {options.length > 0 && index < 0 && (
          <button type="button" className="btn btn-ghost shrink-0 text-xs text-accent" onClick={() => pick(options[0])}>Use {effortLabel(options[0])}</button>
        )}
      </div>
    </div>
  );
}

/**
 * Model-specific effort rungs on a compact slider beside the model picker.
 * Given a chat, it shows and sets that chat's effort (`Session.effort`, which
 * falls back to the app-wide setting); without one it sets the app-wide one.
 */
export function EffortSlider(props: EffortProps) {
  const { pick, options, index, shown } = useEffort(props);
  const { metadata, session } = props;
  const available = options.length > 0;
  const description = index >= 0 ? metadata?.levels.find((level) => level.effort === options[index])?.description : undefined;
  const pop = usePopover(380);
  const step = (by: number) => {
    const next = options[Math.max(0, Math.min(options.length - 1, index + by))];
    if (next) pick(next);
  };
  // The chat follows the app-wide setting when it has no choice of its own,
  // so the sheet footer says so instead of flattening to the same copy.
  const following = session ? session.effort == null : false;
  // A borderless gauge opens the phone-style slider. Arrow keys also step
  // through the advertised choices without opening the popover.
  return (
    <div className="effort-slider flex shrink-0 items-center" title={session ? 'Reasoning effort for this chat' : 'Reasoning effort, remembered for new chats on this computer'}>
      <button
        ref={pop.anchor}
        type="button"
        className="effort-trigger flex h-7 items-center justify-center gap-1.5 rounded-lg px-1 text-2xs text-ink-soft hover:bg-surface-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent"
        disabled={!available}
        title={!available ? metadata ? 'Effort unavailable: this provider reports no selectable effort choices for this model.' : 'Effort unavailable: this provider has not reported effort choices for this model.' : `Reasoning effort: ${shown}`}
        onClick={() => pop.setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); step(1); }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); step(-1); }
        }}
        aria-haspopup="dialog"
        aria-expanded={pop.open}
        aria-label={`Reasoning effort: ${shown}`}
        data-effort-index={index}
        data-effort-count={options.length}
      >
        <EffortDial index={Math.max(0, index)} count={options.length} size={18} />
      </button>
      {pop.open && available && createPortal(
        <div ref={pop.pop} style={pop.style} className="card fixed z-[100] p-4 shadow-(--shadow-float)" role="dialog" aria-label="Reasoning effort" data-effort-popover>
          <div className="flex flex-col items-center gap-3">
            <EffortDial index={Math.max(0, index)} count={options.length} size={96} />
            <span className="text-sm font-semibold text-ink">{shown}</span>
            {description && <p className="text-center text-xs text-ink-soft">{description}</p>}
            <input
              type="range"
              min={0}
              max={options.length - 1}
              step={1}
              value={Math.max(0, index)}
              disabled={options.length === 1}
              aria-label="Reasoning effort"
              aria-valuetext={shown}
              className="w-full accent-(--accent)"
              onChange={(e) => { const level = options[Number(e.currentTarget.value)]; if (level) pick(level); }}
            />
            <div className="flex w-full justify-between gap-1 text-2xs text-ink-faint" aria-hidden="true">
              {options.map((o) => <span key={o} className="min-w-0 break-words text-center" title={metadata?.levels.find((level) => level.effort === o)?.description}>{effortLabel(o)}</span>)}
            </div>
            {index < 0 && <button type="button" className="text-xs text-accent" onClick={() => pick(options[0])}>Use {effortLabel(options[0])}</button>}
            {metadata?.default && options.includes(metadata.default) && <p className="text-2xs text-ink-soft">Provider default: {effortLabel(metadata.default)}</p>}
            <p className="text-center text-2xs leading-snug text-ink-faint">
              {following ? "Following this computer's effort setting. " : ''}Higher effort thinks longer and spends more tokens.
            </p>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
