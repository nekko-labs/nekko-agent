import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  SKILLS,
  SKILL_CATEGORIES,
  layoutWorkflow,
  NEKKO_SKILLS,
  getMarketSkill,
  marketWorkflow,
  marketToSkillDef,
  remoteToMarketSkill,
  matchRemoteSkill,
  skillSources,
  buildMarketCards,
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
  type SkillDef,
  type SkillCategory,
  type SkillNodeKind,
  type SkillWorkflow,
  type LaidOutNode,
  type MarketplaceSkill,
  type InstalledSkillRecord,
  type InstallTargetInfo,
  type InstallTarget,
  type SkillOrigin,
  normalizeInstallTarget,
} from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { LevelWord } from '../components/PluginWords.js';
import { useStore, type SkillsTab } from '../store.js';
import { SavedPromptsTab } from '../components/SavedPromptsTab.js';
import { StarIcon, SendIcon, CloseIcon, BinocularsIcon, WrenchIcon, BranchIcon, BoltIcon, DownloadIcon, GridIcon } from '../icons.js';
import { hasAppChrome } from '../chrome.js';
import { formatCount } from '../components/runtimes/verdict.js';
import { PageGuideButton, PageIntro, SKILLS_GUIDE, usePageIntro } from '../components/PageIntro.js';
import { SkillRankingShelf, useSkillRanking } from '../components/SkillRankingShelf.js';
import { SkillFullAccessDialog } from '../components/SkillFullAccessDialog.js';

/** Per-node-kind visual identity for the workflow canvas. */
const KIND: Record<SkillNodeKind, { color: string; glyph: string; label: string }> = {
  trigger: { color: 'var(--warning)', glyph: '⚡', label: 'Trigger' },
  context: { color: 'var(--info)', glyph: '▤', label: 'Context' },
  agent: { color: 'var(--accent)', glyph: '✦', label: 'Agent' },
  tool: { color: 'var(--success)', glyph: '⚙', label: 'Tool' },
  decision: { color: 'var(--attention)', glyph: '◆', label: 'Decision' },
  loop: { color: 'var(--accent-2)', glyph: '↻', label: 'Loop' },
  output: { color: 'var(--ink-soft)', glyph: '✓', label: 'Output' },
};

/** What each node kind means, teaching copy for the explainer panel. */
const KIND_EXPLAIN: Record<SkillNodeKind, string> = {
  trigger: 'Where the run starts: the /command you type (plus any arguments) kicks the skill off.',
  context: 'Gathers what the agent needs before it reasons: files, diffs, search results, inputs.',
  agent: 'A model reasoning step: the agent reads what it has, thinks, and decides or writes something.',
  tool: 'A concrete action in the world: editing a file, running a command, calling git or an API.',
  decision: 'A branch: the agent checks a condition and the run follows the matching labelled arrow.',
  loop: 'A repeating step: work keeps cycling through here until a later check says it is done.',
  output: 'The deliverable: what you get back when the run finishes.',
};

/** Human notes about a node's branches and loops ("yes → Done", "loops back…"). */
function describeEdges(nodeId: string, workflow: SkillWorkflow): string[] {
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  const notes: string[] = [];
  for (const e of workflow.edges) {
    if (e.from === nodeId) {
      const to = byId.get(e.to);
      if (!to) continue;
      if (e.back) notes.push(`${e.label ? `${e.label}: ` : ''}loops back to “${to.label}”`);
      else if (e.label) notes.push(`${e.label} → “${to.label}”`);
    } else if (e.to === nodeId && e.back) {
      const from = byId.get(e.from);
      if (from) notes.push(`repeats after “${from.label}”`);
    }
  }
  return notes;
}

/** The full rules of use and how to ask for a removal (decision 0188). */
const SKILLS_RULES_URL = 'https://github.com/nekko-labs/nekko-agent/blob/main/docs/skills-rules.md';

type Tab = SkillsTab;
const TAB_LABEL: Record<Tab, string> = { library: 'Library', market: 'Marketplace', prompts: 'Saved prompts' };

