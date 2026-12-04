import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ProjectIconPublishTarget, WorkspaceFolder, WorkspaceIcon } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { useProjectIcon } from '../useProjectIcon.js';
import { usePersonalProjectIcon } from '../usePersonalProjectIcon.js';
import { chooseProjectIcon } from '../projectIconPicker.js';
import { ProjectIconPublish } from './ProjectIconPublish.js';
import { FIRST_ICON_FILES, projectIconPrompt, projectInitial, projectSeed, type ProjectMatch } from '../projectOfChat.js';
import { CHAT_GROUP_COLORS } from '../views/chatGroups.js';
import { SHOW_DELAY, TipBubble, markTipClosed, tipIsWarm } from './HoverTip.js';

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

type GlyphProject = ProjectMatch['project'];

export function ProjectGlyph({ project, size = 14 }: { project: GlyphProject; size?: number }) {
  const repoIcon = useProjectIcon(project.id);
  const personal = usePersonalProjectIcon(project.projectKey, project.id);
  return <Glyph project={project} size={size} repoIcon={repoIcon} personalUrl={personal.dataUrl} />;
}

function Glyph({ project, size, repoIcon, personalUrl }: { project: GlyphProject; size: number; repoIcon: WorkspaceIcon | null; personalUrl?: string | null }) {
  const radius = Math.max(3, Math.round(size * 0.3));
  const [failedPersonal, setFailedPersonal] = useState<string>();
  const [failedRepo, setFailedRepo] = useState<string>();
  const personal = personalUrl && personalUrl !== failedPersonal && /^data:image\/png;base64,/.test(personalUrl);
  const repo = repoIcon && repoIcon.dataUrl !== failedRepo && /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,/.test(repoIcon.dataUrl);
  const src = personal ? personalUrl : repo ? repoIcon.dataUrl : null;
  if (src) {
    return <img key={src} src={src} onError={() => (personal ? setFailedPersonal : setFailedRepo)(src)} alt="" width={size} height={size} className="shrink-0 object-contain" style={{ borderRadius: radius }} data-project-icon={personal ? 'personal' : repoIcon?.file} draggable={false} />;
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

function PersonalIconActions({ personal, publishTarget, onPublished }: { personal: ReturnType<typeof usePersonalProjectIcon>; publishTarget?: ProjectIconPublishTarget | null; onPublished?: () => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const mounted = useRef(false);
  const choose = useRef<HTMLButtonElement>(null);
  const reset = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function change(pick: boolean) {
    if (pending.current) return;
    pending.current = true;
    setWorking(true);
    setError(undefined);
    try {
      const png = pick ? await chooseProjectIcon() : null;
      // Cancel is not reset. A picker left open during an account/project
      // switch (or after the row disappears) cannot apply its selection.
      if (!mounted.current || (pick && png === null)) return;
      if (!pick && document.activeElement === reset.current) choose.current?.focus();
      await personal.setIcon(png);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Could not save the personal icon. Try again.');
    } finally {
      pending.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  if (!personal.canEdit) return <p className="text-ink-faint">{personal.signedIn
    ? 'A project identity is needed to choose a personal icon.'
    : 'Sign in to Nekko Cloud to choose a personal icon.'}</p>;

  const request = personal.dataUrl && personal.projectKey && personal.accountId && publishTarget
    ? { target: publishTarget, projectKey: personal.projectKey, accountId: personal.accountId } : null;
  return <>
    <div className="flex flex-wrap gap-2">
      <button ref={choose} type="button" className="btn btn-outline" aria-disabled={working} onClick={() => void change(true)}>Choose PNG…</button>
      {personal.dataUrl && <button ref={reset} type="button" className="btn btn-outline" aria-disabled={working} onClick={() => void change(false)}>Reset to default</button>}
    </div>
    {working && <p className="text-ink-soft" role="status">Preparing personal icon…</p>}
    {error && <p className="text-[var(--danger-text)]" role="alert">{error}</p>}
    <ProjectIconPublish request={request} onPublished={onPublished} />
  </>;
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

export function ProjectAvatar({ match, size = 14, publishTarget, onPublished }: { match: ProjectMatch; size?: number; publishTarget?: ProjectIconPublishTarget | null; onPublished?: () => void }) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restoringFocus = useRef(false);
  const keyboardEntry = useRef(false);
  const [mode, setMode] = useState<'preview' | 'pinned' | null>(null);
  const open = mode !== null;
  const savedIcon = useProjectIcon(match.checkoutIcon === undefined ? match.project.id : undefined);
  const repoIcon = match.checkoutIcon === undefined ? savedIcon : match.checkoutIcon;
  const personal = usePersonalProjectIcon(match.project.projectKey, match.canStart === false ? undefined : match.project.id);

  const cancelTimer = () => clearTimeout(timer.current);
  const hide = useCallback((restore = false) => {
    clearTimeout(timer.current);
    keyboardEntry.current = false;
    setMode(null);
    markTipClosed();
    if (restore) {
      restoringFocus.current = true;
      anchor.current?.focus();
      restoringFocus.current = false;
    }
  }, []);
  const leave = () => {
    cancelTimer();
    if (mode !== 'pinned') timer.current = setTimeout(() => {
      if (!content.current?.contains(document.activeElement)) hide();
    }, 200);
  };
  const show = (delay: number) => {
    cancelTimer();
    if (!open) timer.current = setTimeout(() => setMode((current) => current ?? 'preview'), tipIsWarm() ? 0 : delay);
  };
  const inside = useCallback((target: EventTarget | null) => target instanceof Node &&
    (anchor.current?.contains(target) || content.current?.contains(target)), []);
  const actions = () => [...(content.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]') ?? [])];
  const enter = () => (actions()[0] ?? content.current)?.focus();

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (mode === 'pinned' && keyboardEntry.current) {
      keyboardEntry.current = false;
      // The portalled bubble is initially hidden until its placement commits.
      const focus = setTimeout(enter, 0);
      return () => clearTimeout(focus);
    }
  }, [mode]);
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const restore = !!inside(document.activeElement);
      if (restore || mode === 'pinned') {
        event.preventDefault();
        event.stopPropagation();
      }
      hide(restore);
    };
    const outside = (event: PointerEvent) => { if (!inside(event.target)) hide(); };
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open, mode, hide, inside]);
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
      aria-haspopup="dialog"
      aria-controls={open ? id : undefined}
      aria-expanded={open}
      data-project-avatar={match.project.id}
      onPointerEnter={() => show(SHOW_DELAY)}
      onPointerLeave={leave}
      onFocus={(e) => { if (!restoringFocus.current && e.currentTarget.matches(':focus-visible')) show(0); }}
      onBlur={(e) => { if (!inside(e.relatedTarget)) leave(); }}
      onClick={(e) => {
        e.stopPropagation();
        cancelTimer();
        if (mode === 'pinned') hide();
        else { keyboardEntry.current = e.detail === 0 && anchor.current === document.activeElement; setMode('pinned'); }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!e.repeat) {
            cancelTimer();
            if (mode === 'pinned') hide();
            else { keyboardEntry.current = true; setMode('pinned'); }
          }
        } else if (e.key === 'Tab' && !e.shiftKey && open) {
          e.preventDefault();
          setMode('pinned');
          enter();
        }
        e.stopPropagation();
      }}
    >
      <Glyph project={match.project} size={size} repoIcon={repoIcon} personalUrl={personal.dataUrl} />
    </button>
    {open && (
      <TipBubble id={id} anchor={box} side="right" className="hover-tip-rich" interactive role="dialog" label={`Project ${match.project.name}`}
        onPointerEnter={cancelTimer} onPointerLeave={leave}>
        <div ref={content} tabIndex={-1} className="flex max-w-[300px] flex-col gap-2 text-left text-xs leading-4" data-project-tip
          onClick={(e) => e.stopPropagation()} onPointerDown={() => { cancelTimer(); setMode('pinned'); }}
          onFocus={() => { cancelTimer(); setMode('pinned'); }}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              const buttons = actions();
              const boundary = e.shiftKey ? buttons[0] : buttons.at(-1);
              if (e.target === boundary || (!buttons.length && e.target === content.current)) {
                if (e.shiftKey) e.preventDefault();
                hide(true);
              }
            }
            e.stopPropagation();
          }}>
          <div className="flex items-center gap-2">
            <Glyph project={match.project} size={20} repoIcon={repoIcon} personalUrl={personal.dataUrl} />
            <span className="min-w-0 truncate font-medium text-ink" dir="auto">{match.project.name}</span>
          </div>
          <p className="text-ink-soft">{match.how}.{match.project.repo && !match.how.includes(match.project.repo.fullName) ? ` Repo: ${match.project.repo.fullName}.` : ''}</p>
          <p className="text-ink-faint">
            {personal.dataUrl && 'Your personal icon. '}
            {repoIcon ? <>Repository icon: <code className="font-mono">{repoIcon.file}</code>.</> : 'No icon in the repository.'}
          </p>
          <PersonalIconActions key={JSON.stringify([personal.accountId, personal.projectKey, match.project.id])} personal={personal} publishTarget={publishTarget} onPublished={onPublished} />
          {match.canStart !== false && <button type="button" className="btn btn-outline self-start" data-project-icon-prompt onClick={() => { hide(); void startProjectIconChat(match.project); }}>
            {repoIcon ? 'Create a prompt to change it' : 'Create a prompt to add one'}
          </button>}
        </div>
      </TipBubble>
    )}
  </>;
}
