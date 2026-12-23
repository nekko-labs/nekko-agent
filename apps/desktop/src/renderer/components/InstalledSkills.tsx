import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SKILLS, lostSkills, normalizeInstallTarget, type LostSkill, type SkillDef, type SkillOrigin } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { SearchIcon, SendIcon } from '../icons.js';
import { useStore } from '../store.js';
import { LevelWord } from './PluginWords.js';
import { Group, Row } from './primitives/index.js';
import { WorkflowExplainer } from './SkillWorkflow.js';

/*
 * Plugins › Skills › Installed (#5461): the skills agents can use now, by where
 * they came from. A row opens the skill's page in place of the list.
 */

const ORIGIN_TOOL_LABEL: Record<SkillOrigin['tool'], string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agents: '.agents',
  'claude-plugin': 'Claude Code plugin',
  'nekko-plugin': 'Nekko plugins',
};

/** Built-in skills shown before "Show all". */
const BUILT_IN_SHOWN = 5;

/** Where a skill came from, in words, or nothing for a built-in or added one. */
function originWords(origin?: SkillOrigin): string | undefined {
  if (!origin) return undefined;
  return origin.tool === 'nekko-plugin' ? `From ${origin.pluginName ?? origin.plugin}` : `${ORIGIN_TOOL_LABEL[origin.tool]} · ${origin.scope}`;
}

export function InstalledSkills() {
  const { defs, records } = useStore(useShallow((s) => ({ defs: s.installedSkillDefs, records: s.installedSkills })));
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [allBuiltIn, setAllBuiltIn] = useState(false);

  /** The level of the copy Nekko runs. Copies from before levels were kept say none. */
  const levels = useMemo(
    () => new Map(records.filter((r) => normalizeInstallTarget(r.target) === 'nekko-agent').map((r) => [r.skillId, r.level])),
    [records],
  );
  const groups = useMemo(() => {
    // A built-in skill wins over another of the same name, as in the composer's / menu.
    const names = new Set(SKILLS.map((s) => s.name));
    const others = defs.filter((s) => !names.has(s.name));
    return {
      added: others.filter((s) => !s.origin),
      plugins: others.filter((s) => s.origin?.tool === 'nekko-plugin'),
      apps: others.filter((s) => s.origin && s.origin.tool !== 'nekko-plugin'),
    };
  }, [defs]);

  const q = query.trim().toLowerCase();
  const match = (list: SkillDef[]) => (q ? list.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q)) : list);
  const added = match(groups.added);
  const plugins = match(groups.plugins);
  const builtIn = match(SKILLS);
  const apps = match(groups.apps);
  const builtInShown = q || allBuiltIn ? builtIn : builtIn.slice(0, BUILT_IN_SHOWN);

  const open = openId ? [...SKILLS, ...defs].find((s) => s.id === openId) : undefined;
  if (open) {
    return <InstalledSkillPage key={open.id} skill={open} level={levels.get(open.id)} added={!open.origin && levels.has(open.id)} onBack={() => setOpenId(null)} />;
  }

  const lost = lostSkills(records).filter((l) => !q || l.name.toLowerCase().includes(q));
  const row = (s: SkillDef, meta?: React.ReactNode) => (
    <Row key={s.id} stacked data-skill-row={s.id} title={`/${s.name}`} titleClassName="font-mono" detail={s.description} meta={meta} onClick={() => setOpenId(s.id)} />
  );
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
            <div className="-mx-3">{added.map((s) => { const level = levels.get(s.id); return row(s, level && <LevelWord level={level} />); })}</div>
          </Group>
        )}
        {plugins.length > 0 && (
          <Group title="From your plugins" meta={plugins.length} data-skill-group="plugins">
            <div className="-mx-3">{plugins.map((s) => row(s, originWords(s.origin)))}</div>
          </Group>
        )}
        {builtIn.length > 0 && (
          <Group title="Built in" meta={builtIn.length} data-skill-group="built-in">
            <div className="-mx-3">{builtInShown.map((s) => row(s))}</div>
            {builtInShown.length < builtIn.length && (
              <button type="button" className="btn btn-ghost mt-1 -ml-3 text-xs" onClick={() => setAllBuiltIn(true)}>Show all {builtIn.length}</button>
            )}
          </Group>
        )}
        {apps.length > 0 && (
          <Group title="From other apps" meta="Read from their folders. Nekko never edits them." data-skill-group="apps">
            <div className="-mx-3">{apps.map((s) => row(s, originWords(s.origin)))}</div>
          </Group>
        )}
        {q && lost.length + added.length + plugins.length + builtIn.length + apps.length === 0 && (
          <p className="text-xs text-ink-faint">No installed skill matches “{query.trim()}”.</p>
        )}
      </div>
    </div>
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

/** One installed skill: what it does, how it runs, and Use in chat. Escape goes back, as the link does. */
function InstalledSkillPage({ skill, level, added, onBack }: { skill: SkillDef; level?: 'mod' | 'full'; added: boolean; onBack: () => void }) {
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
            {!from && !added && <span>Built in</span>}
            {skill.kind === 'goal' && <span>Runs as a background agent</span>}
            {!!skill.tools?.length && <span>Uses {skill.tools.join(', ')}</span>}
          </div>
          {skill.origin && <p className="mt-(--q-tight) truncate text-xs text-ink-faint" title={skill.origin.dir}>Folder: <span className="font-mono select-text">{skill.origin.dir}</span></p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {added && <button type="button" className="btn btn-ghost text-danger-text" disabled={removing} onClick={() => void remove()}>Remove</button>}
          <button type="button" className="btn btn-primary gap-2" onClick={() => attachSkillToChat(skill)}><SendIcon className="h-4 w-4" />Use in chat</button>
        </div>
      </div>
      <div className="mt-5 flex h-[440px] flex-col overflow-hidden rounded-xl bg-surface shadow-(--shadow-md)" data-skill-workflow>
        <WorkflowExplainer workflow={skill.workflow} />
      </div>
    </div>
  );
}
