import { useEffect, useId, useMemo, useState } from 'react';
import type { CatalogModel, CatalogSort, DownloadJob, EngineBackend, EngineMemory, EngineOption, EngineSettings, ImageRecommendedOption, ModelFormat, Recommendations, ResidentModel } from '@nekko-agent/shared';
import { modelKeyOf } from '@nekko-agent/shared';
import { ModelLibrary } from './ModelLibrary.js';
import { SupportedEngines } from './SupportedEngines.js';
import { ModelSetup } from './ModelSetup.js';
import { FoldSub } from './FoldSub.js';
import { draftStem, stemMatches } from './draftModels.js';
import { RunOptionsSection } from './RunOptionsSection.js';
import { ModelDetail, ago } from './ModelDetail.js';
import { RecommendedModels, imageFitText } from './RecommendedModels.js';
import { CheckIcon, ChevronIcon, SearchIcon, WarningIcon } from '../../icons.js';
import { Badge, StatusDot } from '../primitives/index.js';
import { DownloadRows, downloadMatches, listedDownloads } from './DownloadsPanel.js';
import { familyKind, groupDraftDownloads, groupModelFamilies, gpuGuidance, modelFamilyName, MODEL_SORT_LABELS, setUpPictureModels, shelveCatalog, smallestVariant, sortModelFamilies, type FamilyKind, type LibraryModel, type ModelFamily, type ModelSort } from './modelFamilies.js';
import { useModelRowActions } from './ModelRowActions.js';
import { pictureModelBlurb, pictureTimeText } from './pictureModelText.js';
import { useStore } from '../../store.js';
import { formatBytes, formatCount } from '../runtimes/verdict.js';
import { familyProblem, localTypeLabel, paramsText, sizeRangeText } from './modelFacts.js';
import { companionKind, installedCompanionPairs, unpairedCompanionReason } from './installedCompanions.js';
import { ModelGpuFacts } from './ModelGpuFacts.js';
import { tx, useTexts, msg } from '../../texts.js';

/**
 * Models: one list and one search.
 *
 * The list leads with what is downloading (in its downloading state, until it
 * lands), then the models on this machine, then, once there is a search, what
 * Hugging Face has that is not here yet. "Do I have qwen" and "get me qwen" are
 * one box: the matches on disk come first and the rest follow (#4148). The
 * engine in use sits on a line above the search.
 *
 * Every row opens in place, under itself, one at a time (#4084). A model on
 * disk opens to its ways to run on the engine in use (where Nekko has measured
 * them), its variants, what it needs on the GPU and its other builds; a model
 * not downloaded yet opens to its builds, each with Download. A model with a
 * problem (its last load failed, it cannot run here, its projector is missing)
 * wears a warning on its row, never the check a healthy one would.
 *
 * This page used to be two halves behind a switch, "On this machine" and "Find
 * new models", with Downloads and Folders as tabs beside them. Downloads are
 * now rows at the top of the list and the folders a fold above it.
 *
 * Picture and video models are held to a shorter list than chat ones. A chat
 * GGUF is one file that starts; a picture model also needs a text encoder and
 * a VAE, so only the ones Nekko has set up are listed, and what else a search
 * finds from known publishers waits behind "Show more from Hugging Face".
 */
/** Whether a family is on this machine or one to download: it decides the family's second line. */
export type ModelsMode = 'installed' | 'find';

/** The tabs above the list: what a model makes, then the picks for this machine in place of the list. */
export type KindTab = 'all' | FamilyKind | 'best';

/** The kind filter above the list: what a model makes. */
export const KIND_FILTERS: { id: 'all' | FamilyKind; label: string }[] = [
  { id: 'all', label: msg('All') },
  { id: 'chat', label: msg('Chat') },
  { id: 'image', label: msg('Pictures') },
  { id: 'video', label: msg('Video') },
  { id: 'draft', label: msg('Drafts') },
];

/** The tab after the kinds: the picks for this machine, shown in place of the list. */
export const BEST_TAB = { id: 'best', label: msg('Best for this machine') } as const;

/** One line under the filter when it needs saying: what the list can and cannot do for that kind. */
export function kindNote(kind: KindTab, query: string, shown: number): string | null {
  if (kind === 'video') return tx('Wan 2.2 TI2V 5B makes short clips in a Photo chat (experimental, needs a graphics card).');
  if (kind === 'image' && !query.trim() && !shown) return tx('No picture models here yet. Download one from Best for this machine, or search Hugging Face.');
  return null;
}

/** The fit line of a set-up picture model: the recommendation's own answer, not the chat estimate from file size. */
export function setUpFitText(o: ImageRecommendedOption): string {
  return o.fit === 'tooBig' ? tx('Too large for this computer') : imageFitText(o).text;
}

