/**
 * "Ways to run" section on a model's detail page.
 *
 * Shows the curated run-option combos for a model (from `engine:runOptions`),
 * with measured numbers from the bench feed, Recommended / Fastest / Most
 * reliable tags, download buttons, and a "What is a drafter?" tooltip.
 *
 * The section only renders when at least one combo exists for the model.
 * Numbers are hidden when the bench feed has no data for this hardware class.
 */

import { useEffect, useState } from 'react';
import type { BenchFeed, EngineOption, EngineRuntime, RunOption } from '@nekko-agent/shared';
import { ExternalIcon, HelpIcon } from '../../icons.js';
import { HoverTip } from '../HoverTip.js';
import { formatBytes } from '../runtimes/verdict.js';
import { useStore } from '../../store.js';
import { measuredFor, measuredText, pickedCombos, type Measured } from './runOptionNumbers.js';
import { tx, useTexts, msg } from '../../texts.js';

export const DRAFTER_DOCS = 'https://nekkoagent.com/docs/drafters';
const openDocs = (url: string) => { void window.nekko.openPath(url).catch(() => undefined); };

/** Tags shown on each row. */
type RunOptionTag = 'Recommended' | 'Fastest' | 'Most reliable';

function tagStyle(tag: RunOptionTag): React.CSSProperties {
  if (tag === 'Recommended') {
    return {
      background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
      color: 'var(--accent)',
    };
  }
  if (tag === 'Fastest') {
    return {
      background: 'color-mix(in srgb, var(--success) 12%, transparent)',
      color: 'var(--success)',
    };
  }
  return {
    background: 'var(--surface-2)',
    color: 'var(--ink-faint)',
  };
}

const TAG_LABELS = { Recommended: msg('Recommended'), Fastest: msg('Fastest'), 'Most reliable': msg('Most reliable') } as const;

function Tag({ label }: { label: RunOptionTag }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-2xs font-medium"
      style={tagStyle(label)}
    >
      {tx(TAG_LABELS[label])}
    </span>
  );
}

/** Bytes for the combo's downloads, leaving out a base model that is already on disk. */
function comboBytes(opt: RunOption, baseOnDisk: boolean): number {
  return (baseOnDisk ? 0 : opt.base.sizeBytes) + (opt.extra?.sizeBytes ?? 0);
}

const baseName = (p: string) => p.split(/[\\/]/).pop()?.toLowerCase() ?? '';

/** The engine a way to run needs, when it is not the one Nekko ships with. */
function extraEngine(opt: RunOption, engines: EngineOption[]): { name: string; installed: boolean; runtime?: EngineRuntime } | null {
  if (opt.engine === 'llama') return null;
  const found = engines.find((e) => (e.id as string) === opt.engine);
  return { name: found?.name ?? opt.engine, installed: found?.installed === true, runtime: (found?.runtime ?? opt.engine) as EngineRuntime };
}

const DRAFTER_TIP = [
  msg('A drafter is a small, fast model that works alongside the main one to make replies arrive faster. It is optional; the same model gives the same answers with or without one, just more slowly.'),
  msg("The main model checks every token the drafter suggests; when it agrees, the reply arrives several times faster. The answer is always the main model's."),
];

function DrafterTip() {
  return (
    <HoverTip
      label={DRAFTER_TIP.map((line) => tx(line)).join('\n\n')}
      multiline
      side="top"
      heading={tx('What is a drafter?')}
      content={
        <a
          className="mt-2 inline-flex items-center gap-1 text-xs text-ink-faint hover:text-ink"
          href={DRAFTER_DOCS}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(ev) => { ev.preventDefault(); openDocs(DRAFTER_DOCS); }}
        >
          {tx('Drafter docs')} <ExternalIcon className="h-3 w-3" />
        </a>
      }
    >
      <span role="button" tabIndex={0} className="mode-info" aria-label={tx('What is a drafter?')}>
        <HelpIcon />
      </span>
    </HoverTip>
  );
}

