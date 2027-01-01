import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  NEKKO_SKILLS,
  getMarketSkill,
  marketWorkflow,
  marketToSkillDef,
  remoteToMarketSkill,
  matchRemoteSkill,
  skillSources,
  buildMarketCards,
  isNekkoCard,
  collectionFacts,
  gainedFor,
  parseSkillMarkdown,
  skillFileFacts,
  skillMarkdownFacts,
  trustLabel,
  type MarketCard,
  type RankingPeriod,
  type SkillRankingResult,
  type RemoteSkill,
  type SkillFetchResult,
  type SkillSourceListing,
  type SkillSearchResult,
  type SkillPreview,
  type MarketplaceSkill,
  type InstalledSkillRecord,
  type InstallTargetInfo,
  type InstallTarget,
  normalizeInstallTarget,
} from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { LevelWord } from '../components/PluginWords.js';
import { useStore, type SkillsTab } from '../store.js';
import { SavedPromptsTab } from '../components/SavedPromptsTab.js';
import { SendIcon } from '../icons.js';
import { InstalledSkills } from '../components/InstalledSkills.js';
import { Group, QuietTabs } from '../components/primitives/index.js';
import { MiniWorkflow, SKILL_GRID, WorkflowExplainer } from '../components/SkillWorkflow.js';
import { formatCount } from '../components/runtimes/verdict.js';
import { PageGuideButton, PageIntro, SKILLS_GUIDE, usePageIntro } from '../components/PageIntro.js';
import { SkillRankingShelf, useSkillRanking } from '../components/SkillRankingShelf.js';
import { SkillFullAccessDialog } from '../components/SkillFullAccessDialog.js';
import { tx } from '../texts.js';

/** The full rules of use and how to ask for a removal (decision 0188). */
const SKILLS_RULES_URL = 'https://github.com/nekko-labs/nekko-agent/blob/main/docs/skills-rules.md';

/** The Marketplace has one side at a time: Nekko Labs' own skills, everyone else's on GitHub, or a link. */
type SearchMode = 'nekko' | 'github' | 'link';
const SEARCH_MODES: { value: SearchMode; label: string }[] = [
  { value: 'nekko', label: 'Nekko Labs' },
  { value: 'github', label: 'GitHub' },
  { value: 'link', label: 'Link' },
];
const SEARCH_PLACEHOLDER: Record<SearchMode, string> = {
  nekko: 'Search Nekko Labs skills',
  github: 'Search GitHub for skill repositories',
  link: 'Paste a GitHub link or owner/repo',
};

const TABS: { value: SkillsTab; label: string }[] = [
  { value: 'library', label: 'Installed' },
  { value: 'market', label: 'Marketplace' },
  { value: 'prompts', label: 'Saved prompts' },
];

/** Plugins › Skills (#5461): what you have, what you can add, and the prompts you keep. The page around it scrolls. */
export function SkillsSection() {
  // The tab a jump from the Mode panel asked for; switching tabs by hand is local.
  const requested = useStore((s) => s.skillsTab);
  const [tab, setTab] = useState<SkillsTab>(requested);
  useEffect(() => setTab(requested), [requested]);
  const intro = usePageIntro('skills');
  return (
    <div className="@container min-w-0" data-skills-section>
      {intro.show && <PageIntro guide={SKILLS_GUIDE} onClose={intro.close} />}
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 flex-1 text-xl font-semibold">Skills</h2>
        <PageGuideButton name="Skills" onClick={intro.open} />
      </div>
      <QuietTabs className="mt-2" label="Skills" items={TABS} value={tab} onChange={setTab} />
      <div className="mt-5">
        {tab === 'library' ? <InstalledSkills /> : tab === 'market' ? <MarketplaceTab /> : <SavedPromptsTab />}
      </div>
    </div>
  );
}

// --- Marketplace ---

/** Stars and installs: 1,500,000 reads "1.5M", not "1500k". */
const fmtMetric = formatCount;

/** One period for the Marketplace: the stars gained on the cards, and what is trending. */
const GRID_PERIODS: { value: RankingPeriod; label: string }[] = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
];
const GRID_PERIOD_LABEL: Record<RankingPeriod, string> = { week: 'This week', month: 'This month', year: 'This year' };

/** Where the Marketplace is: the card grid, one skill's page, or one collection's page. */
type MarketView = { kind: 'grid' } | { kind: 'skill'; id: string; from?: string } | { kind: 'collection'; key: string } | { kind: 'repo' };

/** Everything a card or a page needs from the Marketplace tab. */
interface MarketCtx {
  targets: InstallTargetInfo[];
  busy: boolean;
  installedBySkill: Map<string, InstalledSkillRecord[]>;
  ranking: SkillRankingResult | null;
  period: RankingPeriod;
  resolve: (id: string) => MarketplaceSkill | undefined;
  install: (skill: MarketplaceSkill, target: InstallTarget) => Promise<void>;
  installMany: (skills: MarketplaceSkill[], target: InstallTarget) => Promise<void>;
  uninstall: (skill: MarketplaceSkill, target: InstallTarget) => Promise<void>;
  useInChat: (skill: MarketplaceSkill) => void;
  open: (view: MarketView) => void;
}

/** `from` of a skill opened from a repository that is not a shelf: Back returns to that page. */
const FROM_REPO = 'repo';

/** The shelf key a collection card and its page share. */
const shelfKey = (repo: string) => `shelf:${repo.toLowerCase()}`;

/** A GitHub skill's verbatim SKILL.md, read from its repository (the one network read a skill makes on demand). */
function fetchRemoteFor(skill: MarketplaceSkill): Promise<SkillFetchResult> {
  const remote = skill.remote;
  if (!remote) return Promise.resolve({ ok: false, message: 'Unknown GitHub location.' });
  return window.nekko.fetchRemoteSkill({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    sourceUrl: skill.url ?? '',
    license: skill.license,
    extraFiles: skill.extraFiles,
    stars: skill.stars,
    ...remote,
  });
}

/** A shelf's state as one line on its card or page, or nothing when it is current. */
function shelfNote(l: SkillSourceListing): string | undefined {
  if (l.state === 'none') return 'Not loaded yet. Load reads this repository from GitHub.';
  if (l.state === 'index') return l.stale ? 'Showing the saved copy. The newest skills index could not be read.' : undefined;
  if (l.state === 'error') return l.skills.length === 0 && l.error ? l.error : 'Could not refresh from GitHub. Showing the saved copy.';
  if (l.state === 'cached' && l.fetchedAt) return `Saved copy from ${new Date(l.fetchedAt).toLocaleDateString()}.`;
  return undefined;
}