/** The Marketplace search box has one mode at a time: the library and shelves, GitHub, or a link. */
type SearchMode = 'skills' | 'github' | 'link';
const SEARCH_MODE_LABEL: Record<SearchMode, string> = { skills: 'Skills', github: 'GitHub', link: 'Link' };
const SEARCH_PLACEHOLDER: Record<SearchMode, string> = {
  skills: 'Search skills and collections',
  github: 'Search GitHub for skill repositories',
  link: 'Paste a GitHub link or owner/repo',
};

export function SkillsView() {
  // The tab a jump from the Mode panel asked for; switching tabs by hand is local.
  const requested = useStore((s) => s.skillsTab);
  const [tab, setTab] = useState<Tab>(requested);
  useEffect(() => setTab(requested), [requested]);
  const intro = usePageIntro('skills');
  return (
    <div className="flex h-full min-h-0 flex-col">
      {intro.show && <PageIntro guide={SKILLS_GUIDE} onClose={intro.close} />}
      <div className="settings-bar border-b border-line">
        <div className="mx-auto flex max-w-5xl items-center gap-1 px-4 py-2">
          {(['library', 'market', 'prompts'] as Tab[]).map((k) => (
            <button
              key={k}
              className={`rounded-lg border px-3 py-1 text-xs transition ${tab === k ? 'border-transparent' : 'border-line text-ink-faint hover:text-ink'}`}
              style={tab === k ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
              onClick={() => setTab(k)}
            >
              {TAB_LABEL[k]}
            </button>
          ))}
          <span className="ml-auto" />
          <PageGuideButton name="Skills" onClick={intro.open} />
        </div>
      </div>
      {tab === 'library' ? <LibraryTab /> : tab === 'market' ? <MarketplaceTab /> : <SavedPromptsTab />}
    </div>
  );
}

const ORIGIN_TOOL_LABEL: Record<SkillOrigin['tool'], string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agents: '.agents',
  'claude-plugin': 'Claude Code plugin',
  'nekko-plugin': 'Nekko plugins',
};

/** Source chip for a skill read from another tool's folder (read-only, not a marketplace install). */
function OriginChip({ origin }: { origin?: SkillOrigin }) {
  if (!origin) return null;
  return (
    <span
      className="shrink-0 rounded-full px-2 py-0 text-2xs"
      style={{ background: 'var(--surface-2)', color: 'var(--ink-soft)' }}
      title={`Read from ${origin.dir}. Nekko Agent never edits or removes these files.`}
    >
      {origin.tool === 'nekko-plugin' ? `From ${origin.pluginName ?? origin.plugin}` : `${ORIGIN_TOOL_LABEL[origin.tool]} · ${origin.scope}`}
    </span>
  );
}

const CATEGORY_ICON: Record<SkillCategory, (p: { className?: string }) => React.ReactElement> = {
  'Research & planning': BinocularsIcon,
  'Code quality': WrenchIcon,
  Delivery: BranchIcon,
  Automation: BoltIcon,
  Imported: DownloadIcon,
};