/** One row of the Ways to run list. Space between rows, no borders. */
function OptionRow({
  opt, tags, measured, isPrimary, busy, installNote, bytes, onDownload,
}: {
  opt: RunOption;
  tags: RunOptionTag[];
  measured: Measured | null;
  isPrimary: boolean;
  busy: boolean;
  /** Plain line under the label: what else this press installs or skips. */
  installNote: string | null;
  bytes: number;
  onDownload: (opt: RunOption) => void;
}) {
  const [base, ...rest] = opt.label.split('+').map((s) => s.trim());
  const drafter = rest.join(' + ') || null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-xs" data-run-option={opt.id}>
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-ink">{base}</span>
          {drafter && <span className="text-ink-faint">+ {drafter} <DrafterTip /></span>}
          {tags.map((t) => <Tag key={t} label={t} />)}
        </div>
        {installNote && <p className="mt-0.5 text-ink-faint" data-run-option-note>{installNote}</p>}
      </div>
      {measured && (
        <div className="flex shrink-0 gap-3 tabular-nums text-ink-faint" data-run-option-numbers>
          <span title={measuredText(measured).title} data-run-option-scaled={measured.scale != null ? '' : undefined}>{measuredText(measured).text}</span>
          {measured.perSiteS != null && <span>{measured.scale != null ? '~' : ''}{tx('{n} s a website', { n: Math.round(measured.perSiteS) })}</span>}
          {measured.watts != null && <span className="hidden sm:inline">{Math.round(measured.watts)} W</span>}
        </div>
      )}
      {opt.runnable ? (
        <button
          className={`btn btn-sm shrink-0 ${isPrimary ? 'btn-primary' : 'btn-ghost'}`}
          disabled={busy}
          onClick={() => onDownload(opt)}
          aria-label={tx('Download {name}', { name: opt.label })}
        >
          {busy ? tx('Queueing...') : bytes > 0 ? tx('Download · {size}', { size: formatBytes(bytes) }) : tx('Use')}
        </button>
      ) : (
        <span className="shrink-0 text-ink-faint">{tx('Not in this version of Nekko yet')}</span>
      )}
    </div>
  );
}

/** A way's engine by the name people know it as. */
function engineName(opt: RunOption, engines: EngineOption[]): string {
  return engines.find((e) => (e.id as string) === opt.engine)?.name ?? (opt.engine === 'llama' ? 'llama.cpp' : opt.engine);
}

/**
 * The ways on the engine in use, fastest measured first, and the rest kept for
 * a fold. Without an engine, or when no way runs on it, every way leads as listed.
 */
export function waysForEngine<T extends { engine: string; runnable: boolean }>(options: T[], engineId: string | undefined, speed: (o: T) => number): { leading: T[]; rest: T[] } {
  const here = engineId ? options.filter((o) => o.engine === engineId) : [];
  if (!here.length) return { leading: options, rest: [] };
  const rank = (list: T[]) => [...list].sort((a, b) => Number(b.runnable) - Number(a.runnable) || speed(b) - speed(a));
  return { leading: rank(here), rest: rank(options.filter((o) => o.engine !== engineId)) };
}

