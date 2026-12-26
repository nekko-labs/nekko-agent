import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SKILLS, isMarketSkillPlugin, lostSkills, marketToSkillDef, normalizeInstallTarget, type InstalledSkillRecord, type LostSkill, type SkillDef, type SkillOrigin } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { SearchIcon, SendIcon } from '../icons.js';
import { useStore } from '../store.js';
import { LevelWord } from './PluginWords.js';
import { Group, Row } from './primitives/index.js';
import { Toggle } from './primitives/Toggle.js';
import { MiniWorkflow, SKILL_GRID, WorkflowExplainer } from './SkillWorkflow.js';
import { tx } from '../texts.js';

/*
 * Plugins › Skills › Installed (#5461): the skills agents can use now, by where
 * they came from, in cards like the Marketplace's. A card opens the skill's page
 * in place of the grid.
 */

const ORIGIN_TOOL_LABEL: Record<SkillOrigin['tool'], string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agents: '.agents',
  'claude-plugin': 'Claude Code plugin',
  'nekko-plugin': 'Nekko plugins',
};

/** Built-in skills shown before "Show all": whole rows at two and three across. */
const BUILT_IN_SHOWN = 6;

/** Where a skill came from, in words, or nothing for a built-in or added one. */
function originWords(origin?: SkillOrigin): string | undefined {
  if (!origin || isMarketSkillPlugin(origin.plugin)) return undefined;
  return origin.tool === 'nekko-plugin' ? `From ${origin.pluginName ?? origin.plugin}` : `${ORIGIN_TOOL_LABEL[origin.tool]} · ${origin.scope}`;
}

export function InstalledSkills() {
  const { defs, records } = useStore(useShallow((s) => ({ defs: s.installedSkillDefs, records: s.installedSkills })));
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [allBuiltIn, setAllBuiltIn] = useState(false);

  /** The copy Nekko runs: its level (none from before levels were kept), and its switch when it is a plugin. */
  const copies = useMemo(() => new Map(records.filter((r) => normalizeInstallTarget(r.target) === 'nekko-agent').map((r) => [r.skillId, r])), [records]);
  const groups = useMemo(() => {
    // A built-in skill wins over another of the same name, as in the composer's / menu.
    const names = new Set(SKILLS.map((s) => s.name));
    const others = defs.filter((s) => !names.has(s.name));
    const market = (s: SkillDef) => isMarketSkillPlugin(s.origin?.plugin);
    // By plugin: an old install and a new one of the same skill share one.
    const seen = new Set(defs.map((s) => s.origin?.plugin));
    const off = [...copies.values()].filter((r) => r.plugin && r.skill && !seen.has(r.plugin) && seen.add(r.plugin));
    return {
      // One that is off adds nothing to use, but stays here to turn on or remove.
      added: [...others.filter((s) => !s.origin || market(s)), ...off.map((r) => marketToSkillDef(r.skill!))],
      plugins: others.filter((s) => s.origin?.tool === 'nekko-plugin' && !market(s)),
      apps: others.filter((s) => s.origin && s.origin.tool !== 'nekko-plugin'),
    };
  }, [defs, copies]);

  const q = query.trim().toLowerCase();
  const match = (list: SkillDef[]) => (q ? list.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q)) : list);
  const added = match(groups.added);
  const plugins = match(groups.plugins);
  const builtIn = match(SKILLS);
  const apps = match(groups.apps);
  const builtInShown = q || allBuiltIn ? builtIn : builtIn.slice(0, BUILT_IN_SHOWN);

  const open = openId ? [...SKILLS, ...groups.added, ...defs].find((s) => s.id === openId) : undefined;
  if (open) return <InstalledSkillPage key={open.id} skill={open} copy={copies.get(open.id)} onBack={() => setOpenId(null)} />;

  const lost = lostSkills(records).filter((l) => !q || l.name.toLowerCase().includes(q));
  const cards = (list: React.ReactNode[]) => <div className="grid gap-3" style={{ gridTemplateColumns: SKILL_GRID }}>{list}</div>;
  const card = (s: SkillDef, meta?: React.ReactNode, control?: React.ReactNode) => (
    <InstalledCard key={s.id} skill={s} meta={meta} control={control} onOpen={() => setOpenId(s.id)} />
  );
  const addedCard = (s: SkillDef) => {
    const copy = copies.get(s.id);
    const words = copy?.blocked ? <span className="text-danger-text">Stopped by Nekko</span> : copy?.level && <LevelWord level={copy.level} />;
    return card(s, words, copy?.plugin && <SkillSwitch name={s.name} copy={copy} />);
  };
  return (
    <div data-installed-skills>
      <label className="relative block">
        <span className="sr-only">Search installed skills</span>
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint" />
        <input type="search" className="quiet-field w-full py-1.5 pl-9 text-sm" placeholder="Search installed skills" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {!q && groups.added.length === 0 && lost.length === 0 && (
        <p className="mt-(--q-group) text-xs text-ink-faint">Skills you add from the Marketplace show here.</p>
      )}
      <div className="mt-(--q-group)">
        {lost.length > 0 && <LostSkills lost={lost} />}
        {added.length > 0 && (
          <Group title="Added by you" meta={added.length} data-skill-group="added">
            {cards(added.map(addedCard))}
          </Group>
        )}
        {plugins.length > 0 && (
          <Group title="From your plugins" meta={plugins.length} data-skill-group="plugins">
            {cards(plugins.map((s) => card(s, originWords(s.origin))))}
          </Group>
        )}
        {builtIn.length > 0 && (
          <Group title="Built in" meta={builtIn.length} data-skill-group="built-in">
            {cards(builtInShown.map((s) => card(s, 'Built in')))}
            {builtInShown.length < builtIn.length && (
              <button type="button" className="btn btn-ghost mt-3 text-xs" onClick={() => setAllBuiltIn(true)}>Show all {builtIn.length}</button>
            )}
          </Group>
        )}
        {apps.length > 0 && (
          <Group title="From other apps" meta="Read from their folders. Nekko never edits them." data-skill-group="apps">
            {cards(apps.map((s) => card(s, originWords(s.origin))))}
          </Group>
        )}
        {q && lost.length + added.length + plugins.length + builtIn.length + apps.length === 0 && (
          <p className="text-xs text-ink-faint">No installed skill matches “{query.trim()}”.</p>
        )}
      </div>
    </div>
  );
}

