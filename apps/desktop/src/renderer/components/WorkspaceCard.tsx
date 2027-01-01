import { terminalPresentation, terminalPrUrl } from './terminalActivity.js';
import { ComputerChip, useComputerOf } from './ComputerChip.js';
import { syncedComputer, syncedHomes } from '../syncedComputers.js';
import React, { memo, useMemo, useRef, useState } from 'react';
import type { BlockedReason, SessionLane, SessionSummary, TerminalInfo, WorkspaceFolder } from '@nekko-agent/shared';
import { getSessionWorkspaceIds, guessContextWindow, isCodingRequest, reportedClaudeCodeContext, shortModelName } from '@nekko-agent/shared';
import { useCtxEstimates } from '../ctxEstimates.js';
import { isDraftChat, useStore, type Workspace } from '../store.js';
import { useShown } from '../simpleMode.js';
import { latestReviewReply, useReplyNeedsReview } from '../replyReview.js';
import { allPanes } from '../layout.js';
import { useGitStatus } from '../useGitStatus.js';
import {
  ArchiveIcon, BranchIcon, ChatIcon, CheckIcon, CloseIcon, CodeIcon, CompactIcon, IncognitoIcon, PencilIcon, QuestionIcon, RobotIcon, RocketIcon, SleepIcon, TerminalIcon, TrashIcon,
  WarningIcon, WorktreeIcon,
} from '../icons.js';
import { ARCHIVE_ROW_ATTR, archiveWithExit } from '../archiveExit.js';
import { useCompactionStore } from '../compactionStatus.js';
import { fillTone } from './contextTone.js';
import { SessionPrChip, chatPrs } from './SessionPrChip.js';
import { ProviderMark, providerMarkKind } from './providers/ProviderMark.js';
import { shownReplyAt, statusGroupOf, wakeSourcesOf } from '../views/agentPanelView.js';
import { ChatGroupDot } from './ChatGroupDot.js';
import { cutTitle } from '../views/cutTitle.js';
import { normalizeChatTags, visibleChatTags } from '../views/chatTags.js';
import './chatTags.css';
import { ProjectAvatar } from './ProjectAvatar.js';
import { refreshProjectIcon } from '../useProjectIcon.js';
import { useChatProject } from '../useChatProject.js';
import { isContainer, keptProject, projectOfChat, projectOfTerminal, repositoryBadge, syncedRepository, type ProjectMatch } from '../projectOfChat.js';
import { ProfileMark } from './profiles/ProfileMark.js';
import { profileOfChat, profilesEnabled, profilesOf } from '../profiles.js';

/**
 * One workspace, as a card in the left sidebar.
 *
 * What the agent is running used to be a panel at the foot of the sidebar that
 * described whichever chat was open — one card for all of them, four glances
 * away from the chat it was about. The facts belong to the workspace, so they
 * live on the workspace.
 *
 * The card states them in a fixed order, so the same fact is always in the same
 * place and a column of cards can be read down rather than each one decoded:
 *
 * 1. **Who and how it is.** Status dot, the project's avatar (its repo icon,
 *    or a pattern and its first letter; `ProjectAvatar`), title, when it last
 *    replied.
 * 2. **Whose it is and what is running it.** The chat's profile mark (with
 *    profiles on), the computer, then Which model it is ("Opus 5.5") and how full its
 *    context window is, with where the model comes from ("Claude") as subtext
 *    on the line under it, which the view menu can hide.
 * 3. **Where it works.** The branch (with the worktree glyph when it is a
 *    linked worktree). The project is not repeated: the card already sits
 *    under its project's heading.
 * 4. **What it has spun up.** Sub-agents and windows.
 *
 * What it has shipped sits apart, at the card's bottom right: a chip for its
 * PR, with GitHub's state glyph and hue and `+N` for any others
 * (`SessionPrChip`). It rides the end of whichever line is last, so it never
 * adds a line of its own, and a card cut down to its title still shows it.
 *
 * Colour is load-bearing rather than decorative. Every fact carries the hue of
 * what it *is* (a branch is always the same colour, a limit is the colour of
 * how close to spent it is), so the eye can find the branch without reading.
 * A chat card gets an accent edge and a tinted active state; a terminal
 * workspace deliberately does not, because the chat is the thing this app is
 * about and a sidebar where everything shouts says nothing.
 */