/** The set-up model a family holds, if any: the list then says its name and what it is for, not a repository's. */
export function setUpModelOf(f: ModelFamily, picks: ImageRecommendedOption[]): ImageRecommendedOption | undefined {
  return picks.find(p => f.catalog.some(m => m.id === p.repo) || f.local.some(m => m.sourceRepo === p.repo));
}

/** The families a search found that Nekko has not set up: nothing on disk, and every source from the "more" shelf. */
export function isMoreFamily(f: ModelFamily, more: Set<string>): boolean {
  return !f.local.length && f.catalog.length > 0 && f.catalog.every(m => more.has(m.id));
}

/** The families on disk, or the ones only downloadable: the list shows the first, then the second. */
export function familiesFor(mode: ModelsMode, families: ModelFamily[]): ModelFamily[] {
  return families.filter(f => (mode === 'installed' ? f.local.length > 0 : f.catalog.length > 0));
}

/** The second line of a family's row: its problem when it has one, else its size, its parameters and whether it fits. */
export function familyLine(f: ModelFamily, mode: ModelsMode, memory: EngineMemory | undefined, setUp?: ImageRecommendedOption): { text: string; tone: 'danger' | 'warning' | 'faint'; title?: string } {
  const problem = mode === 'installed' ? familyProblem(f.local) : null;
  if (problem) return { text: problem.text, tone: problem.tone, title: problem.detail };
  if (setUp) {
    const time = pictureTimeText(setUp);
    return { text: [pictureModelBlurb(setUp), f.local.length ? null : setUpFitText(setUp), time?.text].filter(Boolean).join(' · '), tone: 'faint', title: time?.title };
  }
  const smallest = smallestVariant(f.local);
  const params = paramsText(f.name, smallest?.parameterSize ?? f.catalog.find(m => m.parameterSize)?.parameterSize);
  if (mode === 'installed' && smallest) {
    const loaded = f.local.some(m => m.loaded);
    const size = f.local.length > 1 ? tx('{n} variants, {sizes}', { n: f.local.length, sizes: sizeRangeText(f.local.map(m => m.sizeBytes)) ?? 'null' }) : formatBytes(smallest.sizeBytes);
    const fit = loaded ? tx('in memory') : gpuGuidance(smallest.sizeBytes, memory, smallest);
    return { text: [params, size, fit].filter(Boolean).join(' · '), tone: !loaded && (smallest.gpuFit === 'partial' || smallest.gpuFit === 'wont') ? 'warning' : 'faint', title: tx('Planner result for the smallest downloaded variant') };
  }
  const sizes = f.catalog.flatMap(m => m.quants.map(q => q.sizeBytes ?? 0)).filter(Boolean);
  const quants = f.catalog.reduce((n, m) => n + m.quants.length, 0);
  const fit = gpuGuidance(sizes.length ? Math.min(...sizes) : undefined, memory);
  const estimated = memory?.kind !== 'ram' && fit !== tx('GPU fit unknown') ? tx(' (estimated)') : '';
  const smallestFits = fit === tx('Fits on GPU') ? tx('smallest fits on GPU')
    : fit === tx('Fits on GPU, but limited context size') ? tx('smallest fits on GPU, but limited context size') : fit;
  const range = sizeRangeText(sizes);
  return {
    text: [quants > 1 ? `${tx('{n} versions', { n: quants })}${range ? `, ${range}` : ''}` : range, familyKind(f) === 'draft' ? tx('Needs a base model') : `${quants > 1 ? smallestFits : fit}${estimated}`].filter(Boolean).join(' · '),
    tone: 'faint',
    title: tx('Estimate from file size, not a measured context limit'),
  };
}

/** Why a new family sits where it does: the figure the chosen order goes by. Best match has none. */
export function sortFact(f: Pick<ModelFamily, 'catalog'>, sort: CatalogSort): string | null {
  const top = (values: (number | undefined)[]) => Math.max(-1, ...values.filter((n): n is number => n !== undefined));
  if (sort === 'newest') { const at = top(f.catalog.map(m => m.createdAt)); return at < 0 ? null : tx('added {when}', { when: ago(at) }); }
  if (sort === 'downloads') { const n = top(f.catalog.map(m => m.downloads)); return n < 0 ? null : tx('{n} downloads', { n: formatCount(n) }); }
  return null;
}