/** One installed skill. The whole card opens its page; the switch stays a switch. */
function InstalledCard({ skill: s, meta, control, onOpen }: { skill: SkillDef; meta?: React.ReactNode; control?: React.ReactNode; onOpen: () => void }) {
  return (
    // The title button has no handler of its own: its click (or Enter on it) bubbles up here, as on a Marketplace card.
    <article className="card flex h-60 min-w-0 cursor-pointer flex-col gap-2 overflow-hidden p-4" aria-label={s.name} onClick={onOpen} data-skill-row={s.id}>
      <div className="flex min-h-6 shrink-0 items-center justify-between gap-2">
        <button type="button" className="min-w-0 text-left"><span className="block truncate font-mono text-sm font-semibold hover:underline">/{s.name}</span></button>
        {control && <span className="flex shrink-0" onClick={(e) => e.stopPropagation()}>{control}</span>}
      </div>
      <p className="line-clamp-2 shrink-0 text-xs text-ink-soft">{s.description}</p>
      <div className="flex min-h-0 flex-1 items-center overflow-hidden"><MiniWorkflow workflow={s.workflow} /></div>
      <div className="shrink-0 truncate text-2xs text-ink-faint">{meta}</div>
    </article>
  );
}

/** Skills added long ago whose text an update took with it: put back in one click when it is ours, else the original. */
function LostSkills({ lost }: { lost: LostSkill[] }) {
  const { refreshSkills, pushToast } = useStore(useShallow((s) => ({ refreshSkills: s.refreshSkills, pushToast: s.pushToast })));
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (l: LostSkill, run: () => Promise<string>) => {
    if (busy) return;
    setBusy(l.record.skillId);
    try {
      const done = await run();
      await refreshSkills();
      pushToast('success', done);
    } catch (e) {
      pushToast('error', (e as Error).message);
    } finally { setBusy(null); }
  };
  const again = (l: LostSkill) => act(l, async () => {
    const got = await window.nekko.fetchRemoteSkill(l.from!);
    if (!got.ok) throw new Error(got.message);
    const res = await window.nekko.installSkill(got.skill.id, 'nekko-agent', got.skill);
    if (!res.ok) throw new Error(res.message ?? `Could not install /${l.name}.`);
    // The empty record goes only once the skill is back.
    await window.nekko.uninstallSkill(l.record.skillId, l.record.target);
    return `/${l.name} is back.`;
  });
  const remove = (l: LostSkill) => act(l, async () => {
    await window.nekko.uninstallSkill(l.record.skillId, l.record.target);
    return `Removed /${l.name}.`;
  });
  return (
    <Group title="Needs installing again" meta="An update removed these from the app, and their text with them." data-skill-group="lost">
      <div className="-mx-3">
        {lost.map((l) => (
          <Row
            key={l.record.skillId}
            stacked
            data-lost-skill={l.record.skillId}
            title={`/${l.name}`}
            titleClassName="font-mono"
            detail={l.from ? 'From Nekko Labs' : l.original ? 'Nekko no longer offers its own version of this one.' : 'Nekko no longer knows where it came from.'}
            trailing={(
              <span className="flex items-center gap-2 pr-3">
                <button type="button" className="btn btn-ghost text-xs" disabled={!!busy} onClick={() => void remove(l)}>Remove</button>
                {l.from && <button type="button" className="btn text-xs" disabled={!!busy} onClick={() => void again(l)}>{busy === l.record.skillId ? 'Installing…' : 'Install again'}</button>}
                {l.original && <button type="button" className="btn text-xs" onClick={() => void window.nekko.openPath(l.original!)}>See the original</button>}
              </span>
            )}
          />
        ))}
      </div>
    </Group>
  );
}

