import React, { useEffect, useState, type ReactNode } from 'react';
import { ORCHESTRATION_CHOICES, matchSkills, savedModeSummary, type ChatMemory, type OrchestrationStrategy, type SavedMode, type Session } from '@nekko-agent/shared';
import { BrainCircuitIcon } from '../../gentleface-icons.js';
import { ChatIcon, CloseIcon, CubeIcon, DialIcon, DocTextIcon, FolderIcon, GlobeIcon, GlobeOffIcon, PlugIcon, PlusIcon, RouteIcon, SparkleIcon, StarIcon, TrashIcon, WorktreeIcon, WrenchIcon } from '../../icons.js';
import { loadSkillUsage, quickPicks } from '../../skillUsage.js';
import { useStore } from '../../store.js';
import { tx } from '../../texts.js';
import { OrchestrationGuide } from '../OrchestrationGuide.js';
import { SearchablePicker } from '../SearchablePicker.js';
import type { modePanelActions } from '../ModePanel.js';
import { Explained, GoRow, IconButton, SwitchRow, Tiles } from './parts.js';

export type Actions = ReturnType<typeof modePanelActions>;
const WORKTREE_DOCS = 'https://git-scm.com/docs/git-worktree';

/** A link out of an explanation, in the person's own browser. */
export function DocsLink({ href, children, ...data }: { href: string; children: ReactNode; [data: `data-${string}`]: string }) {
  return <a href={href} {...data} onClick={(e) => { e.preventDefault(); void window.nekko.openPath(href); }}>{children}</a>;
}

/** Every saved configuration: use one, star it for new chats, delete it, or save this chat's settings as another. */
export function SavedPanel({ modes, current, defaultId, glyph, changed, naming, setNaming, actions }: {
  modes: SavedMode[]; current?: string; defaultId?: string; glyph: (m: SavedMode) => ReactNode; changed: boolean;
  naming: boolean; setNaming: (on: boolean) => void; actions: Actions;
}) {
  const [name, setName] = useState('');
  const [forNew, setForNew] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const done = () => { setNaming(false); setName(''); setForNew(false); };
  return <>
    <div role="radiogroup" aria-label={tx('Saved configurations')} data-mode-rail-list>
      {modes.map((m) => {
        const star = m.id === defaultId;
        return <div key={m.id} className="cfg-row cfg-saved" data-saved-mode={m.id} data-on={current === m.id || undefined}>
          {deleting === m.id ? <ConfirmDelete name={m.name} onDelete={() => { void actions.deleteMode(m.id); setDeleting(null); }} onCancel={() => setDeleting(null)} /> : <>
            <button type="button" role="radio" aria-checked={current === m.id} className="cfg-hit" title={`${m.name}: ${savedModeSummary(m.options) || 'local'}`} onClick={() => void actions.applyMode(m)}>
              <span className="cfg-ic" data-icon-hover>{glyph(m)}</span><span className="cfg-t">{m.name}</span></button>
            <IconButton className="is-quiet" label={tx('Delete {name}', { name: m.name })} title={tx('Delete configuration')} onClick={() => setDeleting(m.id)} data-delete-mode><TrashIcon aria-hidden="true" /></IconButton>
            <IconButton className={star ? 'is-on' : ''} aria-pressed={star} label={star ? tx('{name} is the default for new chats', { name: m.name }) : tx('Use {name} for new chats', { name: m.name })} title={star ? tx('Default for new chats (click to clear)') : tx('Use for new chats')} onClick={() => void actions.toggleDefault(m.id)}><StarIcon filled={star} aria-hidden="true" /></IconButton>
          </>}
        </div>;
      })}
    </div>
    {naming ? <form className="cfg-form" data-name-mode onSubmit={(e) => { e.preventDefault(); void actions.saveMode(name, forNew); done(); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); done(); } }}>
      <input className="quiet-field" autoFocus placeholder={tx('Name this configuration')} maxLength={32} value={name} aria-label={tx('Configuration name')} onChange={(e) => setName(e.target.value)} />
      <label><input type="checkbox" checked={forNew} onChange={(e) => setForNew(e.target.checked)} /> {tx('Use for new chats')}</label>
      <span><button type="submit" className="cfg-b text-accent">{tx('Save')}</button><button type="button" className="cfg-b" onClick={done}>{tx('Cancel')}</button></span>
    </form>
      : <div className="cfg-foot"><button type="button" className="cfg-b" data-new-mode onClick={() => setNaming(true)}><PlusIcon aria-hidden="true" />{changed ? tx('Save these as new') : tx('New configuration')}</button></div>}
  </>;
}