export type AgentStatus = 'working' | 'input' | 'error' | 'done' | 'idle';

/** A board lane as the glyph `StatusIcon` draws: an interrupted turn is an error, any other block needs input. */
export function agentStatusOfLane(lane: SessionLane, blocked?: BlockedReason, activeWatchCount = 0): AgentStatus {
  if (lane === 'working') return 'working';
  if (lane !== 'needs-you') return activeWatchCount > 0 ? 'idle' : 'done';
  return blocked === 'interrupted' ? 'error' : 'input';
}

/**
 * What an agent is doing, as a glyph rather than a dot, so the state reads by
 * shape before colour: a rocket in flight while it works, a question mark when
 * it is waiting on you, a warning when it stopped on an error, a gray check when it
 * has finished, and "Zz" when an armed watch keeps it idle. `undefined` is done.
 */
export function StatusIcon({ status, className = '', circleDone = false }: { status: AgentStatus | 'review' | undefined; className?: string; circleDone?: boolean }) {
  const cls = `h-3 w-3 shrink-0 ${className}`;
  if (status === 'review' || (circleDone && status === 'done')) {
    const review = status === 'review';
    // Informative, not a control: keep these labels out of click reporting.
    const label = review ? 'Needs review' : 'Done';
    return (
      <span className={`inline-grid place-items-center ${cls}`} style={{ color: review ? 'var(--warning)' : 'var(--ink-faint)' }} title={label} role="img" aria-label={label}>
        <svg className="h-3.5 w-3.5" data-status-icon={review ? 'check-circle-dashed' : 'check-circle'} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" pathLength="32" strokeDasharray={review ? '2 2' : undefined} />
          <path d="m5.2 8 1.8 1.8 3.8-3.8" />
        </svg>
      </span>
    );
  }
  if (status === 'working') {
    return (
      <span className={`status-rocket inline-grid place-items-center ${cls}`} title="Working…" role="img" aria-label="Working">
        <RocketIcon className="h-4 w-4" />
      </span>
    );
  }
  if (status === 'input') {
    return (
      // Drawn larger than its slot, like the rocket, so the one state that is
      // waiting on you stands out without pushing the title over.
      <span className={`inline-grid place-items-center ${cls}`} style={{ color: 'var(--attention)' }} title="Needs your input" role="img" aria-label="Needs your input">
        <QuestionIcon className="h-4 w-4" />
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className={`inline-grid place-items-center ${cls}`} style={{ color: 'var(--danger)' }} title="Stopped on an error" role="img" aria-label="Stopped on an error">
        <WarningIcon className="h-3 w-3" />
      </span>
    );
  }
  return (
    <span className={`inline-grid place-items-center text-ink-faint ${cls}`} title={status === 'idle' ? 'Idle · watching' : 'Done'} role="img" aria-label={status === 'idle' ? 'Idle, watching' : 'Done'}>
      {status === 'idle' ? <SleepIcon className="h-3 w-3" /> : <CheckIcon className="h-3 w-3" />}
    </span>
  );
}

/**
 * One fact on a card: a tinted glyph and its value, in the hue of whatever kind
 * of fact it is. Tinted rather than filled, so a card with five of them still
 * reads as one card.
 */
function Fact({
  tone,
  icon,
  children,
  title,
  grow = false,
  shrink = false,
}: {
  tone?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  title?: string;
  /** Whether this fact absorbs the spare width (and truncates) on its line. */
  grow?: boolean;
  /** Whether it may give up width (truncating) when the line runs out. */
  shrink?: boolean;
}) {
  const fluid = grow || shrink;
  return (
    <span
      className={`inline-flex items-center gap-1 ${grow ? 'min-w-0 flex-1' : shrink ? 'min-w-0 shrink' : 'shrink-0'}`}
      style={tone ? { color: tone } : undefined}
      title={title}
    >
      {icon}
      <span className={fluid ? 'min-w-0 truncate' : undefined}>{children}</span>
    </span>
  );
}

