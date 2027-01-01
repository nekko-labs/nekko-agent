import React, { useEffect, useState } from 'react';
import { formatBytes } from './storageFormat.js';

/** Under this much free, the notice shows; under `CRITICAL` it takes the warning colour and stays. */
const LOW = 20e9;
const CRITICAL = 5e9;
const SNOOZE_MS = 24 * 3_600_000;
const SNOOZE_DROP = 5e9;
const CHECK_MS = 5 * 60_000;
const KEY = 'nekko.lowDisk.dismissed';

type Dismissed = { at: number; free: number };

/** Fixed amounts, not a share: on a 2 TB disk 10% would warn at 200 GB free (spec: storage-settings). */
export function noticeState(free: number, dismissed: Dismissed | null, now: number): 'hidden' | 'low' | 'critical' {
  if (free >= LOW) return 'hidden';
  if (free < CRITICAL) return 'critical';
  const snoozed = dismissed && now - dismissed.at < SNOOZE_MS && free > dismissed.free - SNOOZE_DROP;
  return snoozed ? 'hidden' : 'low';
}

function readDismissed(): Dismissed | null {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Dismissed | null; } catch { return null; }
}

function writeDismissed(d: Dismissed | null) {
  try { if (d) localStorage.setItem(KEY, JSON.stringify(d)); else localStorage.removeItem(KEY); } catch { /* storage blocked: the notice just comes back */ }
}

/** A quiet band at the top of the window when the disk Nekko's data lives on runs low; links to Settings → Storage. */
export function LowDiskNotice({ openStorage }: { openStorage: () => void }) {
  const [free, setFree] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<Dismissed | null>(readDismissed);
  useEffect(() => {
    let live = true;
    const check = () => window.nekko.getDiskSpace().then((d) => { if (live && d) setFree(d.free); }).catch(() => {});
    void check();
    const t = window.setInterval(check, CHECK_MS);
    return () => { live = false; window.clearInterval(t); };
  }, []);
  // Back above the line, a later dip asks again.
  useEffect(() => { if (free !== null && free >= LOW && dismissed) { writeDismissed(null); setDismissed(null); } }, [free, dismissed]);
  if (free === null) return null;
  const state = noticeState(free, dismissed, Date.now());
  if (state === 'hidden') return null;
  const critical = state === 'critical';
  return (
    <div role="status" data-low-disk={state} className={`fade-in flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2 text-sm ${critical ? 'text-warning-text' : 'border-b border-(--line) text-ink-soft'}`} style={critical ? { background: 'var(--warning-soft)' } : undefined}>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: critical ? 'var(--warning)' : 'var(--neutral)' }} />
      <span>{critical ? `Your disk is nearly out of space: ${formatBytes(free)} free. Builds and downloads may fail.` : `Your disk is almost full: ${formatBytes(free)} free.`}</span>
      <span className="ml-auto flex gap-2">
        <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={openStorage}>See what's using it</button>
        {!critical && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => { const d = { at: Date.now(), free }; writeDismissed(d); setDismissed(d); }}>Not now</button>}
      </span>
    </div>
  );
}

/** A day's loss worth asking about (#5402): the 2026-12-20 machine lost about 30 GB in a day. */
const DROP = 15e9;
const DAY = 24 * 3_600_000;
const WEEK = 7 * DAY;
const SAMPLES_KEY = 'nekko.disk.samples';
const DROP_SNOOZE_KEY = 'nekko.diskDrop.snoozedUntil';

type Sample = { at: number; free: number };

/** Add a free-space reading, keeping a day's worth (plus a margin) at most one per 5 minutes. */
export function addSample(samples: Sample[], s: Sample): Sample[] {
  const kept = samples.filter((x) => s.at - x.at < DAY + 2 * 3_600_000 && x.at <= s.at);
  const last = kept[kept.length - 1];
  return last && s.at - last.at < CHECK_MS - 1000 ? [...kept.slice(0, -1), { at: last.at, free: s.free }] : [...kept, s];
}

/** How much free space fell over the last day: the most free in the last 24 h against now. */
export function dayDrop(samples: Sample[], now: number): number {
  const day = samples.filter((s) => now - s.at <= DAY);
  if (day.length < 2) return 0;
  return Math.max(0, Math.max(...day.map((s) => s.free)) - day[day.length - 1].free);
}

function readSamples(): Sample[] {
  try { const v = JSON.parse(localStorage.getItem(SAMPLES_KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** "Your agents have used 18 GB in the last day": a band suggesting Storage's suggestions, at most weekly. The figure is the disk's whole fall, other apps' writes included. */
export function DiskDropNotice({ openStorage }: { openStorage: () => void }) {
  const [drop, setDrop] = useState(0);
  const [free, setFree] = useState<number | null>(null);
  const [snoozed, setSnoozed] = useState(() => Number(localStorage.getItem(DROP_SNOOZE_KEY)) > Date.now());
  useEffect(() => {
    let live = true;
    const check = () => window.nekko.getDiskSpace().then((d) => {
      if (!live || !d) return;
      const now = Date.now();
      const samples = addSample(readSamples(), { at: now, free: d.free });
      try { localStorage.setItem(SAMPLES_KEY, JSON.stringify(samples)); } catch { /* storage blocked: no trend */ }
      setFree(d.free);
      setDrop(dayDrop(samples, now));
    }).catch(() => {});
    void check();
    const t = window.setInterval(check, CHECK_MS);
    return () => { live = false; window.clearInterval(t); };
  }, []);
  // The low-disk band already speaks when free space is under its line.
  if (snoozed || drop < DROP || free === null || free < LOW) return null;
  const snooze = () => { setSnoozed(true); try { localStorage.setItem(DROP_SNOOZE_KEY, String(Date.now() + WEEK)); } catch { /* dismissed for this window */ } };
  return (
    <div role="status" data-disk-drop className="fade-in flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-(--line) px-5 py-2 text-sm text-ink-soft">
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: 'var(--neutral)' }} />
      <span>Your agents have used {formatBytes(drop)} in the last day. {formatBytes(free)} is free.</span>
      <span className="ml-auto flex gap-2">
        <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={() => { snooze(); openStorage(); }}>See suggestions</button>
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={snooze}>Not now</button>
      </span>
    </div>
  );
}
