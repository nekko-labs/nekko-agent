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
import type { BenchFeed, BenchPick, BenchResult, RunOption } from '@nekko-agent/shared';
import { picksFor, resultsFor } from '@nekko-agent/shared';
import { ExternalIcon, HelpIcon } from '../../icons.js';
import { HoverTip } from '../HoverTip.js';
import { formatBytes } from '../runtimes/verdict.js';
import { useStore } from '../../store.js';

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

/** Bytes for a full combo download (base + drafter). */
function comboBytes(opt: RunOption): number {
  return opt.base.sizeBytes + (opt.extra?.sizeBytes ?? 0);
}

function formatSpeed(r: BenchResult | undefined): string {
  if (!r || r.decodeTps == null) return '';
  return `${Math.round(r.decodeTps)} tok/s`;
}

function formatWatts(r: BenchResult | undefined): string {
  if (!r?.avgWatts) return '';
  return `${Math.round(r.avgWatts)} W avg`;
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
          href="nekko://docs/drafters"
          target="_blank"
          rel="noreferrer noopener"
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

function DownloadButton({
  opt,
  isPrimary,
  busy,
  onDownload,
}: {
  opt: RunOption;
  isPrimary: boolean;
  busy: boolean;
  onDownload: (comboId: string) => void;
}) {
  if (!opt.runnable) {
    return <span className="shrink-0 text-xs text-ink-faint">Not in this version of Nekko yet</span>;
  }
  const bytes = comboBytes(opt);
  const label = bytes > 0 ? `Download · ${formatBytes(bytes)}` : 'Download';
  return (
    <button
      className={`btn btn-sm shrink-0 ${isPrimary ? 'btn-primary' : 'btn-outline'}`}
      disabled={busy}
      onClick={() => onDownload(opt.id)}
      aria-label={`Download ${opt.label}`}
    >
      {busy ? 'Queueing...' : label}
    </button>
  );
}

/** One row of the Ways to run table. */
function OptionRow({
  opt,
  tags,
  websiteResult,
  hasNumbers,
  isPrimary,
  busy,
  onDownload,
}: {
  opt: RunOption;
  tags: RunOptionTag[];
  websiteResult: BenchResult | undefined;
  hasNumbers: boolean;
  isPrimary: boolean;
  busy: boolean;
  onDownload: (comboId: string) => void;
}) {
  const labelParts = opt.label.split('+').map((s) => s.trim());
  const base = labelParts[0] ?? opt.label;
  const drafter = labelParts.slice(1).join(' + ') || null;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-xs">
      {/* Label */}
      <div className="min-w-0 flex-1">
        <span className="font-medium text-ink">{base}</span>
        {drafter && (
          <span className="ml-1 text-ink-faint">
            + {drafter} <DrafterTip />
          </span>
        )}
      </div>

      {/* Tags */}
      <div className="flex shrink-0 flex-wrap gap-1">
        {tags.map((t) => <Tag key={t} label={t} />)}
      </div>

      {/* Numbers (hidden when bench data is unavailable) */}
      {hasNumbers && (
        <div className="flex shrink-0 gap-4 tabular-nums text-ink-faint">
          <span title="Decode speed on website-writing tasks">
            {websiteResult ? formatSpeed(websiteResult) : <span className="opacity-40">--</span>}
          </span>
          {websiteResult?.avgWatts != null && (
            <span className="hidden md:inline" title="Average GPU power draw">
              {formatWatts(websiteResult)}
            </span>
          )}
        </div>
      )}

      {/* Download */}
      <DownloadButton opt={opt} isPrimary={isPrimary} busy={busy} onDownload={onDownload} />
    </div>
  );
}