/** "4.5k" / "312k" / "1M" for a tight card line. */
function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function timeAgo(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`;
  const years = Math.floor(months / 12);
  return `${years} yr${years === 1 ? '' : 's'} ago`;
}

function WorkspaceCardImpl({
  workspace,
  session,
  terminal,
  status,
  isActive,
  now,
  projects,
  subAgentCount = 0,
  subagentsHidden = false,
  onToggleSubagents,
  showMetadata = true,
  showModel = true,
  showContext = true,
  showPullRequests = true,
  showGit = true,
  showSubagents = true,
  showWindows = true,
  showUpdated = true,
  showComputer = true,
  showProfile = true,
  showComputerIcons = true,
  showProjectAvatar = true,
  zoneTint,
  chatGroupColor,
  chatGroupLabel,
  renaming = false,
  onOpen,
  onClose,
  onRenameStart,
  onRename,
}: {
  /** The open workspace, or null for an active chat with no window open. */
  workspace: Workspace | null;
  /** The chat the workspace is about, when it is about one. */
  session: SessionSummary | null;
  /** The terminal it is about instead, for a workspace opened from a shell. */
  terminal: TerminalInfo | null;
  status: AgentStatus | undefined;
  isActive: boolean;
  now: number;
  projects: WorkspaceFolder[];
  /** How many sub-agents this chat has spawned. */
  subAgentCount?: number;
  /** The sub-agent tree under the card is folded away. */
  subagentsHidden?: boolean;
  /** Fold or unfold that tree; absent, the count is plain text. */
  onToggleSubagents?: () => void;
  /** The lines under the title; off, the card is its title row alone. */
  showMetadata?: boolean;
  showModel?: boolean;
  showContext?: boolean;
  showPullRequests?: boolean;
  showGit?: boolean;
  showSubagents?: boolean;
  showWindows?: boolean;
  showUpdated?: boolean;
  /** The computer a remote agent runs on, on a line under the model. */
  showComputer?: boolean;
  /** The chat's profile mark; off when the panel's group heading already names the profile. */
  showProfile?: boolean;
  /** That computer's icon, when it has one. */
  showComputerIcons?: boolean;
  /** The project's avatar before the title; off where the group heading already names the project. */
  showProjectAvatar?: boolean;
  /** The colour of the zone showing this agent on the board; absent when it is not on the board. */
  zoneTint?: number;
  /** The colour (CSS) of the chat's group, shown as a dot before its title. */
  chatGroupColor?: string;
  /** The dot's accessible name: "Group: name", or "Untitled group (Teal)" for a group with no name. */
  chatGroupLabel?: string;
  /** The chat's title is a text field, being renamed. */
  renaming?: boolean;
  onOpen: () => void;
  onClose: () => void | Promise<void>;
  /** Turn the title into a text field (the pencil); absent, the card has no pencil. */
  onRenameStart?: () => void;
  /** The typed title, or null when the rename was cancelled. */
  onRename?: (title: string | null) => void;
}) {
  const done = !!session && statusGroupOf(session, status) === 'status:done';
  const needsReview = useReplyNeedsReview(session?.id, done ? latestReviewReply(session) : undefined);
  const providers = useStore((s) => s.providers);
  const knownModels = useStore((s) => s.models);
  const mentionedPrs = useStore((s) => (session ? s.prsBySession[session.id] : undefined));
  const liveCtxEstimate = useCtxEstimates((s) => (session ? s[session.id] : undefined));
  const compacting = useCompactionStore((s) => (session ? s.bySession[session.id]?.state === 'running' : false));
  const computer = useComputerOf(session?.id);
  // Another computer's chat synced here through Nekko Cloud names that computer (#3143).
  const allComputers = useStore((s) => s.computers);
  const home = session?.home;
  const syncedHome = useMemo(() => (home && !computer ? syncedComputer(home, allComputers) : null), [home, computer, allComputers]);
  // Once a second computer is connected, or a chat here is another computer's, every chat card
  // names the computer it belongs to, this one included.
  const anyComputer = useStore((s) => s.computers.length > 0 || syncedHomes(s.sessions).length > 0);
  const computersShown = useShown('computers', { computers: anyComputer });
  const remoteProviders = useStore((s) => (computer ? s.computerCatalogs[computer.id]?.providers : undefined));
  const provider = (remoteProviders ?? providers).find((p) => p.id === session?.providerId);

  // The project this row belongs to, worked out from everything the chat records (projectOfChat.ts).
  const parentChat = useStore((s) => (session?.parentSessionId ? s.sessions.find((c) => c.id === session.parentSessionId) : undefined));
  const [projectIconRevision, refreshChatIcon] = React.useReducer((revision: number) => revision + 1, 0);
  const codingChat = isCodingRequest(session?.firstUserText);
  const asked = useChatProject(session && !session.incognito && !computer && !home && !session.sandbox && !session.sandboxRepos?.length && session.workspaceId ? session : undefined, projectIconRevision);
  // Older synced chats can recover an icon from the same source computer.
  const recovered = useStore(s => session?.home && !computer ? syncedRepository(session, s.sessions) : undefined);
  const checkout = asked ?? recovered ?? session?.chatProject ?? null;
  const projectMatch = useMemo<ProjectMatch | null>(() => {
    // A workspace group still owns the chat for dragging and filtering, but
    // a nested checkout isn't redundant with its parent folder's heading.
    if (repositoryBadge(checkout)) {
      if (recovered) return { ...keptProject(recovered, false)!, how: 'Matched a repository from the same computer’s synced chats' };
      if (checkout.nested === false && !codingChat) return null;
      if (!showProjectAvatar && checkout.nested === false) return null;
      return keptProject(checkout, !computer && !home && projects.some((p) => p.id === checkout.workspaceId));
    }
    if (!showProjectAvatar || computer || home) return null;
    if (!session) return projectOfTerminal(terminal, projects);
    if (!codingChat && !session.sandboxRepos?.length && !session.gitStackParent && !Object.keys(session.gitWorktrees ?? {}).length) return null;
    // A saved directory isn't necessarily a repository.
    return projectOfChat(session, projects.filter(p => p.repo && !isContainer(p.name)), parentChat ? [parentChat] : []);
  }, [checkout, recovered, showProjectAvatar, session, terminal, projects, parentChat, computer, home, codingChat]);
  // Only a locally resolved nested checkout can use the chat route. Never
  // substitute the parent folder or an identically named local repo for it.
  const publishTarget = !projectMatch || computer || home ? null
    : asked && asked.nested !== false && session ? { kind: 'chat' as const, id: session.id }
    : (!checkout || checkout.nested === false) && projectMatch.canStart !== false ? { kind: 'workspace' as const, id: projectMatch.project.id }
    : null;
  // The chat's profile, before the computer, once profiles are on.
  const appSettings = useStore((s) => s.settings);
  const chatProfile = useMemo(
    () => (showProfile && session && profilesEnabled(appSettings) ? profileOfChat(profilesOf(appSettings), session.profileId) : null),
    [showProfile, session, appSettings],
  );

  const folders = (session ? getSessionWorkspaceIds(session) : terminal?.workspaceId ? [terminal.workspaceId] : [])
    .map((id) => projects.find((w) => w.id === id))
    .filter((w): w is WorkspaceFolder => !!w);

  // Git follows the workspace's primary folder: a chat grounded in several
  // repos still *works* in one at a time, and a card has room for one branch.
  const git = useGitStatus(session ? `session:${session.id}` : folders[0]?.id);
  const prs = chatPrs(session, git?.pr, mentionedPrs);

  // How full this chat's context window is: the replayed transcript (text,
  // reasoning, tool traffic) against the model's window. That is the limit a
  // long run actually hits, and it is per chat, where a plan's usage limit is
  // per account and has its own Capacity panel.
  const modelInfo = session?.modelId ? knownModels.find((m) => m.id === session.modelId) : undefined;
  // An open chat publishes the composer gauge's own total (see ChatPane), so
  // the two readouts agree; a closed chat falls back to the transcript estimate.
  // A Claude Agent chat reads Claude Code's own figures instead: Nekko's
  // transcript misses Claude Code's system prompt and tools, and never drops
  // when Claude Code compacts. Before its first turn the alias guess stands.
  const reported = reportedClaudeCodeContext(session);
  const ctxUsed = liveCtxEstimate ?? reported?.used ?? session?.transcriptTokens ?? 0;
  const ctxWindow = reported?.window ?? modelInfo?.contextLength ?? guessContextWindow(session?.modelId);
  const ctxPct = ctxWindow > 0 ? (ctxUsed / ctxWindow) * 100 : 0;

  const windows = workspace ? allPanes(workspace.root).length : 0;
  const lastReply = session ? shownReplyAt(session, status) : undefined;
  const terminalView = terminal ? terminalPresentation(terminal) : null;
  const title = session?.title ?? terminalView?.title ?? 'Agent';
  // A title cut from the first message says so, and the hover shows the whole message.
  const cut = session ? cutTitle(title, session.firstUserText) : null;
  const isChat = !!session;
  const draft = !!session && isDraftChat([session], session.id);
  // Claude Code picks the version from the plan: when its `system/init` reports
  // a specific id for the alias we sent ("claude-opus-4-7" against our "opus"),
  // the card says that so a plan chat reads "Opus 4.7" rather than generic "opus".
  const resolvedClaudeCodeModel = session?.claudeCodeContext?.model
    && session.claudeCodeContext.modelId === session.modelId
    ? session.claudeCodeContext.model
    : undefined;
  const model = session
    ? session.chatType === 'image'
      ? `🎨 ${session.imageParams?.modelId ? (session.imageParams.modelId.split('/').pop() as string) : 'No image model yet'}`
      : session.autoModel
      ? 'Fusion'
      : resolvedClaudeCodeModel
        ? shortModelName(resolvedClaudeCodeModel)
        : session.modelId
          ? shortModelName(session.modelId, modelInfo?.name)
          : 'No model yet'
    : terminal
      ? terminal.shell.split(/[\\/]/).pop() || terminal.shell
      : 'Shell';

  // Done is contextual, not just an archived flag: a finished reply with no
  // armed watch has no remaining context pressure. Drafts and parked work keep it.
  const contextShown = showContext && isChat && !session.archivedAt && statusGroupOf(session, status) !== 'status:done';
  const computerShown = showComputer && computersShown && isChat;
  const providerKind = showModel && provider && session?.chatType !== 'image' ? providerMarkKind(provider) : undefined;
  const modelLine = !!chatProfile || computerShown || showModel ||(contextShown && (ctxUsed > 0 || compacting)) || (showPullRequests && !!terminal && !!terminalPrUrl(terminal));
  const spawnLine = (showSubagents && subAgentCount > 0) || (showWindows && windows > 1);
  // The PR chip rides the end of the card's last line: its bottom right.
  const prLine: 'title' | 'model' | 'git' | 'spawn' = !showMetadata
    ? 'title'
    : spawnLine ? 'spawn' : showGit && git ? 'git' : modelLine ? 'model' : 'title';
  // The chat's tags: up to three as quiet `#tag` text, the rest a "+N" that names
  // them on hover. They ride the branch line, at its right end opposite the
  // branch; a card with no branch line gives them a line of their own above its last line.
  const tagChips = showMetadata && session ? visibleChatTags(session.tags, 3) : null;
  const hasTags = !!tagChips && tagChips.shown.length > 0;
  const hiddenTags = hasTags ? normalizeChatTags(session!.tags).slice(tagChips!.shown.length) : [];
  const tagParts = hasTags ? <>
    {tagChips!.shown.map((t) => <span key={t} className="chat-tag-chip" title={`#${t}`}>#{t}</span>)}
    {tagChips!.more > 0 && <span className="chat-tag-more" title={hiddenTags.map((t) => `#${t}`).join(' ')} aria-label={`${tagChips!.more} more: ${hiddenTags.map((t) => `#${t}`).join(' ')}`} data-chat-tags-more>+{tagChips!.more}</span>}
  </> : null;
  const gitLine = showGit && !!git;
  const tagsInline = hasTags && gitLine ? <span className="chat-tags ms-auto shrink justify-end ps-2" data-chat-tags data-chat-tags-inline>{tagParts}</span> : null;
  const tagsLine = hasTags && !gitLine ? (
    <div className="chat-tags pl-3 text-2xs leading-3" data-chat-tags>{tagParts}</div>
  ) : null;
  const prChip = (line: typeof prLine) =>
    showPullRequests && prs.length > 0 && prLine === line ? <span className="ml-auto inline-flex shrink-0 pl-1 text-2xs leading-[15px]"><SessionPrChip prs={prs} /></span> : null;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      /* Selection persists; keyboard focus adds an outline. Status keeps its icon. */
      className={`agent-chip group relative w-full cursor-pointer rounded-xl px-3 py-1 text-left transition-colors duration-150 ${isChat ? 'agent-chip-chat' : isActive ? 'border border-accent/40 bg-accent-soft' : 'border border-line bg-surface hover:bg-surface-2'}`}
      data-agent-active={isActive || undefined}
      data-terminal-row={terminal?.id}
      title={cut?.full ?? title}
      data-zone-tint={zoneTint}
    >
      {zoneTint !== undefined && <span className="agent-chip-zone" style={{ background: `var(--zone-tint-${zoneTint})` }} aria-hidden />}
      <div className="agent-chip-heading flex items-center gap-2">
        {terminal ? <TerminalIcon className="h-3.5 w-3.5 shrink-0" /> : <StatusIcon circleDone status={needsReview ? 'review' : done ? 'done' : status ?? (session ? agentStatusOfLane('idle', undefined, wakeSourcesOf(session)) : 'idle')} />}
        {/* An incognito chat wears the incognito hat in place of its chat or project icon. */}
        {session?.incognito ? <span className="shrink-0 text-ink-faint" role="img" aria-label="Incognito chat" data-chat-intent="incognito">
          <IncognitoIcon className="h-3.5 w-3.5" />
        </span>
        : session && !projectMatch && <span className="shrink-0 text-ink-faint" role="img" aria-label={codingChat ? 'Coding chat' : 'Conversation'} data-chat-intent={codingChat ? 'coding' : 'conversation'}>
          {codingChat ? <CodeIcon className="h-3.5 w-3.5" /> : <ChatIcon className="h-3.5 w-3.5" />}
        </span>}
        {projectMatch && !session?.incognito && <ProjectAvatar match={projectMatch} publishTarget={publishTarget} onPublished={() => {
          if (publishTarget?.kind === 'workspace') refreshProjectIcon(publishTarget.id);
          else if (publishTarget?.kind === 'chat') {
            refreshChatIcon();
            if (asked?.workspaceId) refreshProjectIcon(asked.workspaceId);
          }
        }} />}
        {chatGroupColor && chatGroupLabel && <ChatGroupDot color={chatGroupColor} name={chatGroupLabel} label={chatGroupLabel} />}
        {renaming && onRename
          ? <RenameField title={title} onDone={onRename} />
          : <span className={`min-w-0 flex-1 truncate text-xs leading-[18px] text-ink ${needsReview ? 'font-bold' : done ? 'font-normal' : 'font-semibold'}`}>
            {cut?.shown ?? title}
          </span>}
        {/* A title-only card has no room for both: its PR says more than the time. */}
        {showUpdated && lastReply && !(showPullRequests && prLine === 'title' && prs.length > 0) && (
          <time className="shrink-0 text-2xs tabular-nums text-ink-faint" dateTime={new Date(lastReply).toISOString()} title={`Last reply ${new Date(lastReply).toLocaleString()}`}>
            {timeAgo(now - lastReply)}
          </time>
        )}
        {prChip('title')}
        <span className="agent-chip-actions shrink-0 items-center gap-2">
        {isChat && onRenameStart && !renaming && (
          <button
            className="shrink-0 rounded-sm p-0.5 text-ink-faint hover:text-ink"
            title="Rename this chat"
            aria-label={`Rename ${title}`}
            onClick={(e) => { e.stopPropagation(); onRenameStart(); }}
          >
            <PencilIcon className="h-3 w-3" />
          </button>
        )}
        {/* A chat card archives rather than closes: closing used to look like
            deleting and then the chat was nowhere to be found. Archived chats
            stay readable until explicitly deleted. A shell has nothing to keep, so it closes. */}
        {/* A draft (nothing sent yet) has nothing to keep, so it deletes; the store's archive does the same. */}
        <button
          className="flex shrink-0 items-center rounded-sm p-0.5 text-ink-faint hover:text-ink"
          title={draft ? 'Delete draft' : isChat ? 'Archive this chat (kept until you delete it)' : 'Close this agent'}
          aria-label={draft ? `Delete ${title}` : isChat ? `Archive ${title}` : `Close ${title}`}
          onClick={async (e) => {
            e.stopPropagation();
            if (!session) return void onClose();
            await archiveWithExit(e.currentTarget.closest<HTMLElement>(`[${ARCHIVE_ROW_ATTR}]`), async () => {
              await onClose();
              // Archived, or deleted outright as a draft is.
              return !useStore.getState().sessions.some((s) => s.id === session.id && !s.archivedAt);
            });
          }}
        >
          {draft ? <TrashIcon className="h-3 w-3" /> : isChat ? <ArchiveIcon className="h-3.5 w-3.5" /> : <CloseIcon className="h-3 w-3" />}
        </button>
        </span>
      </div>

      {terminalView && <div className="mt-0.5 truncate pl-3 text-2xs leading-[15px]" style={{ color: terminalView.tone }} title={terminalView.detail || terminalView.status}>{terminalView.status}{showMetadata && terminalView.detail ? ` · ${terminalView.detail}` : ''}</div>}

      {/* Line 2: whose it is, where and what is running it: the profile (with
          profiles on), the computer (once there is
          more than one), the provider's logo and the model, then how full the
          context window is. The provider's name is in the tooltip. */}
      {showMetadata && <>
      {prLine === 'title' && tagsLine}
      {prLine === 'model' && tagsLine}
      {modelLine && <div className="agent-chip-model mt-0.5 flex items-center gap-1 pl-3 text-2xs leading-[15px] text-ink-faint">
        {chatProfile && <ProfileMark profile={chatProfile} size={12} title={`Profile: ${chatProfile.name}`} />}
        {chatProfile && (computerShown || showModel) && <span aria-hidden>·</span>}
        {computerShown && <ComputerChip computer={computer ?? syncedHome} dim={!!computer && computer.state !== 'online'} showIcon={showComputerIcons} />}
        {computerShown && showModel && <span aria-hidden>·</span>}
        {showModel && <Fact
          grow
          tone={isChat ? 'var(--accent-2)' : 'var(--success)'}
          icon={isChat ? providerKind && <ProviderMark kind={providerKind} inline label={provider?.label} /> : <TerminalIcon className="h-2.5 w-2.5 shrink-0" />}
          title={`${provider ? `${provider.label} / ` : ''}${session?.modelId ?? model}`}
        >
          {model}
        </Fact>}
        {showPullRequests && terminal && terminalPrUrl(terminal) && <span data-terminal-pr className="contents"><Fact title="PR link observed in terminal output; open the terminal to check its status">PR #{terminalPrUrl(terminal)!.split('/').pop()}</Fact></span>}
        {contextShown && compacting && (
          <span
            className="status-compacting inline-grid shrink-0 place-items-center"
            style={{ color: 'var(--info)' }}
            title="Compacting this chat's context"
            role="img"
            aria-label="Compacting context"
          >
            <CompactIcon className="h-2.5 w-2.5" />
          </span>
        )}
        {contextShown && ctxUsed > 0 && (
          <Fact
            tone={fillTone(ctxPct)}
            title={`Context window: about ${ctxUsed.toLocaleString()} of ${ctxWindow.toLocaleString()} tokens (${ctxPct < 1 ? '<1' : Math.round(ctxPct)}%)`}
          >
            {compactTokens(ctxUsed)}/{compactTokens(ctxWindow)}
          </Fact>
        )}
        {prChip('model')}
      </div>}

      {/* Line 3: its git position. The project is the group heading the card
          sits under, so the card does not repeat it. */}
      {prLine === 'git' && tagsLine}
      {showGit && git && (
        <div className="flex items-center gap-1 pl-3 text-2xs leading-[15px] text-ink-faint">
          <Fact
            shrink
            tone="var(--accent)"
            icon={git.worktree ? <WorktreeIcon className="h-2.5 w-2.5 shrink-0" /> : <BranchIcon className="h-2.5 w-2.5 shrink-0" />}
            title={[
              git.branch ? `On branch ${git.branch}` : `Detached at ${git.head}`,
              git.ahead || git.behind ? `${git.ahead} ahead, ${git.behind} behind upstream` : '',
              git.worktree ? `Linked git worktree: ${git.worktree.path}` : '',
            ].filter(Boolean).join('\n')}
          >
            {git.branch ?? git.head ?? 'detached'}
          </Fact>
          {git.ahead > 0 || git.behind > 0 ? (
            <Fact tone="var(--info)" title={`${git.ahead} ahead of, ${git.behind} behind, the upstream branch`}>
              {git.ahead > 0 ? `↑${git.ahead}` : ''}
              {git.behind > 0 ? `↓${git.behind}` : ''}
            </Fact>
          ) : null}
          {tagsInline}
          {prChip('git')}
        </div>
      )}

      {/* Line 4: what it has spun up. Only when there is something to say: a
          card for a plain one-window chat should not carry an empty row. */}
      {prLine === 'spawn' && tagsLine}
      {spawnLine && (
        <div className="flex items-center gap-1 pl-3 text-2xs leading-[15px] text-ink-faint">
          {showSubagents && subAgentCount > 0 && (onToggleSubagents ? (
            <button
              type="button"
              data-subagent-fold
              aria-expanded={!subagentsHidden}
              className="-mx-1 inline-flex shrink-0 items-center rounded px-1 hover:bg-surface-2"
              title={subagentsHidden ? "Show this chat's sub-agents" : "Hide this chat's sub-agents"}
              onClick={(e) => { e.stopPropagation(); onToggleSubagents(); }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <Fact tone="var(--accent-2)" icon={<RobotIcon className="h-2.5 w-2.5 shrink-0" />}>
                {subAgentCount} sub-agent{subAgentCount === 1 ? '' : 's'}
              </Fact>
            </button>
          ) : (
            <Fact
              tone="var(--accent-2)"
              icon={<RobotIcon className="h-2.5 w-2.5 shrink-0" />}
              title={`${subAgentCount} sub-agent${subAgentCount === 1 ? '' : 's'} spawned by this chat`}
            >
              {subAgentCount} sub-agent{subAgentCount === 1 ? '' : 's'}
            </Fact>
          ))}
          {showWindows && windows > 1 && <span className="shrink-0">{windows} windows</span>}
          {prChip('spawn')}
        </div>
      )}
      </>}
    </div>
  );
}

/**
 * The title a rename saves, or null when there is nothing to save: Escape, an
 * empty field and the same title all keep the chat as it was.
 */
export function chatRenameTitle(typed: string | null, current: string | undefined): string | null {
  const title = typed?.trim();
  return title && title !== current ? title : null;
}

/**
 * The title as a text field: Enter or clicking away keeps what was typed,
 * Escape gives it up. Keys and clicks stay in the field, so they never open
 * the card.
 */
function RenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(title);
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  return (
    <input
      className="min-w-0 flex-1 rounded-sm border border-accent bg-surface px-1 text-xs text-ink outline-none"
      aria-label="Chat title"
      value={value}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(value); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      }}
      onBlur={() => finish(value)}
    />
  );
}

type CardProps = React.ComponentProps<typeof WorkspaceCardImpl>;

/**
 * Memoized, so switching workspaces repaints the two cards whose state changed
 * rather than the whole column. The handlers are left out of the comparison:
 * the sidebar passes fresh closures every render, and each one only closes over
 * this card's workspace id and store actions, which are compared (or stable).
 */
export const WorkspaceCard = memo(WorkspaceCardImpl, (a: CardProps, b: CardProps) => {
  for (const key of Object.keys(b) as Array<keyof CardProps>) {
    if (key === 'onOpen' || key === 'onClose' || key === 'onRenameStart' || key === 'onRename') continue;
    if (a[key] !== b[key]) return false;
  }
  return Object.keys(a).length === Object.keys(b).length;
});
