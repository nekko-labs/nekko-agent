import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogModel, Recommendations } from '@nekko-agent/shared';
import { formatBytes } from '../runtimes/verdict.js';
import { SearchIcon, WarningIcon, CheckIcon } from '../../icons.js';
import {
  groupFound,
  hardwareLabel,
  isModestMachine,
  localPicks,
  searchPick,
  useModelsSetup,
  type FoundModel,
  type FoundServer,
  type LocalPick,
} from './modelsSetup.js';
import { useModelsData, useStillLoading } from './useModelsData.js';
import { ForYou, PickRow, SectionHead } from './modelsStepParts.js';
import { useStore } from '../../store.js';

type CommitRef = React.MutableRefObject<(() => Promise<void | boolean>) | null>;

/** The words under the step's title, said once. */
export function localLead(foundCount: number, modest: boolean, hardware: string | null): string {
  if (foundCount > 0) return 'Models you already have are ready now. Add more only if you want them.';
  return modest && hardware ? `I picked small models that run on your ${hardware}.` : hardware ? `I picked models that run well on your ${hardware}. Add cloud models next if you have them.` : 'Which models should I run here?';
}

/** The note on a modest machine: what these models are for, and where the big jobs go. */
export const MODEST_NOTE = 'Good for everyday jobs, not big ones.';
export function modestNote(hardware: string): string {
  return `${MODEST_NOTE} Your ${hardware} runs these, but they won’t handle large tasks very well. Add a cloud model next for those.`;
}

export interface LocalPaneProps {
  /** Found models; empty when nothing was found. */
  found: FoundModel[];
  servers: FoundServer[];
  foundOff: string[];
  serversOff: string[];
  onToggleFound: (id: string, on: boolean) => void;
  onToggleServer: (id: string, on: boolean) => void;
  /** The engine's picks, the ones for this person's uses first. */
  picks: LocalPick[];
  /** Every model ticked for download, including ones added from a search. */
  ticked: LocalPick[];
  onTogglePick: (p: LocalPick) => void;
  hardware: string | null;
  modest: boolean;
  /** Search box and what it found. */
  query: string;
  onQuery: (q: string) => void;
  results: Array<LocalPick & { fits: boolean }> | 'searching' | null;
  /** The engine could not say what runs here. */
  recsFailed?: boolean;
}

/**
 * The step from props alone. Found models come first and highlighted (a
 * success-tinted section: they cost nothing), then what the engine recommends
 * for this machine, then a search. Models other apps keep are used where they
 * are: the engine has no move, so there is no "move into Nekko" here.
 */