export function RunOptionsSection({ modelKey }: { modelKey: string }) {
  const pushToast = useStore((s) => s.pushToast);
  const [options, setOptions] = useState<RunOption[]>([]);
  const [feed, setFeed] = useState<BenchFeed | null>(null);
  const [hardwareClass, setHardwareClass] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // comboId being queued

  useEffect(() => {
    let live = true;
    // Combos for this model.
    window.nekko.engineRunOptions(modelKey)
      .then((opts) => { if (live) setOptions(opts); })
      .catch(() => undefined);
    // Bench feed: refresh=true fetches at most every 6 h, so safe to call on open.
    window.nekko.benchResults(true)
      .then((resp) => {
        if (!live) return;
        setFeed(resp.feed);
        setHardwareClass(resp.hardwareClass);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [modelKey]);

  if (options.length === 0) return null;

  // Picks for this model and hardware from the bench feed.
  const picks: BenchPick | null = feed && hardwareClass ? picksFor(feed, modelKey, hardwareClass) : null;

  // Determine which combos get which tags.
  const tagsFor = (opt: RunOption): RunOptionTag[] => {
    const tags: RunOptionTag[] = [];
    if (picks?.recommended === opt.id) tags.push('Recommended');
    if (picks?.fastest === opt.id) tags.push('Fastest');
    if (picks?.reliable === opt.id) tags.push('Most reliable');
    // Fallback "Most reliable" when no picks: llama/mtp is the stable default.
    if (!picks && opt.id.endsWith('/llama/mtp')) tags.push('Most reliable');
    return tags;
  };

  // The primary (filled) Download goes to the Recommended combo, or to llama/mtp
  // when no picks are available.
  const primaryId: string | null = picks?.recommended
    ?? options.find((o) => o.id.endsWith('/llama/mtp'))?.id
    ?? null;

  // Whether any row has bench numbers.
  const hasNumbers = feed != null && hardwareClass != null
    && options.some((o) => resultsFor(feed, o.id, hardwareClass).length > 0);

  // GPU display name hint (from hardware class, prettified).
  const gpuHint = hardwareClass
    ? hardwareClass
        .replace(/^nvidia-/, 'NVIDIA ')
        .replace(/^apple-/, 'Apple ')
        .replace(/^amd-/, 'AMD ')
        .replace(/-/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase())
    : null;

  const handleDownload = async (comboId: string) => {
    if (busy) return;
    setBusy(comboId);
    try {
      const res = await window.nekko.engineDownloadRunOption(comboId);
      pushToast(res.ok ? 'info' : 'error', res.message);
    } catch (e) {
      pushToast('error', (e as Error).message ?? 'Download failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="mt-5" data-run-options={modelKey}>
      <div className="flex items-center gap-2">
        <h2 className="text-base font-semibold">Ways to run</h2>
        {hasNumbers && gpuHint && (
          <span className="text-xs text-ink-faint">Measured on {gpuHint}</span>
        )}
      </div>
      <p className="mt-0.5 text-xs text-ink-faint">
        Each row is a different balance of speed, reliability and what you need installed.{' '}
        <a
          className="text-ink-faint underline hover:text-ink"
          href="nekko://docs/drafters"
          target="_blank"
          rel="noreferrer noopener"
        >
          About drafters
        </a>
      </p>

      {hasNumbers && (
        <div className="mt-2 flex gap-x-3 px-0 text-2xs font-medium text-ink-faint">
          <span className="flex-1" />
          <span className="shrink-0 w-20 text-right">website</span>
          <span className="hidden shrink-0 w-16 text-right md:block">GPU avg</span>
          <span className="shrink-0 w-24" />
        </div>
      )}

      <div className="mt-1 flex flex-col gap-y-0">
        {options.map((opt) => {
          const rows = feed && hardwareClass ? resultsFor(feed, opt.id, hardwareClass) : [];
          const websiteResult = rows.find((r) => r.workload === 'website');
          return (
            <OptionRow
              key={opt.id}
              opt={opt}
              tags={tagsFor(opt)}
              websiteResult={websiteResult}
              hasNumbers={hasNumbers}
              isPrimary={opt.id === primaryId}
              busy={busy === opt.id}
              onDownload={handleDownload}
            />
          );
        })}
      </div>
    </section>
  );
}
