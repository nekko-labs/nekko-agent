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
import { measuredFor, pickedCombos, type Measured } from './runOptionNumbers.js';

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

function Tag({ label }: { label: RunOptionTag }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-2xs font-medium"
      style={tagStyle(label)}
    >
      {label}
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

const DRAFTER_TIP = `A drafter is a small, fast model that works alongside the main one to make replies arrive faster. It is optional; the same model gives the same answers with or without one, just more slowly.

The main model checks every token the drafter suggests; when it agrees, the reply arrives several times faster. The answer is always the main model's.`;

function DrafterTip() {
  return (
    <HoverTip
      label={DRAFTER_TIP}
      multiline
      side="top"
      heading="What is a drafter?"
      content={
        <a
          className="mt-2 inline-flex items-center gap-1 text-xs text-ink-faint hover:text-ink"
          href={DRAFTER_DOCS}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(ev) => { ev.preventDefault(); openDocs(DRAFTER_DOCS); }}
        >
          Drafter docs <ExternalIcon className="h-3 w-3" />
        </a>
      }
    >
      <span role="button" tabIndex={0} className="mode-info" aria-label="What is a drafter?">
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
          <span>{Math.round(measured.tps)} tok/s</span>
          {measured.perSiteS != null && <span>{Math.round(measured.perSiteS)} s a website</span>}
          {measured.watts != null && <span className="hidden sm:inline">{Math.round(measured.watts)} W</span>}
        </div>
      )}
      {opt.runnable ? (
        <button
          className={`btn btn-sm shrink-0 ${isPrimary ? 'btn-primary' : 'btn-ghost'}`}
          disabled={busy}
          onClick={() => onDownload(opt)}
          aria-label={`Download ${opt.label}`}
        >
          {busy ? 'Queueing...' : bytes > 0 ? `Download · ${formatBytes(bytes)}` : 'Use'}
        </button>
      ) : (
        <span className="shrink-0 text-ink-faint">Not in this version of Nekko yet</span>
      )}
    </div>
  );
}

export function RunOptionsSection({ modelKey, onPrimary }: { modelKey: string; onPrimary?: (has: boolean) => void }) {
  const pushToast = useStore((s) => s.pushToast);
  const [options, setOptions] = useState<RunOption[]>([]);
  const [feed, setFeed] = useState<BenchFeed | null>(null);
  const [hardwareClass, setHardwareClass] = useState<string | null>(null);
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
      .then((resp) => { if (live) { setFeed(resp.feed); setHardwareClass(resp.hardwareClass); } })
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
  const measuredOf = (opt: RunOption) => (feed && hardwareClass && opt.runnable ? measuredFor(feed, opt.id, hardwareClass) : null);
  const anyMeasured = options.map(measuredOf).find((m) => m != null) ?? null;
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
      pushToast('error', (e as Error).message ?? 'Download failed.');
    } finally {
      setBusy(null);
    }
  };

  const risksOf = (opt: RunOption) => (feed?.combos[opt.id]?.risks ?? []).slice(0, 3);
  const withRisks = options.filter((o) => risksOf(o).length > 0);

  return (
    <section className="mt-5" data-run-options={modelKey}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-base font-semibold">Ways to run</h2>
        {anyMeasured && (
          <span className="text-xs text-ink-faint" data-run-options-measured>
            {approximate ? `Measured on ${anyMeasured.gpu}, not your GPU` : `Measured on ${anyMeasured.gpu}`}
          </span>
        )}
      </div>
      <p className="mt-0.5 text-xs text-ink-faint">
        Each is a different balance of speed, reliability and what you need installed.{' '}
        <a
          className="underline hover:text-ink"
          href={DRAFTER_DOCS}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(ev) => { ev.preventDefault(); openDocs(DRAFTER_DOCS); }}
        >
          About drafters
        </a>
      </p>

      <div className="mt-2 flex flex-col gap-y-1">
        {options.map((opt) => {
          const baseOnDisk = opt.base.file ? onDisk.has(opt.base.file.toLowerCase()) : false;
          const need = extraEngine(opt, engines);
          const notes: string[] = [];
          if (opt.runnable && need && !need.installed) {
            const size = installSize[opt.engine];
            notes.push(size ? `Installs ${need.name} first (${formatBytes(size)})` : `Installs ${need.name} first`);
          }
          if (baseOnDisk) notes.push('Base model already downloaded');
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
        })}
      </div>

      {withRisks.length > 0 && (
        <details className="mt-3 text-xs" data-run-options-risks>
          <summary className="cursor-pointer text-ink-faint hover:text-ink">Risks of each</summary>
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