export function RunOptionsSection({ modelKey, onPrimary, engine }: {
  modelKey: string;
  onPrimary?: (has: boolean) => void;
  /** The engine in use: its ways lead, fastest first, and the others fold away under one line. */
  engine?: { id: string; name: string };
}) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const [options, setOptions] = useState<RunOption[]>([]);
  const [feed, setFeed] = useState<BenchFeed | null>(null);
  const [hardwareClass, setHardwareClass] = useState<string | null>(null);
  const [speedScale, setSpeedScale] = useState<Record<string, number> | undefined>(undefined);
  const [gpuRoom, setGpuRoom] = useState<number | undefined>(undefined);
  const [engines, setEngines] = useState<EngineOption[]>([]);
  const [installSize, setInstallSize] = useState<Record<string, number>>({});
  const [onDisk, setOnDisk] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    window.nekko.engineRunOptions(modelKey)
      .then((opts) => {
        if (!live) return;
        setOptions(opts);
        // Engine sizes come from the install preview, never from a constant.
        for (const runtime of new Set(opts.filter((o) => o.engine !== 'llama' && o.runnable).map((o) => o.engine))) {
          window.nekko.engineInstallPreview(runtime as EngineRuntime)
            .then((p) => { if (live && p) setInstallSize((s) => ({ ...s, [runtime]: p.sizeBytes })); })
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
    // refresh=true fetches at most every 6 h, so it is safe on open.
    window.nekko.benchResults(true)
      .then((resp) => { if (live) { setFeed(resp.feed); setHardwareClass(resp.hardwareClass); setSpeedScale(resp.speedScale); setGpuRoom(resp.gpuRoomBytes); } })
      .catch(() => undefined);
    window.nekko.engineStatus().then((s) => { if (live) setEngines(s.engines ?? []); }).catch(() => undefined);
    window.nekko.engineModels()
      .then((ms) => { if (live) setOnDisk(new Set(ms.map((m) => baseName(m.path)))); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [modelKey]);

  const picked = feed && hardwareClass ? pickedCombos(feed, modelKey, hardwareClass, options) : {};
  // One filled button: the Recommended way to run, or the Nekko default with no feed.
  const primaryId = options.find((o) => o.id === picked.recommended && o.runnable)?.id
    ?? options.find((o) => o.id.endsWith('/llama/mtp'))?.id
    ?? null;
  const hasPrimary = options.length > 0 && primaryId != null;
  useEffect(() => { onPrimary?.(hasPrimary); return () => onPrimary?.(false); }, [hasPrimary, onPrimary]);

  if (options.length === 0) return null;

  const tagsFor = (opt: RunOption): RunOptionTag[] => {
    const tags: RunOptionTag[] = [];
    if (picked.recommended === opt.id) tags.push('Recommended');
    if (picked.fastest === opt.id) tags.push('Fastest');
    if (picked.reliable === opt.id) tags.push('Most reliable');
    return tags;
  };

  // A way this version cannot run yet shows no numbers: they would read as an offer.
  const measuredAnywhere = (opt: RunOption) => (feed && hardwareClass && opt.runnable ? measuredFor(feed, opt.id, hardwareClass, speedScale) : null);
  // Another GPU's figures say nothing of a way too big for this one: it would run split with system RAM.
  const tooBigHere = (opt: RunOption) => gpuRoom != null && opt.base.sizeBytes + (opt.extra?.sizeBytes ?? 0) > gpuRoom;
  const measuredOf = (opt: RunOption) => {
    const m = measuredAnywhere(opt);
    return m && !m.exact && tooBigHere(opt) ? null : m;
  };
  const anyMeasured = options.map(measuredOf).find((m) => m != null) ?? null;
  const hiddenElsewhere = anyMeasured ? null : options.map(measuredAnywhere).find((m) => m != null && !m.exact) ?? null;
  const approximate = anyMeasured != null && options.some((o) => measuredOf(o)?.exact === false);

  const handleDownload = async (opt: RunOption) => {
    if (busy) return;
    setBusy(opt.id);
    try {
      const need = extraEngine(opt, engines);
      if (need && !need.installed) {
        const inst = await window.nekko.engineInstall(undefined, need.runtime);
        if (!inst.ok) throw new Error(inst.message);
      }
      const res = await window.nekko.engineDownloadRunOption(opt.id);
      pushToast(res.ok ? 'info' : 'error', res.message);
    } catch (e) {
      pushToast('error', (e as Error).message ?? tx('Download failed.'));
    } finally {
      setBusy(null);
    }
  };

  const risksOf = (opt: RunOption) => (feed?.combos[opt.id]?.risks ?? []).slice(0, 3);
  const withRisks = options.filter((o) => risksOf(o).length > 0);
  const speed = (opt: RunOption) => measuredOf(opt)?.tps ?? -1;
  const { leading, rest } = waysForEngine(options, engine?.id, speed);
  const bestHere = Math.max(-1, ...leading.map(speed));
  const fasterElsewhere = rest.find((o) => o.runnable && speed(o) > bestHere);

  const renderRow = (opt: RunOption) => {
    const baseOnDisk = opt.base.file ? onDisk.has(opt.base.file.toLowerCase()) : false;
    const need = extraEngine(opt, engines);
    const notes: string[] = [];
    if (opt.runnable && need && !need.installed) {
      const size = installSize[opt.engine];
      notes.push(size ? tx('Installs {name} first ({size})', { name: need.name, size: formatBytes(size) }) : tx('Installs {name} first', { name: need.name }));
    }
    if (baseOnDisk) notes.push(tx('Base model already downloaded'));
    return (
      <OptionRow
        key={opt.id}
        opt={opt}
        tags={tagsFor(opt)}
        measured={measuredOf(opt)}
        isPrimary={opt.id === primaryId}
        busy={busy === opt.id}
        installNote={notes.length ? notes.join('. ') : null}
        bytes={comboBytes(opt, baseOnDisk)}
        onDownload={handleDownload}
      />
    );
  };

  return (
    <section className={engine ? 'mt-(--q-inline)' : 'mt-5'} data-run-options={modelKey}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        {/* Inside an opened library row it is one group among the row's others, not a page section. */}
        <h2 className={engine ? 'quiet-group-label' : 'text-base font-semibold'}>{engine && options.some((o) => o.engine === engine.id) ? tx('Ways to run on {engine}', { engine: engine.name }) : tx('Ways to run')}</h2>
        {hiddenElsewhere && (
          <span className="text-xs text-ink-faint" data-run-options-measured>
            {tx('Measured on {gpu}, not shown: this model does not fit your GPU', { gpu: hiddenElsewhere.gpu })}
          </span>
        )}
        {anyMeasured && (
          <span className="text-xs text-ink-faint" data-run-options-measured>
            {!approximate ? tx('Measured on {gpu}', { gpu: anyMeasured.gpu }) : anyMeasured.scale != null ? tx('Measured on {gpu}, scaled to your GPU', { gpu: anyMeasured.gpu }) : tx('Measured on {gpu}, not your GPU', { gpu: anyMeasured.gpu })}
          </span>
        )}
      </div>
      <p className="mt-0.5 text-xs text-ink-faint">
        {tx('Each is a different balance of speed, reliability and what you need installed.')}{' '}
        <a
          className="underline hover:text-ink"
          href={DRAFTER_DOCS}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(ev) => { ev.preventDefault(); openDocs(DRAFTER_DOCS); }}
        >
          {tx('About drafters')}
        </a>
      </p>

      <div className="mt-2 flex flex-col gap-y-1">{leading.map(renderRow)}</div>

      {fasterElsewhere && (
        <p className="mt-2 text-xs text-info-text" data-run-options-faster={fasterElsewhere.id}>
          {fasterElsewhere.drafter !== 'none'
            ? tx('On {engine} this model runs at {n} tok/s with {drafter}.', { engine: engineName(fasterElsewhere, engines), n: Math.round(speed(fasterElsewhere)), drafter: fasterElsewhere.label.split('+').slice(1).join('+').trim() })
            : tx('On {engine} this model runs at {n} tok/s.', { engine: engineName(fasterElsewhere, engines), n: Math.round(speed(fasterElsewhere)) })}
        </p>
      )}

      {rest.length > 0 && (
        <details className="mt-2 text-xs" data-run-options-other-engines>
          <summary className="cursor-pointer text-ink-faint hover:text-ink">{tx('On other engines ({n})', { n: rest.length })}</summary>
          <div className="mt-1 flex flex-col gap-y-1">{rest.map(renderRow)}</div>
        </details>
      )}

      {withRisks.length > 0 && (
        <details className="mt-3 text-xs" data-run-options-risks>
          <summary className="cursor-pointer text-ink-faint hover:text-ink">{tx('Risks of each')}</summary>
          <div className="mt-2 flex flex-col gap-3">
            {withRisks.map((opt) => (
              <div key={opt.id}>
                <p className="font-medium text-ink">{opt.label}</p>
                <ul className="mt-0.5 list-disc pl-4 text-ink-faint">
                  {risksOf(opt).map((r) => <li key={r}>{r}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