/** The run-options key of a family Nekko has measured ways to run for, from its name or any of its sources. */
export function waysKeyOf(f: Pick<ModelFamily, 'name' | 'local' | 'catalog'>): string | null {
  for (const id of [f.name, ...f.local.flatMap(m => [m.sourceRepo ?? '', m.name]), ...f.catalog.map(m => m.id)]) {
    const key = id && modelKeyOf(id);
    if (key) return key;
  }
  return null;
}

/** The names of the models in memory other than `selfId`, as the library reads them. */
export function residentNames(resident: ResidentModel[], models: LibraryModel[], selfId: string): string[] {
  return resident.filter(r => r.id !== selfId).map(r => modelFamilyName(models.find(m => m.id === r.id)?.name ?? r.id));
}

const LINE_TONE ={ danger: 'text-danger-text', warning: 'text-warning-text', faint: 'text-ink-faint' } as const;

const MODEL_SOURCES = [
  { id: 'huggingface', label: 'Hugging Face', url: null },
  { id: 'docker', label: 'Docker Hub', url: 'https://hub.docker.com/u/ai' },
  { id: 'modelscope', label: 'ModelScope', url: 'https://modelscope.cn/models' },
  { id: 'kaggle', label: 'Kaggle Models', url: 'https://www.kaggle.com/models' },
] as const;