/** On or off, for a skill installed as a plugin (#5462). Off, no chat or automation can use it. */
function SkillSwitch({ name, copy }: { name: string; copy: InstalledSkillRecord }) {
  const { refreshSkills, pushToast } = useStore(useShallow((s) => ({ refreshSkills: s.refreshSkills, pushToast: s.pushToast })));
  const [busy, setBusy] = useState(false);
  const change = async (on: boolean) => {
    setBusy(true);
    try {
      await window.nekko.setPluginEnabled(copy.plugin!, on);
      await refreshSkills();
    } catch (e) {
      pushToast('error', `Could not turn /${name} ${on ? 'on' : 'off'}: ${(e as Error).message}`);
    } finally { setBusy(false); }
  };
  return <Toggle value={copy.enabled !== false && !copy.blocked} disabled={busy || !!copy.blocked} label={`/${name} on`} onChange={(on) => void change(on)} />;
}

/** One installed skill: what it does, how it runs, and Use in chat. Escape goes back, as the link does. */
function InstalledSkillPage({ skill, copy: own, onBack }: { skill: SkillDef; copy?: InstalledSkillRecord; onBack: () => void }) {
  // Another app's skill is not Nekko's to remove.
  const copy = !skill.origin || isMarketSkillPlugin(skill.origin.plugin) ? own : undefined;
  const level = copy?.level;
  // Skills from before the repository was kept have only its address.
  const repo = copy?.skill?.remote?.repo ?? /^https:\/\/github\.com\/([^/]+\/[^/]+)/.exec(copy?.skill?.url ?? '')?.[1];
  const usable = !copy?.plugin || (copy.enabled !== false && !copy.blocked);
  const { attachSkillToChat, refreshSkills, pushToast } = useStore(useShallow((s) => ({ attachSkillToChat: s.attachSkillToChat, refreshSkills: s.refreshSkills, pushToast: s.pushToast })));
  const [removing, setRemoving] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  // The page around this scrolls: a skill opened from far down the list starts at its top.
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'nearest' }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) onBack(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);

  const remove = async () => {
    setRemoving(true);
    try {
      await window.nekko.uninstallSkill(skill.id, 'nekko-agent');
      await refreshSkills();
      pushToast('info', `Removed /${skill.name}.`);
      onBack();
    } catch (e) {
      pushToast('error', `Could not remove /${skill.name}: ${(e as Error).message}`);
      setRemoving(false);
    }
  };

  const from = originWords(skill.origin);
  return (
    <div ref={top} data-skill-page={skill.id}>
      <button type="button" className="text-sm text-ink-soft transition-colors duration-(--dur-fast) hover:text-ink" onClick={onBack}>‹ Installed</button>
      <div className="mt-3 flex min-w-0 flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-mono text-lg font-semibold">/{skill.name}</h3>
          <p className="mt-(--q-tight) text-sm text-ink-soft">{skill.description}</p>
          <div className="mt-(--q-inline) flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-faint">
            {level && <LevelWord level={level} badge />}
            {from && <span>{from}</span>}
            {!from && !copy && <span>Built in</span>}
            {repo && <span>From {repo}</span>}
            {copy?.blocked && <span className="text-danger-text">Stopped by Nekko: {copy.blocked}</span>}
            {skill.kind === 'goal' && <span>Runs as a background agent</span>}
            {!!skill.tools?.length && <span>Uses {skill.tools.join(', ')}</span>}
          </div>
          {skill.origin && <p className="mt-(--q-tight) truncate text-xs text-ink-faint" title={skill.origin.dir}>Folder: <span className="font-mono select-text">{skill.origin.dir}</span></p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {copy?.plugin && <SkillSwitch name={skill.name} copy={copy} />}
          {copy && <button type="button" className="btn btn-ghost text-danger-text" disabled={removing} onClick={() => void remove()}>Remove</button>}
          <button type="button" className="btn btn-primary gap-2" disabled={!usable} title={usable ? undefined : 'Turn it on to use it'} onClick={() => attachSkillToChat(skill)}><SendIcon className="h-4 w-4" />{tx('Use in chat')}</button>
        </div>
      </div>
      <div className="mt-5 flex h-[440px] flex-col overflow-hidden rounded-xl bg-surface shadow-(--shadow-md)" data-skill-workflow>
        <WorkflowExplainer workflow={skill.workflow} />
      </div>
    </div>
  );
}