/** Browse + install skills: the card grid, one skill's page, or one collection's page. */
function MarketplaceTab() {
  const { attachSkillToChat, installedSkills, refreshSkills, pushToast, settings } = useStore(
    useShallow((s) => ({
      attachSkillToChat: s.attachSkillToChat,
      installedSkills: s.installedSkills,
      refreshSkills: s.refreshSkills,
      pushToast: s.pushToast,
      settings: s.settings,
    })),
  );
  const [query, setQuery] = useState('');
  const [view, setView] = useState<MarketView>({ kind: 'grid' });
  const [period, setPeriod] = useState<RankingPeriod>('week');
  const [targets, setTargets] = useState<InstallTargetInfo[]>([]);
  const [busy, setBusy] = useState(false);
  // GitHub shelves: the default shelves come from the daily skills index (one
  // download, no Load). A shelf the user added is shown from its cache and read
  // from GitHub only on Load / Refresh. The network is also used for Add from
  // GitHub, Search GitHub, and Install.
  const [listings, setListings] = useState<SkillSourceListing[]>([]);
  const [loadingRepo, setLoadingRepo] = useState<string | null>(null);
  // Skills seen in a URL preview or search, kept so they can be selected.
  const [extra, setExtra] = useState<MarketplaceSkill[]>([]);
  const [searchMode, setSearchMode] = useState<SearchMode>('nekko');
  const [linkResult, setLinkResult] = useState<SkillPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // The repository opened from a search result ("List skills"), read once; it is not a shelf until kept.
  const [repoPreview, setRepoPreview] = useState<SkillPreview | null>(null);
  // The trending repository being read, and the newest request: an answer that comes after another click is dropped.
  const [opening, setOpening] = useState<string | null>(null);
  const openTurn = useRef(0);
  const [search, setSearch] = useState<SkillSearchResult | null>(null);
  const [searching, setSearching] = useState(false);

  const rankingOn = settings?.skillRanking !== false;
  // One ranking copy for the grid and the Trending shelf; nothing is fetched while it is off.
  const ranking = useSkillRanking(rankingOn);

  const sourcesKey = JSON.stringify(skillSources(settings));
  useEffect(() => {
    window.nekko.listSkillSources?.().then(setListings).catch(() => {});
  }, [sourcesKey]);

  useEffect(() => {
    window.nekko.skillTargets().then(setTargets).catch(() => setTargets([]));
    refreshSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadSource = async (repo: string) => {
    setLoadingRepo(repo);
    try {
      const next = await window.nekko.listSkillSources(repo);
      setListings(next);
      const hit = next.find((l) => l.source.repo === repo);
      if (hit?.state === 'error') pushToast('error', hit.error ?? `Could not load ${repo}.`);
    } catch (e) {
      pushToast('error', `Could not load ${repo}: ${(e as Error).message}`);
    } finally {
      setLoadingRepo(null);
    }
  };

  const configured = skillSources(settings);
  const setSources = async (next: typeof configured) => {
    try {
      const saved = await window.nekko.updateSettings({ skillSources: next });
      useStore.setState({ settings: saved, settingsError: null });
    } catch (e) {
      pushToast('error', `Could not save shelves: ${(e as Error).message}`);
    }
  };
  const addShelf = async (repo: string) => {
    if (configured.some((c) => c.repo.toLowerCase() === repo.toLowerCase())) return pushToast('info', `${repo} is already a shelf.`);
    await setSources([...configured, { repo }]);
    pushToast('success', `Added ${repo} as a shelf.`);
  };
  const setRanking = async (on: boolean) => {
    try {
      const saved = await window.nekko.updateSettings({ skillRanking: on });
      useStore.setState({ settings: saved, settingsError: null });
    } catch (e) {
      pushToast('error', `Could not save the ranking setting: ${(e as Error).message}`);
    }
  };
  const removeShelf = async (repo: string) => {
    await setSources(configured.filter((c) => c.repo !== repo));
    pushToast('info', `Removed the ${repo} shelf. Installed skills stay installed.`);
    setView({ kind: 'grid' });
  };

  const remember = (skills: RemoteSkill[]) => {
    const add = skills.map((r) => remoteToMarketSkill(r));
    setExtra((prev) => [...add, ...prev.filter((p) => !add.some((a) => a.id === p.id))]);
    return add;
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q || searching) return;
    stopOpening();
    setSearching(true);
    try {
      const res = await window.nekko.searchSkills(q);
      remember(res.skills);
      setSearch(res);
    } catch (e) {
      pushToast('error', `GitHub search failed: ${(e as Error).message}`);
    } finally {
      setSearching(false);
    }
  };

  const previewLink = async () => {
    const url = query.trim();
    if (!url || previewing) return;
    setPreviewing(true);
    try {
      const res = await window.nekko.previewSkillUrl(url);
      setLinkResult(res);
      // One skill opens its page; several stay as a list to pick from.
      if (!res.ok) return;
      if (res.skills.length === 1) pickSkills(res.skills);
      else {
        remember(res.skills);
        setView({ kind: 'grid' });
      }
    } catch (e) {
      setLinkResult({ ok: false, message: (e as Error).message, skills: [] });
    } finally {
      setPreviewing(false);
    }
  };
  const pickSkills = (skills: RemoteSkill[]) => {
    const added = remember(skills);
    if (added[0]) setView({ kind: 'skill', id: added[0].id });
  };

  /** A GitHub repository's page: its shelf when it is one, or its skills read now. */
  const openRepo = async (repo: string) => {
    const turn = ++openTurn.current;
    const shelf = listings.find((l) => l.source.repo.toLowerCase() === repo.toLowerCase());
    if (shelf) {
      setOpening(null);
      setView({ kind: 'collection', key: shelfKey(shelf.source.repo) });
      if (shelf.state === 'none') void loadSource(shelf.source.repo);
      return;
    }
    setOpening(repo);
    try {
      const res = await window.nekko.previewSkillUrl(repo);
      if (turn !== openTurn.current) return;
      if (!res.ok) {
        pushToast('error', res.message ?? `No skills found in ${repo}.`);
        return;
      }
      remember(res.skills);
      setRepoPreview(res);
      setView({ kind: 'repo' });
    } catch (e) {
      if (turn === openTurn.current) pushToast('error', `Could not read ${repo}: ${(e as Error).message}`);
    } finally {
      if (turn === openTurn.current) setOpening(null);
    }
  };
  /** Leaving for another page or side drops a repository still being read. */
  const stopOpening = () => {
    openTurn.current++;
    setOpening(null);
  };

  const installedBySkill = useMemo(() => {
    const m = new Map<string, InstalledSkillRecord[]>();
    for (const r of installedSkills) m.set(r.skillId, [...(m.get(r.skillId) ?? []), r]);
    return m;
  }, [installedSkills]);

  // Every skill we can show, keyed by id: built-in catalog + GitHub shelves +
  // snapshots carried on installed records (installs survive offline).
  const byId = useMemo(() => {
    const m = new Map<string, MarketplaceSkill>();
    for (const r of installedSkills) if (r.skill) m.set(r.skillId, r.skill);
    for (const l of listings) for (const r of l.skills) if (!m.has(r.id)) m.set(r.id, remoteToMarketSkill(r));
    for (const s of extra) if (!m.has(s.id)) m.set(s.id, s);
    return m;
  }, [installedSkills, listings, extra]);
  const resolve = (id: string): MarketplaceSkill | undefined => getMarketSkill(id) ?? byId.get(id);

  const installedList = [...installedBySkill.keys()].map(resolve).filter((s): s is MarketplaceSkill => !!s);
  const cards = buildMarketCards({ catalog: NEKKO_SKILLS, listings, resolve, extra: [...installedList, ...extra], query: searchMode === 'link' ? '' : query })
    .filter((card) => isNekkoCard(card) === (searchMode === 'nekko'));

  const targetLabel = (t: InstallTarget) => targets.find((x) => x.id === t)?.label ?? t;

  /** A skill held for the person's approval: it runs code, so it installs after they say yes. */
  type Consent = { skill: MarketplaceSkill; target: InstallTarget; payload: MarketplaceSkill };
  const [consent, setConsent] = useState<Consent | null>(null);

  /** What to install: a GitHub skill's SKILL.md and files, read now from its repository. */
  const resolveInstall = async (skill: MarketplaceSkill): Promise<{ ok: true; payload?: MarketplaceSkill } | { ok: false; message: string }> => {
    if (skill.source !== 'github') return { ok: true };
    // Always the verbatim, current SKILL.md from its own repository.
    if (skill.blocked) return { ok: false, message: skill.blocked };
    if (skill.markdown) return { ok: true, payload: skill };
    const res = await fetchRemoteFor(skill);
    if (!res.ok) return { ok: false, message: res.message };
    // The folder listing is not in the SKILL.md, so keep the one we already show.
    return { ok: true, payload: { ...res.skill, files: skill.files } };
  };

  /** Send the install. A Full skill goes only with the person's approval, sent in the request. */
  const sendInstall = async (skill: MarketplaceSkill, target: InstallTarget, payload: MarketplaceSkill | undefined, approved: boolean) => {
    const body = payload && approved ? { ...payload, acceptFullAccess: true } : payload;
    const res = await window.nekko.installSkill(skill.id, target, body);
    return res.ok ? { ok: true as const } : { ok: false as const, message: res.message ?? 'Install failed.' };
  };

  const install = async (skill: MarketplaceSkill, target: InstallTarget) => {
    if (busy) return;
    setBusy(true);
    try {
      const resolved = await resolveInstall(skill);
      if (!resolved.ok) {
        pushToast('error', resolved.message);
        return;
      }
      if (resolved.payload?.level === 'full') {
        // Asks first: the person sees the files, then approves or cancels.
        setConsent({ skill, target, payload: resolved.payload });
        return;
      }
      const res = await sendInstall(skill, target, resolved.payload, false);
      if (res.ok) pushToast('success', `Installed /${skill.name} to ${targetLabel(target)}.`);
      else pushToast('error', res.message);
      await refreshSkills();
    } catch (e) {
      pushToast('error', `Install failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const approveConsent = async () => {
    const pending = consent;
    if (!pending || busy) return;
    setConsent(null);
    setBusy(true);
    try {
      const res = await sendInstall(pending.skill, pending.target, pending.payload, true);
      if (res.ok) pushToast('success', `Installed /${pending.skill.name} to ${targetLabel(pending.target)}.`);
      else pushToast('error', res.message);
      await refreshSkills();
    } catch (e) {
      pushToast('error', `Install failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const installMany = async (skills: MarketplaceSkill[], target: InstallTarget) => {
    // Skills already in this target are left as they are (nothing is overwritten).
    const todo = skills.filter((s) => !(installedBySkill.get(s.id) ?? []).some((r) => r.target === target));
    if (busy || todo.length === 0) return;
    setBusy(true);
    let done = 0;
    const failed: string[] = [];
    try {
      for (const s of todo) {
        try {
          // A skill that runs code needs its own approval, so a batch leaves it out.
          if (s.level === 'full') {
            failed.push(`${s.name}: runs code, so install it on its own`);
            continue;
          }
          const resolved = await resolveInstall(s);
          if (!resolved.ok) {
            failed.push(`${s.name}: ${resolved.message}`);
            continue;
          }
          if (resolved.payload?.level === 'full') {
            failed.push(`${s.name}: runs code, so install it on its own`);
            continue;
          }
          const res = await sendInstall(s, target, resolved.payload, false);
          if (res.ok) done++;
          else failed.push(`${s.name}: ${res.message}`);
        } catch (e) {
          failed.push(`${s.name}: ${(e as Error).message}`);
        }
      }
      if (done) pushToast('success', `Installed ${done} skill${done === 1 ? '' : 's'} to ${targetLabel(target)}.`);
      if (failed.length) pushToast('error', `${failed.length} could not be installed. ${failed[0]}`);
    } finally {
      await refreshSkills();
      setBusy(false);
    }
  };

  const uninstall = async (skill: MarketplaceSkill, target: InstallTarget) => {
    if (busy) return;
    setBusy(true);
    try {
      await window.nekko.uninstallSkill(skill.id, target);
      pushToast('info', `Removed /${skill.name} from ${targetLabel(target)}.`);
      await refreshSkills();
    } finally {
      setBusy(false);
    }
  };

  const ctx: MarketCtx = {
    targets,
    busy,
    installedBySkill,
    ranking,
    period,
    resolve,
    install,
    installMany,
    uninstall,
    useInChat: (skill) => {
      // Prefer the installed snapshot: an install from outside the catalog carries the SKILL.md it was installed with.
      const rec = (installedBySkill.get(skill.id) ?? []).find((r) => normalizeInstallTarget(r.target) === 'nekko-agent');
      // Installed as a plugin (#5462), its own files run, and only while it is on.
      const plugin = rec?.plugin ? useStore.getState().installedSkillDefs.find((d) => d.origin?.plugin === rec.plugin) : undefined;
      if (rec?.plugin && !plugin) {
        pushToast('info', `/${skill.name} is off. Turn it on in Installed to use it.`);
        return;
      }
      attachSkillToChat(plugin ?? marketToSkillDef(rec?.skill ?? skill));
    },
    open: (next) => { stopOpening(); setView(next); },
  };

  // The page being shown, or the grid when a skill or shelf is no longer known.
  const skillPage = view.kind === 'skill' ? resolve(view.id) : undefined;
  const collectionPage = view.kind === 'collection' ? listings.find((l) => shelfKey(l.source.repo) === view.key) : undefined;
  const fromRepo = view.kind === 'skill' && view.from === FROM_REPO && repoPreview?.repo ? repoPreview.repo : undefined;
  const fromTitle = view.kind === 'skill' && view.from ? listings.find((l) => shelfKey(l.source.repo) === view.from) : undefined;

  const grid = (
    <div className="grid gap-3" style={{ gridTemplateColumns: SKILL_GRID }}>
      {cards.map((card) => (
        <MarketCardView key={card.key} card={card} ctx={ctx} loadingRepo={loadingRepo} onLoad={(repo) => void loadSource(repo)} />
      ))}
    </div>
  );
  const onGrid = view.kind === 'grid' || (view.kind === 'skill' && !skillPage) || (view.kind === 'collection' && !collectionPage);
  // The page around this scrolls: a skill or collection starts at its top.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!onGrid) top.current?.scrollIntoView?.({ block: 'nearest' }); }, [onGrid, view]);

  return (
    <div ref={top} className="min-w-0" data-skills-market={view.kind}>
      {consent && (
        <SkillFullAccessDialog
          skill={consent.payload}
          targetLabel={targetLabel(consent.target)}
          busy={busy}
          onApprove={() => void approveConsent()}
          onCancel={() => setConsent(null)}
        />
      )}
      {onGrid && (
        <div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <QuietTabs label="Search in" role="radiogroup" items={SEARCH_MODES} value={searchMode} onChange={(m) => { stopOpening(); setSearchMode(m); setLinkResult(null); }} />
            <input
              className="quiet-field min-w-[200px] flex-1 py-1.5 text-sm"
              placeholder={SEARCH_PLACEHOLDER[searchMode]}
              aria-label={SEARCH_PLACEHOLDER[searchMode]}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) {
                  setSearch(null);
                  setLinkResult(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                if (searchMode === 'github') void runSearch();
                if (searchMode === 'link') void previewLink();
              }}
            />
            {searchMode === 'github' && (
              <button className="btn" disabled={!query.trim() || searching} onClick={() => void runSearch()}>
                {searching ? 'Searching…' : 'Search'}
              </button>
            )}
            {searchMode === 'link' && (
              <button className="btn" disabled={!query.trim() || previewing} onClick={() => void previewLink()}>
                {previewing ? 'Previewing…' : 'Preview'}
              </button>
            )}
          </div>
          <p className="mt-(--q-inline) text-2xs text-ink-faint">
            Skills are written by their authors. Nekko does not review them beyond the trust tier. A skill can run commands and read files with your permissions: read it before you install it.{' '}
            <button className="text-accent hover:underline" onClick={() => window.nekko.openPath(SKILLS_RULES_URL)}>
              Rules and removals
            </button>
          </p>
          {searchMode === 'link' && linkResult && (
            <LinkResult
              result={linkResult}
              shelves={configured.map((c) => c.repo.toLowerCase())}
              onAddShelf={(repo) => void addShelf(repo)}
              onPick={pickSkills}
            />
          )}
        </div>
      )}

          {view.kind === 'skill' && skillPage && (
            <SkillPage
              skill={skillPage}
              backLabel={fromRepo ?? (fromTitle ? (fromTitle.source.label ?? fromTitle.source.repo) : 'Marketplace')}
              onBack={() => setView(fromRepo ? { kind: 'repo' } : fromTitle ? { kind: 'collection', key: shelfKey(fromTitle.source.repo) } : { kind: 'grid' })}
              ctx={ctx}
            />
          )}
          {view.kind === 'collection' && collectionPage && (
            <CollectionPage
              listing={collectionPage}
              ctx={ctx}
              loadingRepo={loadingRepo}
              onLoad={(repo) => void loadSource(repo)}
              onRemove={(repo) => void removeShelf(repo)}
            />
          )}
          {view.kind === 'repo' && repoPreview?.ok && repoPreview.repo && (
            <CollectionPage
              listing={{ source: { repo: repoPreview.repo }, skills: repoPreview.skills, stars: repoPreview.stars, license: repoPreview.license, state: 'live' }}
              more={repoPreview.more}
              ctx={ctx}
              loadingRepo={loadingRepo}
              onLoad={() => {}}
              onRemove={() => {}}
              onKeep={(repo) => void addShelf(repo)}
              backLabel={search ? 'Search results' : 'GitHub'}
            />
          )}
          {onGrid && (
            <div className="mt-5">
              {search && searchMode === 'github' && (
                <SearchResults
                  result={search}
                  resolve={resolve}
                  onSelect={(id) => setView({ kind: 'skill', id })}
                  onOpenRepo={openRepo}
                  onClose={() => setSearch(null)}
                />
              )}
              {searchMode === 'nekko' && (cards.length > 0 ? grid : (
                <p className="py-8 text-center text-xs text-ink-faint">
                  {query.trim() ? 'No Nekko Labs skill matches. Try GitHub, or install from a link.' : 'Nothing to show yet. Open the Marketplace again when you are online.'}
                </p>
              ))}
              {/* GitHub opens on something to try: what is trending, then the repositories the person keeps. */}
              {searchMode === 'github' && !search && (
                <>
                  {!query.trim() && (
                    <Group
                      title="Trending on GitHub"
                      actions={(
                        <>
                          {rankingOn && <QuietTabs label="Trending period" items={GRID_PERIODS} value={period} onChange={setPeriod} />}
                          <button type="button" className="btn btn-ghost text-xs" onClick={() => void setRanking(!rankingOn)}>{rankingOn ? 'Hide' : 'Show'}</button>
                        </>
                      )}
                    >
                      <SkillRankingShelf enabled={rankingOn} shared={ranking} period={period} opening={opening} onOpen={(repo) => void openRepo(repo)} />
                    </Group>
                  )}
                  {cards.length > 0 && <Group className={query.trim() ? '' : 'mt-(--q-section)'} title="Yours from GitHub" meta="Repositories you added, and skills you installed from GitHub.">{grid}</Group>}
                </>
              )}
            </div>
          )}
    </div>
  );
}

/** The level of the installed copies: Full access if any copy runs code. Records from before levels give none. */
function installedLevel(records: InstalledSkillRecord[]): 'mod' | 'full' | undefined {
  if (records.some((r) => r.level === 'full')) return 'full';
  return records.some((r) => r.level === 'mod') ? 'mod' : undefined;
}

/** One card in the grid: a skill (with its small workflow and its install buttons) or a collection (its first skill names). */
function MarketCardView({
  card,
  ctx,
  loadingRepo,
  onLoad,
}: {
  card: MarketCard;
  ctx: MarketCtx;
  loadingRepo: string | null;
  onLoad: (repo: string) => void;
}) {
  const skill = card.skill;
  const listing = card.listing;
  const gained = gainedFor(ctx.ranking?.ranking, ctx.period, card.repo);
  const installs = skill ? ctx.installedBySkill.get(skill.id) ?? [] : [];
  const level = installedLevel(installs);
  const open = () => ctx.open(skill ? { kind: 'skill', id: skill.id } : { kind: 'collection', key: card.key });
  const official = card.label === 'Nekko Labs';

  return (
    // The whole card opens the skill or collection page. The title button has no handler of its own:
    // its click (or Enter on it) bubbles up here. The footer stops propagation so its buttons don't navigate.
    <article className="card flex h-80 min-w-0 cursor-pointer flex-col gap-2 overflow-hidden p-4" aria-label={card.title} onClick={open}>
      <div className="flex shrink-0 items-start justify-between gap-2">
        <button className="min-w-0 text-left">
          <span className="block truncate font-mono text-sm font-semibold hover:underline">
            {skill ? `/${card.title}` : card.title}
          </span>
        </button>
        <span className="shrink-0 rounded-full px-2 py-0 text-2xs" style={{ background: 'var(--surface-2)', color: official ? 'var(--accent)' : 'var(--ink-soft)' }}>
          {card.label}
        </span>
      </div>
      <p className="line-clamp-2 shrink-0 text-xs text-ink-soft">{card.description}</p>
      <p className="shrink-0 truncate text-2xs text-ink-faint">
        {card.author}
        {card.repo ? ` · github.com/${card.repo}` : ''}
      </p>
      <div className="flex shrink-0 flex-wrap items-center gap-2 text-2xs text-ink-faint">
        {card.stars != null && <span>★ {fmtMetric(card.stars)}</span>}
        {gained && <span style={{ color: 'var(--success-text)' }}>+{fmtMetric(gained.gained)} {GRID_PERIOD_LABEL[ctx.period].toLowerCase()}</span>}
        {card.license && <span>{card.license}</span>}
        {skill?.installs != null && <span>⤓ {fmtMetric(skill.installs)}</span>}
        {installs.length > 0 && <span className="chip px-2! py-0! text-2xs">✓ installed</span>}
        {level && <LevelWord level={level} />}
      </div>

      {skill && (
        <div className="flex min-h-0 flex-1 items-center">
          <MiniWorkflow workflow={marketWorkflow(skill)} />
        </div>
      )}

      {listing && (
        <div className="flex max-h-12 flex-wrap gap-1 overflow-hidden">
          {listing.skills.slice(0, 6).map((r) => (
            <span key={r.id} className="rounded-sm px-2 py-0.5 font-mono text-2xs" style={{ background: 'var(--surface-2)', color: 'var(--ink-soft)' }}>
              {r.name}
            </span>
          ))}
          {listing.skills.length > 6 && <span className="px-1 text-2xs text-ink-faint">+{listing.skills.length - 6} more</span>}
        </div>
      )}
      {listing && shelfNote(listing) && <p className="shrink-0 truncate text-2xs text-ink-faint">{shelfNote(listing)}</p>}

      <div className="mt-auto flex shrink-0 flex-wrap items-center gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
        {skill && (
          <>
            {ctx.targets.map((t) => {
              const installed = installs.some((r) => r.target === t.id);
              if (installed) {
                return (
                  <span key={t.id} className="flex items-center gap-1 text-2xs text-ink-soft">
                    ✓ {t.label}
                    <button className="text-danger-text hover:underline disabled:opacity-50" disabled={ctx.busy} onClick={() => void ctx.uninstall(skill, t.id)}>
                      Remove
                    </button>
                  </span>
                );
              }
              if (skill.blocked || !t.available) return null;
              return (
                <button key={t.id} className="btn btn-outline px-2! py-0.5! text-2xs" disabled={ctx.busy} onClick={() => void ctx.install(skill, t.id)}>
                  Install to {t.label}
                </button>
              );
            })}
          </>
        )}
        {listing && (
          <>
            <button className="btn btn-outline px-2! py-0.5! text-2xs" onClick={open}>
              Choose skills
            </button>
            {listing.state === 'none' && (
              <button className="text-2xs text-accent hover:underline disabled:opacity-50" disabled={loadingRepo !== null} onClick={() => onLoad(listing.source.repo)}>
                {loadingRepo === listing.source.repo ? 'Loading…' : '⤓ Load'}
              </button>
            )}
          </>
        )}
      </div>
    </article>
  );
}

/** The files a skill's folder ships, with the scripts marked. Only SKILL.md is installed. */
function FileList({ files, source }: { files?: string[]; source: MarketplaceSkill['source'] }) {
  if (files === undefined) {
    return <p className="text-2xs text-ink-faint">{source === 'github' ? 'Refresh the shelf to list the files in this folder.' : 'SKILL.md, generated from the catalog.'}</p>;
  }
  const scripts = skillFileFacts(files).scripts;
  return (
    <div>
      <p className="text-2xs text-ink-faint">
        {files.length} {files.length === 1 ? 'file' : 'files'}
        {scripts.length > 0 ? ` · ${scripts.length} ${scripts.length === 1 ? 'script' : 'scripts'}` : ' · no scripts'}
      </p>
      <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto font-mono text-2xs">
        {files.map((f) => (
          <li key={f} className="flex items-center gap-2">
            <span className="min-w-0 truncate">{f}</span>
            {scripts.includes(f) && (
              <span className="shrink-0 rounded-sm px-1 text-2xs" style={{ color: 'var(--warning)', background: 'var(--surface-2)' }}>
                script
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One skill's page: what it does, its tools, its workflow, its files, where it installs, and its instructions. */
function SkillPage({
  skill,
  backLabel,
  onBack,
  ctx,
}: {
  skill: MarketplaceSkill;
  backLabel: string;
  onBack: () => void;
  ctx: MarketCtx;
}) {
  // The SKILL.md read from GitHub on request, kept for this page (installs carry it too).
  const [read, setRead] = useState<MarketplaceSkill | null>(null);
  useEffect(() => setRead(null), [skill.id]);
  const s = read && read.id === skill.id ? read : skill;
  const installs = ctx.installedBySkill.get(s.id) ?? [];
  const known = s.source !== 'github' || s.markdown != null || s.blocked != null;
  const facts = skillMarkdownFacts(s.markdown ?? s.instructions);
  const tools = s.tools?.length ? s.tools : known ? facts.tools : [];
  const scripts = s.files ? skillFileFacts(s.files).scripts : [];
  const label = trustLabel(s);
  const gains = (['week', 'month', 'year'] as RankingPeriod[]).map((p) => ({ p, row: gainedFor(ctx.ranking?.ranking, p, s.remote?.repo) }));
  const ranked = gains.find((g) => g.row)?.row;

  return (
    <div className="min-w-0">
      <button className="text-2xs text-accent hover:underline" onClick={onBack}>
        ‹ {backLabel}
      </button>

      <header className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-mono text-lg font-semibold">/{s.name}</h2>
          <p className="mt-1 text-sm text-ink-soft">{s.description}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-2xs text-ink-faint">
            <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--surface-2)', color: label === 'Nekko Labs' ? 'var(--accent)' : 'var(--ink-soft)' }}>
              {label}
            </span>
            <span>{s.category}</span>
            <span>by {s.author}</span>
            {s.license && <span>license: {s.license}</span>}
            {s.url && (
              <button className="text-accent hover:underline" onClick={() => window.nekko.openPath(s.url!)}>
                {s.url.replace(/^https?:\/\//, '')} ↗
              </button>
            )}
            {s.basedOn && (
              <span>
                based on{' '}
                <button className="text-accent hover:underline" onClick={() => window.nekko.openPath(s.basedOn!)}>
                  {s.basedOn.replace(/^https?:\/\//, '')} ↗
                </button>
              </span>
            )}
          </div>
          {ranked && (
            <div className="mt-1 flex flex-wrap gap-3 text-2xs text-ink-faint">
              <span>★ {fmtMetric(ranked.stars)} stars</span>
              {gains.map(({ p, row }) => (
                <span key={p}>
                  +{fmtMetric(row?.gained ?? 0)} {GRID_PERIOD_LABEL[p].toLowerCase()}
                </span>
              ))}
            </div>
          )}
        </div>
        {installs.some((r) => normalizeInstallTarget(r.target) === 'nekko-agent') && (
          <button className="btn btn-primary shrink-0 gap-2" onClick={() => ctx.useInChat(s)} title="Attach this skill to the chat composer">
            <SendIcon className="h-4 w-4" /> {tx('Use in chat')}
          </button>
        )}
      </header>

      {s.tier === 'community' && !s.blocked && (
        <p className="mt-3 rounded-lg px-3 py-1 text-xs" style={{ background: 'color-mix(in srgb, var(--warning) 12%, transparent)', color: 'var(--warning)' }}>
          {s.source === 'github'
            ? "From GitHub, not reviewed by Nekko Labs: it runs with your machine's permissions. Read its instructions before installing."
            : "Community skill: it runs with your machine's permissions. Read its instructions before installing."}
        </p>
      )}
      {s.blocked && (
        <p className="mt-3 rounded-lg px-3 py-1 text-xs" style={{ background: 'var(--surface-2)', color: 'var(--ink-soft)' }}>
          {s.blocked} Open it on GitHub to use it from its source.
        </p>
      )}
      {s.level === 'full' && !s.blocked && (
        <p className="mt-2 text-2xs text-ink-faint">This skill includes scripts or other programs. Installing it asks you to approve that first.</p>
      )}
      {s.extraFiles && s.level !== 'full' && !s.blocked && (
        <p className="mt-2 text-2xs text-ink-faint">Its reference files are installed with it.</p>
      )}

      <PageBlock title="Install">
        <div className="flex flex-wrap gap-2">
          {ctx.targets.map((t) => {
            const record = installs.find((r) => r.target === t.id);
            const installed = !!record;
            return (
              <div key={t.id} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1">
                <span className="text-xs font-medium">{t.label}</span>
                <span className="text-2xs text-ink-faint" title={t.dir ?? ''}>{t.hint}</span>
                {record?.level && <LevelWord level={record.level} />}
                {installed ? (
                  <button className="btn btn-ghost px-2! py-0.5! text-2xs text-danger-text" disabled={ctx.busy} onClick={() => void ctx.uninstall(s, t.id)}>
                    Remove
                  </button>
                ) : s.blocked ? (
                  <span className="text-2xs text-ink-faint" title={s.blocked}>link only</span>
                ) : t.available ? (
                  <button className="btn btn-outline px-2! py-0.5! text-2xs" disabled={ctx.busy} onClick={() => void ctx.install(s, t.id)}>
                    Install
                  </button>
                ) : (
                  <span className="text-2xs text-ink-faint" title="App folder not found on this machine">not detected</span>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-2xs text-ink-faint">Copies the author's files unchanged. The copy stays on this computer.</p>
      </PageBlock>

      <PageBlock title="Workflow">
        <WorkflowExplainer workflow={marketWorkflow(s)} />
      </PageBlock>

      <PageBlock title="Tools">
        {tools.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {tools.map((t) => (
              <span key={t} className="rounded-sm px-2 py-0.5 font-mono text-2xs" style={{ background: 'var(--surface-2)', color: 'var(--ink-soft)' }}>
                {t}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-ink-faint">{known ? 'Names no tools.' : 'Read SKILL.md below to see the tools it names.'}</p>
        )}
      </PageBlock>

      <PageBlock title="Files">
        <FileList files={s.files ?? (s.source === 'github' ? undefined : ['SKILL.md'])} source={s.source} />
        <p className="mt-2 text-2xs text-ink-faint">Its text files and scripts are installed with SKILL.md.</p>
      </PageBlock>

      <PageBlock title="What it runs and reaches">
        <ul className="space-y-1 text-xs text-ink-soft">
          <li>{scripts.length > 0 ? `Scripts in the folder: ${scripts.join(', ')}.` : 'No scripts in the folder.'}</li>
          <li>
            {known
              ? facts.network
                ? 'Network: the instructions mention a URL or a download command.'
                : 'Network: the instructions do not mention one.'
              : 'Network: read SKILL.md below to see.'}
          </li>
          <li>License: {s.license ?? 'not stated'}.</li>
        </ul>
      </PageBlock>

      <PageBlock title="What it tells the agent">
        <SkillInstructions skill={s} onRead={(full) => setRead({ ...full, files: skill.files })} />
      </PageBlock>
    </div>
  );
}

function PageBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 max-w-2xl">
      <h3 className="text-xs font-medium">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/** A skill's instructions: the SKILL.md text, cut to a few lines with "Show all". GitHub skills read it only on request. */
function SkillInstructions({ skill, onRead }: { skill: MarketplaceSkill; onRead: (full: MarketplaceSkill) => void }) {
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (skill.blocked) return <p className="text-xs text-ink-faint">Not shown: {skill.blocked}</p>;
  if (skill.source === 'github' && skill.markdown == null) {
    return (
      <div>
        <p className="text-xs text-ink-faint">Shown from the author's SKILL.md on GitHub. Nothing is read until you ask.</p>
        <button
          className="btn btn-outline mt-2 px-2! py-0.5! text-2xs"
          disabled={reading}
          onClick={async () => {
            setReading(true);
            setError(null);
            try {
              const res = await fetchRemoteFor(skill);
              if (res.ok) onRead(res.skill);
              else setError(res.message);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setReading(false);
            }
          }}
        >
          {reading ? 'Reading SKILL.md from GitHub…' : 'Read SKILL.md from GitHub'}
        </button>
        {error && <p className="mt-1 text-2xs" style={{ color: 'var(--danger)' }} role="status">{error}</p>}
      </div>
    );
  }
  const text = (skill.markdown ? parseSkillMarkdown(skill.markdown).body : skill.instructions).trim();
  const lines = text.split('\n');
  const long = lines.length > 6 || text.length > 600;
  const shown = long && !all ? `${lines.slice(0, 6).join('\n')}…` : text;
  return (
    <div>
      <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink-soft">{shown}</p>
      {long && (
        <button className="mt-1 text-2xs text-accent hover:underline" onClick={() => setAll((v) => !v)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

/** A collection's page: its skills with a filter and checkboxes, and the install panel for the picked ones. */
function CollectionPage({
  listing,
  ctx,
  loadingRepo,
  onLoad,
  onRemove,
  onKeep,
  more,
  backLabel = 'Marketplace',
}: {
  listing: SkillSourceListing;
  ctx: MarketCtx;
  loadingRepo: string | null;
  onLoad: (repo: string) => void;
  onRemove: (repo: string) => void;
  /** A repository read from a search, not yet a shelf: offers to keep it instead of Load / Remove. */
  onKeep?: (repo: string) => void;
  /** The repository holds skills beyond the ones listed. */
  more?: boolean;
  backLabel?: string;
}) {
  const repo = listing.source.repo;
  const title = listing.source.label ?? repo;
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const skills = listing.skills.map((r) => ctx.resolve(r.id) ?? remoteToMarketSkill(r));
  const shown = skills.filter((s) => matchRemoteSkill({ name: s.name, description: s.description, repo }, filter));
  const chosen = skills.filter((s) => picked.has(s.id));
  const facts = collectionFacts(listing);
  const note = shelfNote(listing);
  const owner = repo.split('/')[0] ?? repo;

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="min-w-0">
      <button className="text-2xs text-accent hover:underline" onClick={() => ctx.open({ kind: 'grid' })}>
        ‹ {backLabel}
      </button>
      <header className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-1 text-2xs text-ink-faint">
            {facts.skills} {facts.skills === 1 ? 'skill' : 'skills'} · by {owner} · {listing.license ?? 'license not stated'}
            {listing.stars != null ? ` · ★ ${fmtMetric(listing.stars)}` : ''}
          </p>
          {note && <p className="mt-1 text-2xs text-ink-faint">{note}</p>}
          {more && <p className="mt-1 text-2xs text-ink-faint">Showing the first {facts.skills}. This repository has more: open it on GitHub to see them all.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-2xs">
          {onKeep && (
            <button className="btn btn-outline px-2! py-0.5! text-2xs" onClick={() => onKeep(repo)}>
              + Keep as a shelf
            </button>
          )}
          {!onKeep && (
          <button
            className="text-accent hover:underline disabled:opacity-50"
            disabled={loadingRepo !== null}
            onClick={() => onLoad(repo)}
            title={listing.state === 'index' ? 'Fetch the latest daily skills index (network)' : `Fetch the skills in ${repo} from GitHub (network)`}
          >
            {loadingRepo === repo ? 'Loading…' : listing.state === 'none' ? '⤓ Load' : '↻ Refresh'}
          </button>
          )}
          <button className="text-accent hover:underline" onClick={() => window.nekko.openPath(`https://github.com/${repo}`)} title={`Open ${repo} on GitHub`}>
            Open on GitHub ↗
          </button>
          {!onKeep && (
          <button className="text-ink-faint hover:text-ink" onClick={() => onRemove(repo)} title="Remove this shelf (installed skills stay installed)" aria-label={`Remove the ${repo} shelf`}>
            Remove shelf
          </button>
          )}
        </div>
      </header>

      <div className="mt-5 flex flex-col gap-6 lg:flex-row">
        <section className="min-w-0 flex-1">
          <input className="input w-full" placeholder={`Filter ${facts.skills} skills`} aria-label="Filter the skills in this collection" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {skills.length === 0 ? (
            <p className="mt-3 text-xs text-ink-faint">{listing.state === 'none' ? 'Not loaded yet.' : listing.error ?? 'No skills in this repository.'}</p>
          ) : (
            <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
              {shown.map((s) => {
                const installed = (ctx.installedBySkill.get(s.id) ?? []).length > 0;
                return (
                  <li key={s.id} className="flex items-center gap-3 px-3 py-2">
                    <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} aria-label={`Pick ${s.name}`} />
                    <button className="shrink-0 font-mono text-xs font-medium hover:underline" onClick={() => ctx.open({ kind: 'skill', id: s.id, from: onKeep ? FROM_REPO : shelfKey(repo) })}>
                      /{s.name}
                    </button>
                    <span className="min-w-0 flex-1 truncate text-2xs text-ink-soft">{s.description}</span>
                    {installed && <span className="shrink-0 text-2xs text-ink-faint">installed</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="w-full shrink-0 space-y-4 lg:w-72">
          <section className="card p-4">
            <p className="text-xs font-medium">Install</p>
            <p className="mt-1 text-2xs text-ink-faint">{chosen.length} selected</p>
            <button className="btn btn-primary mt-3 w-full" disabled={chosen.length === 0 || ctx.busy} onClick={() => void ctx.installMany(chosen, 'nekko-agent')}>
              {chosen.length > 0 ? `Install ${chosen.length} into Nekko Agent` : 'Install into Nekko Agent'}
            </button>
            {ctx.targets
              .filter((t) => t.id !== 'nekko-agent' && t.available)
              .map((t) => (
                <button key={t.id} className="btn btn-outline mt-2 w-full" disabled={chosen.length === 0 || ctx.busy} onClick={() => void ctx.installMany(chosen, t.id)}>
                  Also to {t.label}
                </button>
              ))}
            <p className="mt-2 text-2xs text-ink-faint">Copies the author's files unchanged. The copy stays on this computer.</p>
          </section>
          <section className="card p-4">
            <p className="text-xs font-medium">In this collection</p>
            <ul className="mt-2 space-y-1 text-2xs text-ink-soft">
              <li>
                {facts.skills} skill {facts.skills === 1 ? 'folder' : 'folders'}
                {facts.filesKnown ? ` · ${facts.files} files` : ''}
              </li>
              <li>{facts.filesKnown ? (facts.scripts > 0 ? `${facts.scripts} ${facts.scripts === 1 ? 'script' : 'scripts'} in the folders` : 'No scripts in the folders') : 'Refresh the shelf to list the files'}</li>
              <li>{listing.license ?? 'License not stated'} · by {owner}</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}

/** Paste a GitHub URL or owner/repo and list the skills it holds (nothing is installed). */
/** The preview of a pasted link: what it holds, the skills to pick, and keeping its repository as a shelf. */
function LinkResult({
  result,
  shelves,
  onAddShelf,
  onPick,
}: {
  result: SkillPreview;
  shelves: string[];
  onAddShelf: (repo: string) => void;
  onPick: (skills: RemoteSkill[]) => void;
}) {
  return (
    <div className="mt-2 rounded-lg border border-line p-3">
      <p className="text-2xs" style={{ color: result.ok ? 'var(--ink-soft)' : 'var(--danger)' }} role="status">
        {result.ok ? `${result.skills.length} skill${result.skills.length === 1 ? '' : 's'} found in ${result.repo}.` : result.message}
      </p>
      {result.ok && result.skills.length > 1 && (
        <div className="mt-1 flex max-h-32 flex-wrap gap-1 overflow-y-auto">
          {result.skills.map((r) => (
            <button key={r.id} className="chip px-2! py-0! font-mono text-2xs" onClick={() => onPick([r])} title={r.description}>
              /{r.name}
            </button>
          ))}
        </div>
      )}
      {result.ok && result.repo && !shelves.includes(result.repo.toLowerCase()) && (
        <button className="mt-1 text-2xs text-accent hover:underline" onClick={() => onAddShelf(result.repo!)}>
          + Keep {result.repo} as a shelf
        </button>
      )}
    </div>
  );
}

/** GitHub search results: skills (with a token) or repositories that may hold skills. */
function SearchResults({
  result,
  selectedId,
  resolve,
  onSelect,
  onOpenRepo,
  onClose,
}: {
  result: SkillSearchResult;
  selectedId?: string;
  resolve: (id: string) => MarketplaceSkill | undefined;
  onSelect: (id: string) => void;
  onOpenRepo: (repo: string) => Promise<void>;
  onClose: () => void;
}) {
  const [opening, setOpening] = useState<string | null>(null);
  return (
    <div className="mb-4">
      <div className="flex items-center justify-between px-2">
        <p className="text-xs font-medium text-ink-soft">Search results · GitHub</p>
        <button className="text-2xs text-accent hover:underline" onClick={onClose}>
          Clear
        </button>
      </div>
      {result.note && <p className="px-2 pb-1 text-2xs text-ink-faint">{result.note}</p>}
      {result.skills.length === 0 && result.repos.length === 0 && <p className="px-2 py-1 text-xs text-ink-faint">Nothing found.</p>}
      <div className="space-y-1">
        {result.skills.map((r) => {
          const s = resolve(r.id);
          return (
            <button
              key={r.id}
              className={`w-full rounded-lg border px-3 py-2 text-left transition ${selectedId === r.id ? 'border-accent' : 'border-transparent hover:bg-surface-2'}`}
              onClick={() => onSelect(r.id)}
            >
              <span className="font-mono text-sm font-medium">/{r.name}</span>
              <p className="mt-0.5 line-clamp-2 text-xs text-ink-soft">{s?.description || r.description || r.sourceUrl.replace(/^https:\/\//, '')}</p>
              <p className="mt-1 text-2xs text-ink-faint">{r.repo}</p>
            </button>
          );
        })}
        {result.repos.map((r) => (
          <div key={r.repo} className="rounded-lg px-3 py-2 hover:bg-surface-2">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-xs font-medium">{r.repo}</span>
              <button
                className="shrink-0 text-2xs text-accent hover:underline disabled:opacity-50"
                disabled={opening !== null}
                onClick={async () => {
                  setOpening(r.repo);
                  try {
                    await onOpenRepo(r.repo);
                  } finally {
                    setOpening(null);
                  }
                }}
              >
                {opening === r.repo ? 'Reading…' : 'List skills'}
              </button>
            </div>
            {r.description && <p className="mt-0.5 line-clamp-2 text-2xs text-ink-soft">{r.description}</p>}
            {r.stars != null && <p className="mt-0.5 text-2xs text-ink-faint">★ {fmtMetric(r.stars)}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}