function DraftDownload({ repo, models, memory, onChanged }: {
  repo: CatalogModel;
  models: LibraryModel[];
  memory?: EngineMemory;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const sizes = repo.quants.flatMap(q => q.sizeBytes ? [q.sizeBytes] : []);
  return (
    <FoldSub title={<span className="inline-flex flex-wrap items-center gap-2"><span className="break-all">{repo.id}</span><Badge tone="neutral" variant="soft">{tx('Draft model')}</Badge></span>} meta={sizes.length ? sizeRangeText(sizes) : undefined}
      onToggle={event => setOpen(event.currentTarget.open)}>
      {open && <ModelDetail modelId={repo.id} installed={models.filter(m => m.sourceRepo === repo.id || m.id.includes(repo.id.replace('/', '_')))}
        memory={memory} onBack={() => setOpen(false)} onQueued={onChanged} embedded runOptions={false} />}
    </FoldSub>
  );
}

export function ModelsHome({
  providerId,
  models: allModels,
  jobs = [],
  canLoad,
  memory,
  resident,
  settings,
  onChanged,
  mlx = false,
  airllmBackend,
  engines = [],
}: {
  providerId: string;
  /** The chat engines, for the line above the list and the order of each model's ways to run. */
  engines?: EngineOption[];
  models: LibraryModel[];
  /** The model download jobs: the ones still going (and the failed ones) lead the list. */
  jobs?: DownloadJob[];
  canLoad: boolean;
  memory?: EngineMemory;
  /** The models actually in memory right now, for where each loaded variant sits. */
  resident: ResidentModel[];
  settings: EngineSettings;
  onChanged: () => void;
  onOpenModel?: (id: string) => void;
  /** An Apple Silicon Mac, where the catalog also offers MLX checkpoints. */
  mlx?: boolean;
  /** The AirLLM build for this machine, when AirLLM runs here: the catalog then offers original safetensors weights. */
  airllmBackend?: EngineBackend;
}) {
  useTexts();
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<CatalogModel[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [repoId, setRepoId] = useState<string | null>(null);
  // A search covers every file type this machine can run unless narrowed to one.
  const [sourceId, setSourceId] = useState<(typeof MODEL_SOURCES)[number]['id']>('huggingface');
  const source = MODEL_SOURCES.find(option => option.id === sourceId) ?? MODEL_SOURCES[0];
  const external = source.url !== null;
  const [format, setFormat] = useState<ModelFormat | 'all'>('all');
  const formats = useMemo(() => (['gguf', mlx && 'mlx', airllmBackend && 'safetensors'] as const).filter((f): f is ModelFormat => !!f), [mlx, airllmBackend]);
  const [kind, setKind] = useState<KindTab>('all');
  const [recs, setRecs] = useState<Recommendations | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [sortBy, setSortBy] = useState<ModelSort>('recent');
  const [webSort, setWebSort] = useState<CatalogSort>('best');
  const detailId = useId();
  const actions = useModelRowActions(providerId, onChanged);
  // A model being deleted leaves the list at once; Undo brings it back (#2406).
  const models = useMemo(() => actions.removing.size ? allModels.filter(m => !actions.removing.has(m.id)) : allModels, [allModels, actions.removing]);
  const emptyLibrary = models.length === 0;
  const webQuery = query.trim();
  // Best for this machine shows the picks in place of the list; a search goes back to the list.
  // An empty library has nothing else to show, so it opens on them.
  const showBest = !external && !webQuery && (kind === 'best' || (kind === 'all' && emptyLibrary));
  const listKind: 'all' | FamilyKind = kind === 'best' ? 'all' : kind;

  useEffect(() => {
    let live = true;
    window.nekko.machineRecommendations().then(r => { if (live) setRecs(r); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  // A search covers Hugging Face as well as the disk. With none, the catalog is
  // the starter list, so a model on disk can still offer its other quants.
  useEffect(() => {
    if (external) {
      setCatalog([]);
      setSearching(false);
      setError('');
      return;
    }
    let live = true;
    setSearching(true);
    setError('');
    const timer = setTimeout(() => {
      // Without a search, the starter list (GGUF) is the catalog whatever the format.
      const asked: ModelFormat[] = format !== 'all' ? [format] : webQuery ? formats : ['gguf'];
      Promise.all(asked.map(f => window.nekko.engineCatalog(webQuery || undefined, f, webSort))).then((lists) => {
        if (live) setCatalog(mergeCatalogs(lists, webQuery ? webSort : 'best'));
      }).catch(() => {
        if (live) { setCatalog([]); setError(tx('Hugging Face is unavailable. Your downloaded models are still here.')); }
      }).finally(() => { if (live) setSearching(false); });
    }, webQuery ? 350 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [webQuery, format, formats, external, webSort]);
  // A new search starts with nothing open and the remixes folded.
  useEffect(() => { setShowMore(false); }, [webQuery]);

  // A jump to one model's settings from elsewhere: when it is not in memory its
  // drawer lives in its family's variant list, so that family is opened and
  // any search or kind filter that would hide it is cleared. ModelLibrary then
  // opens the row and clears the request.
  const focus = useStore((s) => s.localModelFocus);
  const focusLoaded = !!focus && resident.some((r) => r.id === focus);
  const picks = useMemo(() => setUpPictureModels(recs), [recs]);
  // The starter list stays chat only: the picks join it under Pictures or Video, or once there is a search.
  const shelves = useMemo(() => shelveCatalog(external ? [] : catalog, external ? [] : picks, models, !external && (listKind !== 'all' || !!webQuery)), [catalog, picks, models, listKind, webQuery, external]);
  const { byBase, pairedIds } = useMemo(() => installedCompanionPairs(models), [models]);
  const families = useMemo(
    () => groupModelFamilies(models.filter(m => !pairedIds.has(m.id)), [...shelves.listed, ...shelves.more]),
    [models, shelves, pairedIds],
  );
  const { rows: matching, byFamily: draftDownloads } = useMemo(() => {
    const words = webQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = families.filter(f => {
      if (listKind !== 'all' && familyKind(f) !== listKind) return false;
      const companions = f.local.flatMap(m => byBase.get(m.id) ?? []);
      const searchable = [f.name,
        ...f.local.flatMap(m => [m.name, m.sourceRepo, m.quantization, m.folderProvider]),
        ...companions.flatMap(({ model }) => [model.name, model.id, model.sourceRepo]),
        ...f.catalog.flatMap(m => [m.name, m.id, ...m.tags]),
      ].join(' ').toLowerCase();
      return words.every(word => searchable.includes(word));
    });
    return groupDraftDownloads(families, matches);
  }, [families, webQuery, listKind, byBase]);
  useEffect(() => {
    if (!focus || focusLoaded) return;
    const family = families.find(f => f.local.some(m => m.id === focus || byBase.get(m.id)?.some(({ model }) => model.id === focus)));
    if (!family) return;
    setQuery('');
    setKind('all');
    setSelectedKey(family.key);
    setRepoId(null);
  }, [focus, focusLoaded, families, byBase]);

  // Downloads first, then what is on this machine, then what can be downloaded.
  const downloads = useMemo(() => listedDownloads(jobs).filter(g => downloadMatches(g, webQuery)), [jobs, webQuery]);
  const installedRows = useMemo(() => sortModelFamilies(familiesFor('installed', matching), sortBy), [matching, sortBy]);
  // Not downloaded yet: only once there is something to look for (a search, or Pictures and Video, which list the set-up picks).
  const browsing = !!webQuery || listKind === 'image' || listKind === 'video';
  const moreIds = useMemo(() => new Set(shelves.more.map(m => m.id)), [shelves]);
  // In the order the search answered (the chosen sort), not by name.
  const newRows = useMemo(() => {
    if (!browsing) return [];
    const rank = new Map(catalog.map((m, i) => [m.id, i]));
    const at = (f: ModelFamily) => Math.min(...f.catalog.map(m => rank.get(m.id) ?? catalog.length));
    return matching.filter(f => !f.local.length && f.catalog.length > 0).sort((a, b) => at(a) - at(b));
  }, [browsing, matching, catalog]);
  const extra = useMemo(() => newRows.filter(f => isMoreFamily(f, moreIds)), [newRows, moreIds]);
  const newMain = useMemo(() => newRows.filter(f => !extra.includes(f)), [newRows, extra]);
  const visible = [...installedRows, ...newMain, ...(showMore ? extra : [])];
  const note = external ? null : kindNote(kind, query, installedRows.length + newMain.length + extra.length);
  const selected = visible.find(f => f.key === selectedKey);
  const selectFamily = (key: string | null) => { setSelectedKey(key); setRepoId(null); };
  const repositories = external ? [] : [...new Set([...(selected?.catalog.map(m => m.id) ?? []), ...(selected?.local.map(m => m.sourceRepo).filter((id): id is string => Boolean(id)) ?? [])])];
  const selectedRepo = repositories.includes(repoId ?? '') ? repoId! : repositories[0];
  const residentById = useMemo(() => new Map(resident.map(r => [r.id, r])), [resident]);

  const row = (f: ModelFamily) => {
    const installed = f.local.length > 0;
    const setUp = setUpModelOf(f, picks);
    const line = familyLine(f, installed ? 'installed' : 'find', memory, setUp);
    const companionReason = installed && f.local.every(companionKind) ? unpairedCompanionReason(f.local[0]) : undefined;
    const problem = companionReason ? { text: tx('Needs a base'), detail: companionReason, tone: 'warning' } as const : installed ? familyProblem(f.local) : null;
    const loaded = f.local.some(m => m.loaded);
    const on = selected?.key === f.key;
    const versions = f.local.length > 1 ? tx('{n} versions', { n: f.local.length }) : null;
    const types = [...new Set(f.local.map(localTypeLabel))];
    const type = familyKind(f) === 'video' ? tx('Video generation') : types.length === 1 ? types[0] : tx('Mixed types');
    const facts = installed && [type, versions, sizeRangeText(f.local.map(m => m.sizeBytes).filter(n => n > 0))].filter(Boolean).join(' · ');
    const draftCount = draftDownloads.get(f.key)?.length;
    const smallest = installed ? smallestVariant(f.local) : undefined;
    return <div key={f.key} className="fold-panel mt-(--q-group)" data-open={on || undefined} data-model-family-row={installed ? 'installed' : 'new'}>
      <button type="button" data-model-family={f.key} className="fold-panel-head w-full text-left" aria-expanded={on} aria-controls={on ? detailId : undefined} onClick={() => selectFamily(on ? null : f.key)}>
        <span className="fold-panel-title min-w-0">
          <span className="min-w-0 break-words">{setUp?.name ?? f.name}</span>
          <ChevronIcon className="fold-panel-chevron" aria-hidden="true" />
        </span>
        {f.local.some(actions.isDefault) && <span className="text-xs text-accent">{tx('Default')}</span>}
        <span className="ml-auto flex min-w-0 flex-wrap items-center gap-2 text-xs">
          {facts && !problem && <span className="text-ink-faint" data-model-facts>{facts}</span>}
          <span className={companionReason ? 'text-warning-text' : LINE_TONE[line.tone]} title={companionReason ? undefined : line.title} data-model-line>
            {installed && !problem ? (loaded ? tx('In memory') : gpuGuidance(smallest?.sizeBytes, memory, smallest)) : companionReason ?? [!installed && webQuery && sortFact(f, webSort), line.text].filter(Boolean).join(' · ')}
          </span>
          {draftCount && <span className="text-ink-soft">{draftCount === 1 ? tx('1 add-on') : tx('{n} add-ons', { n: draftCount })}</span>}
          {problem ? (
            <span className={`shrink-0 ${problem.tone === 'danger' ? 'text-danger' : 'text-warning'}`} role="img" aria-label={`${problem.text}: ${problem.detail}`} title={problem.detail} data-family-problem><WarningIcon className="h-4 w-4" /></span>
          ) : loaded ? (
            <span className="shrink-0" role="img" aria-label={tx('In memory')} title={tx('In memory')}><StatusDot tone="success" size={6} /></span>
          ) : smallest && (smallest.gpuFit === 'partial' || smallest.gpuFit === 'wont') ? (
            <span className="shrink-0 text-warning-text" aria-hidden="true" title={line.title} data-model-fit={smallest.gpuFit}><WarningIcon className="h-4 w-4" /></span>
          ) : smallest && (smallest.gpuFit === 'full' || smallest.gpuFit === 'cpu') ? (
            <span className="shrink-0 text-success" aria-hidden="true" title={line.title} data-model-fit={smallest.gpuFit}><CheckIcon className="h-4 w-4" /></span>
          ) : null}
        </span>
      </button>
      {on && openFamily(f)}
    </div>;
  };

  const firstVariant = selected?.local.filter(m => !companionKind(m)).sort((a, b) => Number(b.loaded) - Number(a.loaded) || b.sizeBytes - a.sizeBytes)[0];
  const using = engines.find(e => e.inUse);
  const waysKey = selected ? waysKeyOf(selected) : null;

  /**
   * What a row opens to, under itself. A model on disk: how it can run on the
   * engine in use (when Nekko has measured it), the files on disk, what they
   * need on the GPU, and the other sizes its publisher offers, folded. A model
   * not downloaded yet: its ways to run, then its builds, open.
   */
  const openFamily = (f: ModelFamily) => {
    const installed = f.local.length > 0;
    const draftFamily = familyKind(f) === 'draft';
    const stemOf = (x: ModelFamily) => draftStem(x.catalog[0]?.id ?? x.local[0]?.sourceRepo ?? x.name);
    // A draft points at the base models in the list it is named for; a base offers the drafts for it.
    const bases = draftFamily ? families.filter(b => b.key !== f.key && familyKind(b) !== 'draft' && [b.name, ...b.catalog.map(m => m.id), ...b.local.map(m => m.sourceRepo ?? m.name)].some(n => stemMatches(stemOf(f), n))) : [];
    const drafts = draftDownloads.get(f.key);
    const setup = installed && !draftFamily && <ModelSetup key={f.key} modelKey={waysKey} variants={f.local.filter(m => !companionKind(m)).sort((a, b) => Number(b.loaded) - Number(a.loaded) || b.sizeBytes - a.sizeBytes)} models={models} engines={engines} onChanged={onChanged} />;
    const worksWith = draftFamily && (
      <p className="text-xs text-ink-soft" data-draft-bases>
        {bases.length ? tx("Speeds up {models}. Pick it as the draft in that model's setup.").split('{models}').flatMap((part, i) => (i ? [bases.map((b, j) => <span key={b.key}>{j > 0 && ', '}<button type="button" className="text-accent hover:underline" onClick={() => selectFamily(b.key)} data-draft-base={b.key}>{b.name}</button></span>), part] : [part]))
          : <>{tx('Its base model is not in this list yet.')} <button type="button" className="text-accent hover:underline" onClick={() => { setQuery(stemOf(f)); setSelectedKey(null); }} data-draft-find-base>{tx('Search for {name}', { name: stemOf(f) })}</button></>}
      </p>
    );
    const sourceRepo = f.catalog.find(m => m.id === selectedRepo);
    const picker = repositories.length > 1 && <select id="model-source" aria-label={tx('Builds from')} className="quiet-field mt-(--q-inline) w-full text-xs" value={selectedRepo} onChange={e => setRepoId(e.target.value)}>{repositories.map(id => <option key={id} value={id}>{id}</option>)}</select>;
    const builds = selectedRepo && <ModelDetail key={selectedRepo} modelId={selectedRepo} installed={f.local.filter(m => m.sourceRepo === selectedRepo || m.id.includes(selectedRepo.replace('/', '_')))} memory={memory} onBack={() => selectFamily(null)} onQueued={onChanged} embedded runOptions={!waysKey} />;
    return (
      <section id={detailId} key={`${f.key}-open`} className="fold-panel-body min-w-0" aria-label={tx('{name} details', { name: setUpModelOf(f, picks)?.name ?? f.name })} data-model-family-open={f.key}>
        {setup}
        {worksWith}
        {waysKey && <div className={setup || worksWith ? 'mt-(--q-group)' : undefined}><RunOptionsSection modelKey={waysKey} engine={using && { id: using.id, name: using.name }} /></div>}
        {installed ? <>
          {firstVariant && <ModelGpuFacts className={waysKey ? undefined : 'mt-(--q-inline)'} key={firstVariant.id} providerId={providerId} model={firstVariant} resident={residentById.get(firstVariant.id)} others={residentNames(resident, models, firstVariant.id)} />}
          <h5 className={`${waysKey ? 'mt-(--q-group)' : 'mt-(--q-inline) [[data-model-gpu-facts]+&]:mt-(--q-group)'} quiet-group-label`}>{f.local.length === 1 ? tx('On this machine') : tx('{n} variants on this machine', { n: f.local.length })}</h5>
          <div className="mt-(--q-heading)"><ModelLibrary key={f.key} providerId={providerId} models={f.local} companionsByBase={byBase} actions={actions} resident={resident} memory={memory} airllmBackend={airllmBackend} canLoad={canLoad} onChanged={onChanged} autoloadIds={new Set(settings.autoload ?? [])} sortBy={sortBy} defaultOpen={firstVariant?.id} /></div>
          {repositories.length > 0 && (
            <FoldSub className="mt-(--q-group)" title={tx('Other sizes and builds')} meta={repositories.length === 1 ? tx('1 source on Hugging Face') : tx('{n} sources on Hugging Face', { n: repositories.length })} data-other-builds>
              {picker}
              {builds}
            </FoldSub>
          )}
        </> : <div className={waysKey ? 'mt-(--q-group)' : 'mt-(--q-inline)'} data-new-model-builds>
          {picker}
          {builds}
        </div>}
        {!installed && sourceRepo && !sourceRepo.dependent && familyKind(f) === 'chat' && (
          <SupportedEngines key={sourceRepo.id} repo={sourceRepo} modelKey={waysKey} engines={engines} onChanged={onChanged} />
        )}
        {drafts && <div className="mt-(--q-group)" data-draft-addons>
          <h5 className="quiet-group-label mb-(--q-heading)">{tx('Add-ons (speed boosters)')}</h5>
          <p className="mb-(--q-inline) text-xs text-ink-soft">{tx('These optional draft models can help this model reply faster. Try the model on its own first.')}</p>
          {drafts.map(d => <DraftDownload key={d.id} repo={d} models={models} memory={memory} onChanged={onChanged} />)}
        </div>}
      </section>
    );
  };

  const rows = (list: ModelFamily[]) => list.map(row);
  const counts = [
    tx('{n} on this machine', { n: installedRows.length }),
    !external && webQuery ? (searching ? tx('Searching Hugging Face…') : tx('{n} on Hugging Face', { n: newMain.length + extra.length })) : null,
  ].filter(Boolean).join(' · ');

  return (
    <>
    {!emptyLibrary && <RecommendedModels models={models} onQueued={onChanged} nudgesOnly />}
    <div className="min-w-0" data-models-list>
      {/* One search field, the catalog format riding at its end; then the
          kinds, with the count and the sort on the same line. */}
      <div className="models-search" data-models-search>
        <SearchIcon className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden="true" />
        <input aria-label={tx('Search models')} placeholder={tx('Search for new models or installed ones')} value={query} onChange={e => { setQuery(e.target.value); setSelectedKey(null); }} spellCheck={false} />
        {!external && formats.length > 1 && <select className="models-inline-select" aria-label={tx('Catalog format')} title={tx('Which files a search finds')} value={format} onChange={e => setFormat(e.target.value as ModelFormat | 'all')}><option value="all">{tx('All formats')}</option><option value="gguf">GGUF</option>{mlx && <option value="mlx">MLX</option>}{airllmBackend && <option value="safetensors">Safetensors (AirLLM)</option>}</select>}
      </div>
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 text-xs text-ink-soft">{tx('Source')}
          <select className="models-inline-select" aria-label={tx('Model source')} value={sourceId} onChange={e => {
            const next = MODEL_SOURCES.find(option => option.id === e.target.value);
            if (next) { setSourceId(next.id); selectFamily(null); setShowMore(false); }
          }}>
            {MODEL_SOURCES.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        {source.url && <a href={source.url} target="_blank" rel="noreferrer noopener" className="btn btn-ghost text-xs text-accent">{tx('Browse {source}', { source: source.label })}</a>}
      </div>
      <div className="mt-(--q-inline) flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-models-toolbar>
        <KindFilter kind={kind} onChange={k => { setKind(k); setSelectedKey(null); }} />
        {!showBest && <div className="ml-auto flex min-w-0 items-center gap-2 text-xs text-ink-faint">
          <span data-models-count>{counts}</span>
          {installedRows.length > 1 && <ModelSortSelect value={sortBy} onChange={setSortBy} />}
        </div>}
      </div>
      <div className="mt-(--q-inline) px-2" aria-label={tx('Models')}>
        <DownloadRows groups={downloads} onChanged={onChanged} />
        {showBest ? <div className={downloads.length ? 'mt-(--q-group)' : ''} data-best-tab>
          <RecommendedModels models={models} onQueued={onChanged} />
          {emptyLibrary && <div className="mt-(--q-group)" data-empty-library><ModelLibrary providerId={providerId} models={[]} actions={actions} canLoad={canLoad} onChanged={onChanged} /></div>}
        </div> : <>
          {note && <p role="status" className="py-(--q-tight) text-xs text-ink-soft" data-kind-note>{note}</p>}
          {rows(installedRows)}
          {external && <p className="py-(--q-tight) text-xs text-ink-soft" data-external-model-source>{tx('Search here filters models on this machine. Browse {source} to find new models.', { source: source.label })}</p>}
          {/* A sort that finds nothing keeps its heading, so it can be changed back. */}
          {(newMain.length > 0 || (!external && !!webQuery && (extra.length > 0 || webSort !== 'best'))) && <div className={`${installedRows.length || downloads.length ? 'mt-(--q-group)' : 'mt-(--q-inline)'} mb-(--q-heading) flex flex-wrap items-center justify-between gap-2`}>
            <h4 className="quiet-group-label" data-new-models>{webQuery ? tx('From Hugging Face') : tx('Set up by Nekko')}</h4>
            {webQuery && <CatalogSortSelect value={webSort} onChange={sort => { setWebSort(sort); selectFamily(null); }} />}
          </div>}
          {rows(newMain)}
          {extra.length > 0 && <button type="button" className="btn btn-ghost mt-2 text-xs" aria-expanded={showMore} data-more-models onClick={() => setShowMore(v => !v)}>{showMore ? tx('Hide {n} more from Hugging Face', { n: extra.length }) : tx('Show {n} more from Hugging Face', { n: extra.length })}</button>}
          {showMore && extra.length > 0 && <p className="py-1 text-xs text-ink-faint" data-more-note>{tx('Not set up by Nekko. These may need extra files, or not start.')}</p>}
          {showMore && rows(extra)}
          {!external && error && webQuery && <p role="status" className="py-(--q-tight) text-xs text-ink-faint">{error}</p>}
          {!external && !searching && !visible.length && !extra.length && !downloads.length && !note && <p className="py-4 text-xs text-ink-faint">{webQuery ? tx('No models match. Try a shorter search.') : tx('Nothing on this machine is this kind. Search to find one.')}</p>}
        </>}
      </div>
    </div>
    </>
  );
}

/**
 * Several formats' answers as one list, each repository once: interleaved for
 * best match, so no format buries the others, and by the figure itself for the
 * other orders.
 */
export function mergeCatalogs(lists: CatalogModel[][], sort: CatalogSort = 'best'): CatalogModel[] {
  const seen = new Set<string>();
  const out: CatalogModel[] = [];
  for (let i = 0; i < Math.max(0, ...lists.map(l => l.length)); i++) {
    for (const list of lists) {
      const m = list[i];
      if (m && !seen.has(m.id)) { seen.add(m.id); out.push(m); }
    }
  }
  if (sort === 'newest') out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  if (sort === 'downloads') out.sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0));
  return out;
}

export const CATALOG_SORT_LABELS: Record<CatalogSort, string> = {
  best: msg('Best match'),
  newest: msg('Newest'),
  downloads: msg('Most downloads'),
};

/** The order of the Hugging Face results, beside their heading. */
function CatalogSortSelect({ value, onChange }: { value: CatalogSort; onChange: (value: CatalogSort) => void }) {
  return (
    <select
      className="models-inline-select"
      aria-label={tx('Sort Hugging Face results')}
      title={tx('Sort Hugging Face results')}
      data-catalog-sort
      value={value}
      onChange={e => onChange(e.target.value as CatalogSort)}
    >
      {(Object.keys(CATALOG_SORT_LABELS) as CatalogSort[]).map(sort => <option key={sort} value={sort}>{tx(CATALOG_SORT_LABELS[sort])}</option>)}
    </select>
  );
}

/** The order of the installed models, as words with a caret beside the count. */
function ModelSortSelect({ value, onChange }: { value: ModelSort; onChange: (value: ModelSort) => void }) {
  return (
    <select
      className="models-inline-select"
      aria-label={tx('Sort installed models')}
      title={tx('Sort installed models')}
      data-model-sort
      value={value}
      onChange={e => onChange(e.target.value as ModelSort)}
    >
      {(Object.keys(MODEL_SORT_LABELS) as ModelSort[]).map(sort => <option key={sort} value={sort}>{tx(MODEL_SORT_LABELS[sort])}</option>)}
    </select>
  );
}

/** What a model makes, as quiet tabs, then the picks for this machine. */
function KindFilter({ kind, onChange }: { kind: KindTab; onChange: (k: KindTab) => void }) {
  const tabs: { id: KindTab; label: string }[] = [...KIND_FILTERS, BEST_TAB];
  return (
    <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={tx('Kind of model')}>
      {tabs.map(k => <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} data-kind-filter={k.id} className="quiet-tab" onClick={() => onChange(k.id)}>{tx(k.label)}</button>)}
    </div>
  );
}