function ConfirmDelete({ name, onDelete, onCancel }: { name: string; onDelete: () => void; onCancel: () => void }) {
  const question = tx('Delete {name}?', { name });
  return <div className="cfg-ask" role="alertdialog" aria-label={question} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
    <p>{question}</p><span><button type="button" autoFocus className="cfg-b" onClick={onCancel}>{tx('Cancel')}</button><button type="button" className="cfg-b text-danger-text" data-cfg-confirm onClick={onDelete}>{tx('Delete')}</button></span></div>;
}

/** Where edits land, what is remembered, and what every message carries. */
export function WorkspacePane({ session, sandbox, worktree, memory, skills, prompts, sub, actions, onSandboxSetup, onSub }: {
  session: Session; sandbox: boolean; worktree: boolean; memory: ChatMemory; skills: number; prompts: number; sub: string | null; actions: Actions; onSandboxSetup: () => void; onSub: (s: 'skills' | 'prompts') => void;
}) {
  return <>
    {sandbox ? <>
      <p className="cfg-note">{tx('A sandbox works on its own copy, without memory or saved prompts.')}</p>
      <GoRow icon={<CubeIcon />} label={tx('Sandbox setup')} open={false} onOpen={onSandboxSetup} data-sandbox-setup="" />
    </> : <>
      <SwitchRow icon={<WorktreeIcon />} label={tx('Use worktrees')} on={worktree} onToggle={() => void actions.setExecution(worktree ? 'unified' : 'worktree')} sub={worktree ? tx('Your branch stays clean') : tx('Edits go to your own branch')} data-worktrees=""
        info={<><p>{tx('Edits land in a separate Git checkout, so your own branch stays clean until you merge.')}</p><p><DocsLink href={WORKTREE_DOCS} data-worktree-docs="">{tx("What's a worktree?")}</DocsLink></p></>} />
      <Explained icon={<BrainCircuitIcon />} label={tx('Memory|what agents remember')} info={<>
        <p><b>{tx('Everything')}</b> {tx("Your global notes and the notes for this chat's folders.")}</p><p><b>{tx('Project')}</b> {tx("Only the notes for this chat's folders.")}</p><p><b>{tx('Off')}</b> {tx('No memory notes in this chat.')}</p></>} />
      {session.incognito ? <p className="cfg-note is-in">{tx('Off while incognito.')}</p>
        : <Tiles<ChatMemory> label={tx('Memory|what agents remember')} value={memory} onPick={(m) => void actions.setMemory(m)} options={[
          { id: 'all', label: tx('Everything'), icon: <BrainCircuitIcon />, data: { 'data-memory': 'all' } }, { id: 'project', label: tx('Project'), icon: <FolderIcon />, data: { 'data-memory': 'project' } }, { id: 'off', label: tx('Off'), icon: <CloseIcon />, data: { 'data-memory': 'off' } }]} />}
    </>}
    <p className="cfg-lab is-gap">{tx('Run with every message')}</p>
    <GoRow icon={<SparkleIcon />} label={tx('Skills')} meta={skills ? tx('{n} added', { n: skills }) : tx('None')} changed={!!skills} open={sub === 'skills'} onOpen={() => onSub('skills')} data-mode-fly="skills" />
    {!sandbox && <GoRow icon={<DocTextIcon />} label={tx('Saved prompt')} meta={prompts ? tx('{n} added', { n: prompts }) : tx('None')} changed={!!prompts} open={sub === 'prompts'} onOpen={() => onSub('prompts')} data-mode-fly="prompts" />}
  </>;
}