/** Built-in skills, marketplace skills installed into Nekko Agent, and skills imported read-only from other tools. */
export function LibraryTab() {
  const { attachSkillToChat, installedSkillDefs } = useStore(useShallow((s) => ({ attachSkillToChat: s.attachSkillToChat, installedSkillDefs: s.installedSkillDefs })));
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<SkillCategory | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Marketplace installs only: imported skills belong to the other tool.
  const installedIds = useMemo(() => new Set(installedSkillDefs.filter((s) => !s.origin).map((s) => s.id)), [installedSkillDefs]);
  const all = useMemo(() => {
    const names = new Set(SKILLS.map((s) => s.name));
    return [...SKILLS, ...installedSkillDefs.filter((s) => !names.has(s.name))];
  }, [installedSkillDefs]);

  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
  }, [query, all]);
  const categories = SKILL_CATEGORIES.filter((c) => all.some((s) => s.category === c));
  const shown = category === 'all' ? categories : categories.filter((c) => c === category);
  const visible = matching.filter((s) => shown.includes(s.category));

  const selected = selectedId ? all.find((s) => s.id === selectedId) ?? null : null;
  const close = () => setSelectedId(null);

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  // Keep the chosen card visible above the drawer once it opens. Where the whole page scrolls
  // (Plugins › Installed) the drawer lies over the page, so a card under it moves to the top.
  const drawer = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!selectedId) return;
    const el = document.querySelector(`[data-skill-card="${CSS.escape(selectedId)}"]`);
    const frame = requestAnimationFrame(() => {
      el?.scrollIntoView({ block: 'nearest' });
      const top = drawer.current?.getBoundingClientRect().top;
      if (el && top !== undefined && el.getBoundingClientRect().bottom > top) el.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Card grid */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="@container mx-auto max-w-5xl px-4 pt-3 pb-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              {!hasAppChrome && <h1 className="view-title">Skills</h1>}
              <p className="mt-0.5 text-xs text-ink-faint">
                Ready-made agent workflows. Open one to see how it runs, then use it in a chat.
              </p>
            </div>
            <input
              className="input w-full max-w-xs"
              placeholder="Search skills…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Skill categories">
            {(['all', ...categories] as const).map((c) => {
              const n = c === 'all' ? matching.length : matching.filter((s) => s.category === c).length;
              const on = category === c;
              return (
                <button
                  key={c}
                  role="tab"
                  aria-selected={on}
                  className={`rounded-lg border px-3 py-1 text-xs transition ${
                    on ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-soft hover:border-ink-faint hover:text-ink'
                  }`}
                  onClick={() => setCategory(c)}
                >
                  {c === 'all' ? 'All' : c}
                  <span className="ml-2 text-2xs text-ink-faint">{n}</span>
                </button>
              );
            })}
          </div>

          {shown.map((cat) => {
            const items = matching.filter((s) => s.category === cat);
            if (items.length === 0) return null;
            if (cat === 'Imported') {
              // Group imported skills by the tool whose folder they came from
              // (Claude Code, Codex, Gemini CLI, .agents) so a newly installed
              // skill like Cloudflare's security-audit shows under its tool.
              const byTool = new Map<SkillOrigin['tool'], SkillDef[]>();
              for (const s of items) {
                const tool = s.origin?.tool ?? 'agents';
                const list = byTool.get(tool) ?? [];
                list.push(s);
                byTool.set(tool, list);
              }
              return (
                <section key={cat} className="mt-6">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pb-2">
                    <p className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-faint">Installed on this machine</p>
                    <p className="text-[11px] text-ink-faint">Read from the folders of coding tools you have installed. Nekko Agent never edits these files.</p>
                  </div>
                  {[...byTool.entries()].map(([tool, toolItems]) => (
                    <div key={tool} className="mt-3" data-origin-tool={tool}>
                      <p className="pb-1.5 text-[12px] font-medium text-ink-soft">
                        {ORIGIN_TOOL_LABEL[tool]}
                        <span className="ml-1.5 text-[11px] text-ink-faint">· {toolItems.length}</span>
                      </p>
                      <div data-skill-grid className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4">
                        {toolItems.map((s) => (
                          <SkillCard
                            key={s.id}
                            skill={s}
                            installed={installedIds.has(s.id)}
                            selected={selected?.id === s.id}
                            onOpen={() => setSelectedId(selected?.id === s.id ? null : s.id)}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </section>
              );
            }
            return (
              <section key={cat} className="mt-6">
                <p className="pb-2 text-xs font-medium text-ink-soft">{cat}</p>
                <div data-skill-grid className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4">
                  {items.map((s) => (
                    <SkillCard
                      key={s.id}
                      skill={s}
                      installed={installedIds.has(s.id)}
                      selected={selected?.id === s.id}
                      onOpen={() => setSelectedId(selected?.id === s.id ? null : s.id)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
          {visible.length === 0 && <p className="mt-6 text-xs text-ink-faint">No skills match “{query}”.</p>}
        </div>
      </div>

      {/* Bottom drawer: the selected skill's details + workflow. It sticks to the bottom of the window
          where the page itself scrolls, and is a share of the panel where the grid does (Customize). */}
      {selected && (
        <section
          ref={drawer}
          data-skill-drawer
          aria-label={`/${selected.name} workflow`}
          className="slide-up sticky bottom-0 z-10 flex h-[58%] max-h-[58vh] min-h-[300px] shrink-0 flex-col border-t border-line bg-surface"
          style={{ boxShadow: '0 -12px 32px -16px rgb(0 0 0 / 0.45)' }}
        >
          <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {selected.highlighted && <StarIcon className="h-4 w-4 text-accent" filled />}
                <h2 className="truncate font-mono text-base font-semibold">/{selected.name}</h2>
                <span className="rounded-full px-2 py-0.5 text-2xs" style={{ background: 'var(--surface-2)', color: 'var(--ink-soft)' }}>
                  {selected.category}
                </span>
                {selected.kind === 'goal' && (
                  <span className="rounded-full px-2 py-0.5 text-2xs" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                    background agent
                  </span>
                )}
                <OriginChip origin={selected.origin} />
              </div>
              <p className="mt-1 text-sm text-ink-soft">{selected.description}</p>
              {selected.origin && (
                <p className="mt-1 truncate text-2xs text-ink-faint" title={selected.origin.dir}>
                  Folder: <span className="select-text font-mono">{selected.origin.dir}</span>
                </p>
              )}
              {selected.tools && selected.tools.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-2xs text-ink-faint">Tools:</span>
                  {selected.tools.map((t) => (
                    <span key={t} className="rounded-sm px-2 py-0.5 font-mono text-2xs" style={{ background: 'var(--surface-2)', color: 'var(--ink-soft)' }}>
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                className="btn btn-primary gap-2"
                onClick={() => attachSkillToChat(selected)}
                title="Attach this skill to the chat composer"
              >
                <SendIcon className="h-4 w-4" /> Use in chat
              </button>
              <button className="btn btn-ghost h-9 w-9 p-0!" onClick={close} title="Close (Esc)" aria-label="Close workflow">
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>
          </header>

          <WorkflowExplainer workflow={selected.workflow} />
        </section>
      )}
    </div>
  );
}

/** One skill in the Library grid: category icon, /name, description, and its badges. */
function SkillCard({ skill, installed, selected, onOpen }: { skill: SkillDef; installed: boolean; selected: boolean; onOpen: () => void }) {
  const Icon = CATEGORY_ICON[skill.category] ?? GridIcon;
  return (
    <button
      data-skill-card={skill.id}
      aria-expanded={selected}
      className={`group flex min-h-[132px] flex-col rounded-xl border p-4 text-left transition ${
        selected ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-ink-faint'
      }`}
      onClick={onOpen}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition ${selected ? 'text-accent' : 'text-ink-soft group-hover:text-accent'}`}
          style={{ background: 'var(--surface-2)' }}
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <span className={`truncate font-mono text-sm font-semibold transition ${selected ? 'text-accent' : 'group-hover:text-accent'}`}>
          /{skill.name}
        </span>
        {skill.highlighted && <StarIcon className="h-3.5 w-3.5 shrink-0 text-accent" filled />}
      </div>
      <p className="mt-3 line-clamp-2 text-xs leading-snug text-ink-soft">{skill.description}</p>
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
        <span className="text-2xs text-ink-faint">{skill.workflow.nodes.length} {skill.workflow.nodes.length === 1 ? 'step' : 'steps'}</span>
        {skill.kind === 'goal' && (
          <span className="rounded-full px-2 py-0 text-2xs" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
            background agent
          </span>
        )}
        {installed && <span className="chip px-2! py-0! text-2xs">installed</span>}
        <OriginChip origin={skill.origin} />
      </div>
    </button>
  );
}

// --- Marketplace ---

/** Stars and installs: 1,500,000 reads "1.5M", not "1500k". */
const fmtMetric = formatCount;

/** The grid's period switch: stars gained per repository. The Trending shelf keeps its own switch. */
const GRID_PERIODS: RankingPeriod[] = ['week', 'month', 'year'];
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
export function MarketplaceTab() {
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
  const [searchMode, setSearchMode] = useState<SearchMode>('skills');
  const [linkResult, setLinkResult] = useState<SkillPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // The repository opened from a search result ("List skills"), read once; it is not a shelf until kept.
  const [repoPreview, setRepoPreview] = useState<SkillPreview | null>(null);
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
      if (res.ok) pickSkills(res.skills);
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
  const cards = buildMarketCards({ catalog: NEKKO_SKILLS, listings, resolve, extra: [...installedList, ...extra], query: searchMode === 'skills' ? query : '' });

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
      attachSkillToChat(marketToSkillDef(rec?.skill ?? skill));
    },
    open: setView,
  };

  // The page being shown, or the grid when a skill or shelf is no longer known.
  const skillPage = view.kind === 'skill' ? resolve(view.id) : undefined;
  const collectionPage = view.kind === 'collection' ? listings.find((l) => shelfKey(l.source.repo) === view.key) : undefined;
  const fromTitle = view.kind === 'skill' && view.from ? listings.find((l) => shelfKey(l.source.repo) === view.from) : undefined;

  return (
    // On a phone the shelves stack above the detail instead of leaving it
    // 100px beside a fixed 320px column.
    <div className="flex min-h-0 flex-1 flex-col">
      {consent && (
        <SkillFullAccessDialog
          skill={consent.payload}
          targetLabel={targetLabel(consent.target)}
          busy={busy}
          onApprove={() => void approveConsent()}
          onCancel={() => setConsent(null)}
        />
      )}
      <div className="border-b border-line">
      <div className="mx-auto max-w-5xl px-4 pb-3 pt-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="view-title">Marketplace</h1>
            <p className="mt-0.5 text-xs text-ink-faint">Install skills into Nekko Agent, or export them to Claude Code / Codex.</p>
            <p className="mt-0.5 text-2xs text-ink-faint">
              Skills are written by their authors. Nekko does not review them beyond the trust tier. A skill can run commands and read files with your permissions: read it before you install it.{' '}
              <button className="text-accent hover:underline" onClick={() => window.nekko.openPath(SKILLS_RULES_URL)}>
                Rules and removals
              </button>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-9 overflow-hidden rounded-lg border border-line text-xs" role="group" aria-label="Search in">
              {(['skills', 'github', 'link'] as const).map((m) => (
                <button
                  key={m}
                  aria-pressed={searchMode === m}
                  className={`px-3 ${searchMode === m ? 'bg-surface-2 text-accent' : 'text-ink-soft hover:text-ink'}`}
                  onClick={() => {
                    setSearchMode(m);
                    setLinkResult(null);
                  }}
                >
                  {SEARCH_MODE_LABEL[m]}
                </button>
              ))}
            </div>
            <input
              className="input w-80"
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
              <button className="btn btn-outline" disabled={!query.trim() || searching} onClick={() => void runSearch()}>
                {searching ? 'Searching…' : 'Search'}
              </button>
            )}
            {searchMode === 'link' && (
              <button className="btn btn-outline" disabled={!query.trim() || previewing} onClick={() => void previewLink()}>
                {previewing ? 'Previewing…' : 'Preview'}
              </button>
            )}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-2xs">
          <label className="flex items-center gap-2 text-ink-faint">
            <input type="checkbox" checked={rankingOn} onChange={(e) => void setRanking(e.target.checked)} />
            Show the skills ranking
          </label>
        </div>
        {searchMode === 'link' && linkResult && (
          <LinkResult
            result={linkResult}
            shelves={configured.map((c) => c.repo.toLowerCase())}
            onAddShelf={(repo) => void addShelf(repo)}
            onPick={pickSkills}
          />
        )}
      </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {rankingOn && view.kind === 'grid' && (
          <aside className="w-72 shrink-0 overflow-y-auto border-r border-line p-3">
            <SkillRankingShelf enabled={rankingOn} shared={ranking} />
          </aside>
        )}

        <div className="min-w-0 flex-1 overflow-y-auto">
          {view.kind === 'skill' && skillPage && (
            <SkillPage
              skill={skillPage}
              backLabel={fromTitle ? (fromTitle.source.label ?? fromTitle.source.repo) : 'Marketplace'}
              onBack={() => setView(fromTitle ? { kind: 'collection', key: shelfKey(fromTitle.source.repo) } : { kind: 'grid' })}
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
              listing={{ source: { repo: repoPreview.repo }, skills: repoPreview.skills, state: 'live' }}
              ctx={ctx}
              loadingRepo={loadingRepo}
              onLoad={() => {}}
              onRemove={() => {}}
              onKeep={(repo) => void addShelf(repo)}
              backLabel="Search results"
            />
          )}
          {(view.kind === 'grid' || (view.kind === 'skill' && !skillPage) || (view.kind === 'collection' && !collectionPage)) && (
            <div className="mx-auto max-w-5xl p-4">
              {searchMode === 'skills' && (
              <div className="mb-3 flex flex-wrap items-center justify-end gap-3 text-2xs">
                {GRID_PERIODS.map((p) => (
                  <button
                    key={p}
                    className={p === period ? 'text-ink' : 'text-accent hover:underline'}
                    aria-pressed={p === period}
                    onClick={() => setPeriod(p)}
                  >
                    {GRID_PERIOD_LABEL[p]}
                  </button>
                ))}
              </div>
              )}
              {search && searchMode === 'github' && (
                <SearchResults
                  result={search}
                  resolve={resolve}
                  onSelect={(id) => setView({ kind: 'skill', id })}
                  onOpenRepo={async (repo) => {
                    const res = await window.nekko.previewSkillUrl(repo);
                    if (!res.ok) {
                      pushToast('error', res.message ?? `No skills found in ${repo}.`);
                      return;
                    }
                    remember(res.skills);
                    const shelf = configured.find((c) => c.repo.toLowerCase() === (res.repo ?? repo).toLowerCase());
                    if (shelf) {
                      setView({ kind: 'collection', key: shelfKey(shelf.repo) });
                      return;
                    }
                    setRepoPreview(res);
                    setView({ kind: 'repo' });
                  }}
                  onClose={() => setSearch(null)}
                />
              )}
              {/* The library and shelves belong to the Skills search; GitHub and Link show only their own results. */}
              {searchMode !== 'skills' ? null : cards.length === 0 ? (
                <p className="py-8 text-center text-xs text-ink-faint">
                  {query.trim() ? 'No skill or collection matches. Try a GitHub search, or install from a GitHub link.' : 'Nothing to show yet. Load a shelf, or install from a GitHub link.'}
                </p>
              ) : (
                <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
                  {cards.map((card) => (
                    <MarketCardView key={card.key} card={card} ctx={ctx} loadingRepo={loadingRepo} onLoad={(repo) => void loadSource(repo)} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** One card in the grid: a skill (with its small workflow and its install buttons) or a collection (its first skill names). */
/** The level of the installed copies: Full access if any copy runs code. Records from before levels give none. */
function installedLevel(records: InstalledSkillRecord[]): 'mod' | 'full' | undefined {
  if (records.some((r) => r.level === 'full')) return 'full';
  return records.some((r) => r.level === 'mod') ? 'mod' : undefined;
}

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

/** The workflow graph at card size: scaled down to fit the card, not interactive. */
function MiniWorkflow({ workflow }: { workflow: SkillWorkflow }) {
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const scale = Math.min(1, 248 / layout.width, 96 / layout.height);
  return (
    <div className="overflow-hidden rounded-lg" style={{ width: layout.width * scale, height: layout.height * scale }} aria-hidden="true">
      <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: layout.width, height: layout.height }}>
        <WorkflowCanvas workflow={workflow} />
      </div>
    </div>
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
    <div className="mx-auto max-w-5xl p-6">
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
            <SendIcon className="h-4 w-4" /> Use in chat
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
        <p className="mt-2 text-2xs text-ink-faint">Installed: SKILL.md. The rest of the folder is not copied.</p>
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
  backLabel = 'Marketplace',
}: {
  listing: SkillSourceListing;
  ctx: MarketCtx;
  loadingRepo: string | null;
  onLoad: (repo: string) => void;
  onRemove: (repo: string) => void;
  /** A repository read from a search, not yet a shelf: offers to keep it instead of Load / Remove. */
  onKeep?: (repo: string) => void;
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
    <div className="mx-auto max-w-5xl p-6">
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
                    <button className="shrink-0 font-mono text-xs font-medium hover:underline" onClick={() => ctx.open({ kind: 'skill', id: s.id, from: shelfKey(repo) })}>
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

/**
 * The workflow area: the node canvas plus a side panel that explains the graph.
 * With nothing selected the panel walks the steps in run order; clicking a node
 * (on the canvas or in the list) explains that step, its kind, and its branches.
 */
function WorkflowExplainer({ workflow, children }: { workflow: SkillWorkflow; children?: React.ReactNode }) {
  const [selId, setSelId] = useState<string | null>(null);
  useEffect(() => setSelId(null), [workflow]);

  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const ordered = useMemo(
    () => [...layout.nodes].sort((a, b) => a.layer - b.layer || a.row - b.row),
    [layout],
  );
  const selNode = ordered.find((n) => n.id === selId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <p className="text-xs font-medium text-ink-soft">Workflow</p>
        <Legend />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 flex-1 overflow-auto p-6" style={{ background: 'var(--paper)' }}>
          <WorkflowCanvas workflow={workflow} selectedId={selId} onSelect={(id) => setSelId(id === selId ? null : id)} />
          {children}
        </div>

        {/* Explainer panel */}
        <aside className="w-72 shrink-0 overflow-y-auto border-l border-line p-4">
          {selNode ? (
            <div className="fade-in">
              <button className="text-2xs text-ink-faint hover:text-ink" onClick={() => setSelId(null)}>
                ← All steps
              </button>
              <div className="mt-2 flex items-center gap-2">
                <span className="text-base" style={{ color: KIND[selNode.kind].color }}>{KIND[selNode.kind].glyph}</span>
                <h3 className="text-sm font-semibold">{selNode.label}</h3>
              </div>
              <span
                className="mt-1 inline-block rounded-full px-2 py-0.5 text-2xs font-medium"
                style={{ background: 'var(--surface-2)', color: KIND[selNode.kind].color }}
              >
                {KIND[selNode.kind].label} step
              </span>
              {selNode.detail && <p className="mt-2 text-xs text-ink-soft">{selNode.detail}</p>}
              <p className="mt-3 text-xs leading-relaxed text-ink-faint">{KIND_EXPLAIN[selNode.kind]}</p>
              {describeEdges(selNode.id, workflow).length > 0 && (
                <div className="mt-3">
                  <p className="text-xs font-medium text-ink-soft">Where it goes</p>
                  <ul className="mt-1 space-y-1">
                    {describeEdges(selNode.id, workflow).map((n, i) => (
                      <li key={i} className="text-xs text-ink-soft">{n}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <div>
              <h3 className="text-xs font-medium text-ink-soft">How this skill runs</h3>
              <p className="mt-1 text-xs text-ink-faint">Click any step, here or on the canvas, to see what it does.</p>
              <ol className="mt-3 space-y-1">
                {ordered.map((n, i) => (
                  <li key={n.id}>
                    <button
                      className="flex w-full items-start gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-surface-2"
                      onClick={() => setSelId(n.id)}
                    >
                      <span
                        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-2xs font-semibold text-white"
                        style={{ background: KIND[n.kind].color }}
                      >
                        {i + 1}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium">{n.label}</span>
                        <span className="block text-2xs text-ink-faint">
                          {n.detail || KIND[n.kind].label}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Legend() {
  const kinds: SkillNodeKind[] = ['trigger', 'context', 'agent', 'tool', 'decision', 'loop', 'output'];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {kinds.map((k) => (
        <span key={k} className="flex items-center gap-1 text-2xs text-ink-faint">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: KIND[k].color }} />
          {KIND[k].label}
        </span>
      ))}
    </div>
  );
}

/** n8n / Make-style node-graph rendering of a skill's workflow. */
function WorkflowCanvas({
  workflow,
  selectedId,
  onSelect,
}: {
  workflow: SkillWorkflow;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const { nodes, edges, width, height, nodeW, nodeH } = layout;
  const pos = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  return (
    <div
      className="relative"
      style={{
        width,
        height,
        minWidth: width,
        // Subtle dotted grid like a node-editor canvas.
        backgroundImage: 'radial-gradient(var(--line) 1px, transparent 1px)',
        backgroundSize: '16px 16px',
      }}
    >
      <svg width={width} height={height} className="absolute inset-0" style={{ overflow: 'visible' }}>
        <defs>
          <marker id="op-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill="var(--ink-faint)" />
          </marker>
        </defs>
        {edges.map((e, i) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          const { d, lx, ly } = edgePath(a, b, nodeW, nodeH, e.back);
          return (
            <g key={i}>
              <path
                d={d}
                fill="none"
                stroke="var(--ink-faint)"
                strokeWidth={1.5}
                strokeDasharray={e.back ? '4 4' : undefined}
                markerEnd="url(#op-arrow)"
                opacity={e.back ? 0.7 : 0.9}
              />
              {e.label && (
                <text
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  className="select-none"
                  style={{ fontSize: 10, fill: 'var(--ink-soft)' }}
                >
                  <tspan dy="-2" style={{ paintOrder: 'stroke' as const }}>
                    {e.label}
                  </tspan>
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {nodes.map((n) => (
        <NodeCard key={n.id} node={n} w={nodeW} h={nodeH} selected={selectedId === n.id} onSelect={onSelect} />
      ))}
    </div>
  );
}

function NodeCard({
  node, w, h, selected, onSelect,
}: {
  node: LaidOutNode; w: number; h: number; selected?: boolean; onSelect?: (id: string) => void;
}) {
  const k = KIND[node.kind];
  return (
    <button
      className="card absolute flex flex-col justify-center overflow-hidden px-3 py-2 text-left transition"
      style={{
        left: node.x,
        top: node.y,
        width: w,
        height: h,
        borderLeft: `3px solid ${k.color}`,
        cursor: onSelect ? 'pointer' : 'default',
        boxShadow: selected ? `0 0 0 2px ${k.color}` : undefined,
      }}
      title={node.detail}
      onClick={() => onSelect?.(node.id)}
    >
      <div className="flex items-center gap-2">
        <span style={{ color: k.color }}>{k.glyph}</span>
        <span className="truncate text-xs font-medium leading-tight">{node.label}</span>
      </div>
      {node.detail && <p className="mt-0.5 truncate text-2xs text-ink-faint">{node.detail}</p>}
    </button>
  );
}

/** Bezier path between two node boxes; forward edges go right, back edges loop under. */
function edgePath(a: LaidOutNode, b: LaidOutNode, w: number, h: number, back?: boolean) {
  if (back) {
    // Loop edge: leave the source's bottom, dip below, re-enter the target's bottom.
    const sx = a.x + w / 2;
    const sy = a.y + h;
    const tx = b.x + w / 2;
    const ty = b.y + h;
    const dip = Math.max(sy, ty) + 46;
    return {
      d: `M ${sx} ${sy} C ${sx} ${dip}, ${tx} ${dip}, ${tx} ${ty}`,
      lx: (sx + tx) / 2,
      ly: dip - 6,
    };
  }
  const sx = a.x + w;
  const sy = a.y + h / 2;
  const tx = b.x;
  const ty = b.y + h / 2;
  const dx = Math.max(28, (tx - sx) / 2);
  return {
    d: `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`,
    lx: (sx + tx) / 2,
    ly: (sy + ty) / 2 - 4,
  };
}
