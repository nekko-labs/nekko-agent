import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { WorkspaceFolder, WorkspaceIcon } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { useProjectIcon } from '../useProjectIcon.js';
import { FIRST_ICON_FILES, projectIconPrompt, projectInitial, projectSeed, type ProjectMatch } from '../projectOfChat.js';
import { CHAT_GROUP_COLORS } from '../views/chatGroups.js';
import { SHOW_DELAY, TipBubble, markTipClosed, tipIsWarm } from './HoverTip.js';

/**
 * The tiny avatar before an agent row's title: the project's own icon from its
 * repo, or, when the repo has none, an abstract pattern in one of the zone
 * colours with the project's first letter. Both are stable per project, so the
 * same project reads the same everywhere.
 *
 * Hovering explains which project was detected and why, and that the icon
 * comes from the repo; the button there starts a chat in that project with a
 * prompt to add or change the icon. Spec: spec/agents/project-avatars-on-agent-rows.md.
 */

/** Four quiet shapes over the tint, picked by the project's name. */
function Pattern({ kind, color }: { kind: number; color: string }) {
  const soft = { fill: color, opacity: 0.32 };
  switch (kind) {
    case 0: return <circle cx="16" cy="0" r="10" style={soft} />;
    case 1: return <path d="M0 16 L16 0 L16 16 Z" style={soft} />;
    case 2: return <><circle cx="0" cy="16" r="11" style={{ ...soft, opacity: 0.18 }} /><circle cx="0" cy="16" r="6" style={soft} /></>;
    default: return <><rect x="-4" y="10" width="24" height="3" transform="rotate(-35 8 8)" style={soft} /><rect x="-4" y="3" width="24" height="3" transform="rotate(-35 8 8)" style={{ ...soft, opacity: 0.18 }} /></>;
  }
}

export function ProjectGlyph({ project, size = 14, checkoutIcon }: { project: Pick<WorkspaceFolder, 'id' | 'name'>; size?: number; checkoutIcon?: WorkspaceIcon | null }) {
  const savedIcon = useProjectIcon(checkoutIcon === undefined ? project.id : undefined);
  const icon = checkoutIcon === undefined ? savedIcon : checkoutIcon;
  const radius = Math.max(3, Math.round(size * 0.3));
  if (icon) {
    return <img src={icon.dataUrl} alt="" width={size} height={size} className="shrink-0 object-contain" style={{ borderRadius: radius }} data-project-icon={icon.file} draggable={false} />;
  }
  const seed = projectSeed(project.name);
  const color = `var(${CHAT_GROUP_COLORS[seed % CHAT_GROUP_COLORS.length].token})`;
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} className="shrink-0" style={{ borderRadius: radius, background: `color-mix(in srgb, ${color} 16%, transparent)` }} data-project-pattern={(seed >> 3) % 4}>
      <Pattern kind={(seed >> 3) % 4} color={color} />
      <text x="8" y="8" dy="0.36em" textAnchor="middle" fontSize="9.5" fontWeight="700" style={{ fill: color, fontFamily: 'inherit' }}>{projectInitial(project.name)}</text>
    </svg>
  );
}

function ProjectTip({ match, onStart }: { match: ProjectMatch; onStart: () => void }) {
  const savedIcon = useProjectIcon(match.checkoutIcon === undefined ? match.project.id : undefined);
  const icon = match.checkoutIcon === undefined ? savedIcon : match.checkoutIcon;
  return (
    <div className="flex max-w-[300px] flex-col gap-2 text-left text-xs leading-4" data-project-tip>
      <div className="flex items-center gap-2">
        <ProjectGlyph project={match.project} size={20} checkoutIcon={match.checkoutIcon} />
        <span className="min-w-0 truncate font-medium text-ink" dir="auto">{match.project.name}</span>
      </div>
      <p className="text-ink-soft">{match.how}.{match.project.repo && !match.how.includes(match.project.repo.fullName) ? ` Repo: ${match.project.repo.fullName}.` : ''}</p>
      <p className="text-ink-faint">
        {icon
          ? <>The icon is <code className="font-mono">{icon.file}</code> in the project's repo. To change it, update that file.</>
          : <>No icon in the project's repo yet, so it gets a pattern and its first letter. The avatar is pulled from the repo: add an icon there (such as <code className="font-mono">{FIRST_ICON_FILES[0]}</code>) to change it.</>}
      </p>
      {match.canStart !== false && <button type="button" className="btn btn-outline self-start" data-project-icon-prompt onClick={(e) => { e.stopPropagation(); onStart(); }}>
        {icon ? 'Create a prompt to change it' : 'Create a prompt to add one'}
      </button>}
    </div>
  );
}

/** Start a chat in the project with the icon prompt in its composer, unsent. */
export async function startProjectIconChat(project: Pick<WorkspaceFolder, 'id' | 'name'>): Promise<void> {
  const store = useStore.getState();
  const before = store.activeSessionId;
  await store.newChat(project.id);
  const sid = useStore.getState().activeSessionId;
  if (!sid || sid === before) return; // provider setup came first; nothing to fill
  useStore.setState({ composerInbox: { sessionId: sid, text: projectIconPrompt(project, FIRST_ICON_FILES), run: false } });
}

export function ProjectAvatar({ match, size = 14 }: { match: ProjectMatch; size?: number }) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const hide = useCallback(() => { clearTimeout(timer.current); setOpen((was) => { if (was) markTipClosed(); return false; }); }, []);
  const leave = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(hide, 200); }, [hide]);
  const show = useCallback((delay: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), tipIsWarm() ? 0 : delay); }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, hide]);
  const box = useCallback(() => {
    const r = anchor.current?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  }, []);
  return <>
    <button
      ref={anchor}
      type="button"
      className="inline-grid shrink-0 place-items-center rounded-sm"
      aria-label={`Project: ${match.project.name}`}
      aria-describedby={open ? id : undefined}
      aria-expanded={open}
      data-project-avatar={match.project.id}
      onPointerEnter={() => show(SHOW_DELAY)}
      onPointerLeave={leave}
      onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) show(0); }}
      onBlur={leave}
      onClick={(e) => { e.stopPropagation(); clearTimeout(timer.current); setOpen((o) => !o); }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <ProjectGlyph project={match.project} size={size} checkoutIcon={match.checkoutIcon} />
    </button>
    {open && (
      <TipBubble id={id} anchor={box} side="right" className="hover-tip-rich" interactive role="dialog" label={`Project ${match.project.name}`}
        onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
        <ProjectTip match={match} onStart={() => { hide(); void startProjectIconChat(match.project); }} />
      </TipBubble>
    )}
  </>;
}