/** What the agent can read, reach and use. */
export function AccessPane({ session, sandbox, isCloudModel, tools, apps, sub, actions, onSub }: {
  session: Session; sandbox: boolean; isCloudModel: boolean; tools: { on: number; total: number }; apps: { on: number; total: number }; sub: string | null; actions: Actions; onSub: (s: 'tools' | 'apps') => void;
}) {
  // Unset is on. Incognito and Sandbox switch it off here without touching the chat's own choice.
  const readOthers = session.readOtherChats !== false;
  const lock = sandbox ? tx('Off in a sandbox') : session.incognito ? tx('Off while incognito') : undefined;
  const offline = !!session.offline;
  return <>
    <SwitchRow icon={<ChatIcon />} label={tx('Read other chats')} on={readOthers && !lock} disabled={!!lock} sub={lock} onToggle={() => void actions.setReadOtherChats(!readOthers)} data-read-other-chats=""
      info={<><p>{tx('The agent can search and read your other saved chats on this computer, for what you discussed or decided before. It never reads incognito chats.')}</p>{session.incognito && <p>{tx('Your choice comes back when incognito is off.')}</p>}</>} />
    <SwitchRow icon={offline ? <GlobeOffIcon /> : <GlobeIcon />} label={tx('Internet access')} on={!offline} disabled={isCloudModel && !offline} onToggle={() => void actions.toggle('offline')} data-internet-access=""
      sub={offline ? tx('Web tools and apps are off') : isCloudModel ? tx('A cloud model needs it') : undefined}
      info={<><p>{tx('Web tools and apps can reach the internet.')}</p><p>{tx('Off turns those tools off. Commands the agent runs in the terminal can still go online. A cloud model always needs the internet.')}</p></>} />
    <div className="cfg-space" />
    <GoRow icon={<WrenchIcon />} label={tx('Tools')} meta={tx('{on} of {total} on', tools)} changed={tools.on < tools.total} open={!!sub?.startsWith('tool')} onOpen={() => onSub('tools')} data-mode-fly="tools" />
    <GoRow icon={<PlugIcon />} label={tx('Apps')} meta={sandbox ? tx('Off in a sandbox') : offline ? tx('Off while offline') : apps.total ? tx('{on} of {total} on', apps) : tx('None')} changed={!sandbox && !offline && apps.on < apps.total} open={!!sub?.startsWith('app')} onOpen={() => onSub('apps')} data-mode-fly="apps" />
  </>;
}

/** How the work is shared out, and how tools reach the model. */
export function ApproachPane({ strategy, lock, actions, children }: { strategy: OrchestrationStrategy; lock: string | null; actions: Actions; children: ReactNode }) {
  return <>
    <Explained icon={<RouteIcon />} label={tx('Orchestration')} info={<OrchestrationGuide />} />
    {lock ? <p className="cfg-note is-in" data-orchestration-lock>{lock}</p>
      : <Tiles<OrchestrationStrategy> label={tx('Orchestration')} layout="list" value={strategy} onPick={(id) => void actions.setOrchestrationMode(id)}
        options={ORCHESTRATION_CHOICES.map(({ id, label }) => ({ id, label: tx(label), icon: id === 'solo' ? <CloseIcon /> : id === 'balanced' ? <DialIcon /> : <RouteIcon />, data: { 'data-orchestration': id } }))} />}
    <div className="cfg-space" />
    {children}
  </>;
}

export function SkillsPanel({ chosen, actions, onLeave }: { chosen: string[]; actions: Actions; onLeave: () => void }) {
  const installed = useStore((s) => s.installedSkillDefs);
  const sessions = useStore((s) => s.sessions);
  const [usage, setUsage] = useState<Map<string, number>>(new Map());
  // What is installed now, not what was loaded at startup.
  useEffect(() => { void useStore.getState().refreshSkills?.(); }, []);
  useEffect(() => {
    let live = true;
    void loadSkillUsage(sessions ?? []).then((u) => { if (live) setUsage(u); });
    return () => { live = false; };
  }, [sessions]);
  // Built-in skills (plan, review, ...) are not in the installed list: the composer's own list adds them.
  const items = matchSkills('', installed ?? []).filter((k) => k.kind !== 'goal').map((k) => ({ id: k.name, name: k.name, description: k.description }));
  return <SearchablePicker label={tx('Skills')} noun="skill" prefix="/" items={items} selectedIds={chosen} quickIds={quickPicks(items.map((k) => k.id), usage, new Set(chosen))}
    note={tx("Saved skills go into this chat's system prompt, so every message has them. Skills you attach to a prompt still go with that message only.")}
    onAdd={(name) => void actions.setApproachSkill(name, true)} onRemove={(name) => void actions.setApproachSkill(name, false)}
    onManage={() => { onLeave(); useStore.getState().openSkillsPage('library'); }} manageLabel={tx('Open Skills')} emptyText={tx('No saved skills yet. Install or save one on the Skills page.')} />;
}

export function PromptsPanel({ chosen, actions, onLeave }: { chosen: string[]; actions: Actions; onLeave: () => void }) {
  const prompts = useStore((s) => s.settings?.prompts);
  const items = (prompts ?? []).map((p) => ({ id: p.id, name: p.name, description: p.body.replace(/\s+/g, ' ').trim() }));
  return <SearchablePicker label={tx('Saved prompts')} noun="prompt" items={items} selectedIds={chosen}
    note={tx("Saved prompts add their text to this chat's system prompt, in the order you add them.")}
    onAdd={(id) => void actions.setSavedPrompt(id, true)} onRemove={(id) => void actions.setSavedPrompt(id, false)}
    onManage={() => { onLeave(); useStore.getState().openSkillsPage('prompts'); }} manageLabel={tx('Open saved prompts')} emptyText={tx('No saved prompts yet. Save one from the composer, or open saved prompts.')} />;
}