export function LocalModelsPane(p: LocalPaneProps) {
  const foundTotal = p.found.length + p.servers.length;
  const foundTicked = p.found.filter((m) => !p.foundOff.includes(m.id)).length + p.servers.filter((s) => !p.serversOff.includes(s.id)).length;
  const groups = groupFound(p.found);
  const apps = [...new Set([...groups.map((g) => g.app), ...p.servers.map((s) => s.label)])];
  return (
    <div className="w-full" data-models-step="local">
      <h1 className="text-center text-2xl font-semibold tracking-tight">{foundTotal > 0 ? 'I found models on this computer.' : 'Which models should I run here?'}</h1>
      <p className="mx-auto mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft" data-models-lead>{localLead(foundTotal, p.modest, p.hardware)}</p>

      {foundTotal > 0 && (
        <section className="mt-6 rounded-2xl px-5 py-4" style={{ background: 'var(--success-soft)' }} data-found-section aria-label="Found on this computer">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex" style={{ color: 'var(--success)' }}><CheckIcon className="h-4 w-4" /></span>
            <h2 className="text-sm font-semibold">Found on this computer</h2>
            <span className="text-xs" style={{ color: 'var(--success-text)' }}>Ready now, nothing to download</span>
            <span className="ml-auto text-xs text-ink-faint" data-found-n>{foundTicked} of {foundTotal} ticked</span>
          </div>
          <div className="grid gap-x-5 sm:grid-cols-2">
            {p.found.map((m) => (
              <PickRow key={m.id} on={!p.foundOff.includes(m.id)} title={m.name} detail={m.app} meta={formatBytes(m.sizeBytes)} onToggle={() => p.onToggleFound(m.id, p.foundOff.includes(m.id))} data-found-model={m.id} />
            ))}
            {p.servers.map((s) => (
              <PickRow key={s.id} on={!p.serversOff.includes(s.id)} title={`${s.label} server`} detail={`Running on ${s.baseUrl.replace(/^https?:\/\//, '').replace(/\/v1\/?$/, '')}`} onToggle={() => p.onToggleServer(s.id, p.serversOff.includes(s.id))} data-found-server={s.id} />
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-faint" data-keep-line>
            I run {apps.length ? 'them' : 'it'} where {apps.length ? 'they are' : 'it is'}, so {apps.length ? joinApps(apps) : 'the other app'} keep{apps.length === 1 ? 's' : ''} working as before.
          </p>
        </section>
      )}

      <section className="mt-6" aria-label={foundTotal > 0 ? 'Recommended for you' : 'Recommended for this computer'}>
        <SectionHead aside={`${foundTotal > 0 ? 'Optional · ' : ''}${p.hardware ? `Picked for your ${p.hardware}` : ''}`}>
          {foundTotal > 0 ? 'Recommended for you' : 'Recommended for this computer'}
        </SectionHead>
        {p.recsFailed && <p className="text-xs text-ink-faint">I could not tell what runs on this computer. Search below, or add cloud models next.</p>}
        <div className="grid gap-x-5 sm:grid-cols-2">
          {[...p.picks, ...extraPicks(p)].map((m) => (
            <PickRow
              key={m.key}
              on={p.ticked.some((t) => t.key === m.key)}
              title={m.name}
              badge={m.forYou ? <ForYou /> : undefined}
              detail={`${m.job} · ${formatBytes(m.bytes)}${m.speed ? ` · ${m.speed}` : ''}`}
              meta={<span style={{ color: m.tight ? 'var(--warning-text)' : undefined }}>{m.fit}</span>}
              onToggle={() => p.onTogglePick(m)}
              data-pick={m.key}
            />
          ))}
        </div>
        <label className="quiet-field mt-3 flex items-center gap-2">
          <SearchIcon className="h-4 w-4 shrink-0 text-ink-faint" />
          <input className="min-w-0 flex-1 bg-transparent outline-none" placeholder="Search for a specific model…" value={p.query} onChange={(e) => p.onQuery(e.target.value)} aria-label="Search for a model" autoComplete="off" />
        </label>
        {p.results === 'searching' && <p className="mt-2 text-xs text-ink-faint">Searching…</p>}
        {Array.isArray(p.results) && p.results.length === 0 && <p className="mt-2 text-xs text-ink-faint">No models match &ldquo;{p.query}&rdquo;.</p>}
        {Array.isArray(p.results) && p.results.slice(0, 4).map((m) => (
          <PickRow key={m.key} on={p.ticked.some((t) => t.key === m.key)} disabled={!m.fits && !p.ticked.some((t) => t.key === m.key)} title={m.name} detail={`${m.bytes ? formatBytes(m.bytes) : ''}${m.bytes ? ' · ' : ''}${m.fit}`} onToggle={() => p.onTogglePick(m)} data-result={m.key} />
        ))}
      </section>

      {p.modest && p.hardware && (
        <p className="mt-6 flex items-start gap-2 text-sm text-ink-soft" role="note" data-modest-note>
          <span className="inline-flex" style={{ color: 'var(--warning)' }}><WarningIcon className="mt-0.5 h-4 w-4 shrink-0" /></span>
          <span><b className="font-semibold text-ink">{MODEST_NOTE}</b>{modestNote(p.hardware).slice(MODEST_NOTE.length)}</span>
        </p>
      )}
    </div>
  );
}

function joinApps(apps: string[]) {
  return apps.length <= 1 ? apps.join('') : `${apps.slice(0, -1).join(', ')} and ${apps[apps.length - 1]}`;
}

/** Picks added from a search stay on the list after the search is cleared. */
function extraPicks(p: LocalPaneProps): LocalPick[] {
  return p.ticked.filter((t) => !p.picks.some((x) => x.key === t.key));
}

/**
 * Models on this computer: what is already here, then what this machine can
 * run. Next is always enabled here (the next step asks for a model if none was
 * picked); `commitRef` has nothing to apply, so it only lets the flow move on.
 * `uses` is what setup learned about the person ("code", "writing"...); until
 * the flow saves it, everyday help.
 */
export function LocalModelsStep({ commitRef, uses, onBusy }: {
  commitRef: CommitRef;
  onSubmit?: () => void;
  uses?: readonly string[];
  /** True while the page is still looking at this computer, so setup can hide its buttons until there is something to choose. */
  onBusy?: (busy: boolean) => void;
}) {
  const data = useModelsData();
  const s = useModelsSetup();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LocalPaneProps['results']>(null);
  const seq = useRef(0);
  useStore((st) => st.providers);

  useEffect(() => {
    commitRef.current = async () => true;
    return () => { commitRef.current = null; };
  }, [commitRef]);

  const recs = data.recs && data.recs !== 'failed' ? (data.recs as Recommendations) : null;
  const picks = useMemo(() => (recs ? localPicks(recs, uses) : []), [recs, uses]);
  const found = data.found ?? [];
  const servers = data.servers ?? [];
  const ready = !!(data.recs !== null && data.found !== null && data.servers !== null);

  const busy = useStillLoading(!ready);
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);

  // Seed once, when everything is known: nothing found means the picks for this person's uses are
  // ticked; with found models, the picks stay optional.
  useEffect(() => {
    if (!ready) return;
    s.setKnown(found, servers);
    s.seed(found.length + servers.length > 0 ? [] : picks.filter((p) => p.forYou));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    const q = query.trim();
    const n = ++seq.current;
    if (q.length < 2) { setResults(null); return; }
    setResults('searching');
    const t = setTimeout(() => {
      window.nekko.engineCatalog(q).then((list: CatalogModel[]) => {
        if (n !== seq.current) return;
        const budget = recs?.budget.bytes ?? 0;
        const hits = list.map((m) => searchPick(m, budget || Number.MAX_SAFE_INTEGER)).filter((x): x is NonNullable<typeof x> => !!x);
        setResults(hits);
      }).catch(() => n === seq.current && setResults([]));
    }, 300);
    return () => clearTimeout(t);
  }, [query, recs]);

  if (!ready) return <p className="text-sm text-ink-faint" role="status">Looking at this computer…</p>;
  return (
    <LocalModelsPane
      found={found}
      servers={servers}
      foundOff={s.foundOff}
      serversOff={s.serversOff}
      onToggleFound={s.toggleFound}
      onToggleServer={s.toggleServer}
      picks={picks}
      ticked={s.picks}
      onTogglePick={s.togglePick}
      hardware={recs ? hardwareLabel(recs) : null}
      modest={isModestMachine(recs)}
      query={query}
      onQuery={setQuery}
      results={results}
      recsFailed={data.recs === 'failed'}
    />
  );
}
