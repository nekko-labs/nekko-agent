import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GitCheckItem, GitMergeMethod, GitPr, GitRepoHygiene, GitThread } from '@nekko-agent/shared';
import { gitMergeBlockedReason, gitPrGroup, gitPrRef, gitRepoName } from '@nekko-agent/shared';
import { Toggle } from '../primitives/index.js';
import { BranchIcon, CheckIcon, ChevronDownIcon, CloudIcon, ExternalIcon, ShieldIcon, SearchIcon } from '../../icons.js';
import { isChecks, isThreads, sendLabel, sendTarget, useGitPanel } from './gitPanelStore.js';
import { useStore } from '../../store.js';
import { agoLabel, cleanupGroups, defaultCleanupSelection, gitOrgs, gitRepos, hygieneTotals, toggleOrg, type GitScope } from './gitScope.js';
import { HostMark } from './gitHostIcons.js';
import './git.css';

export { HostMark, type HostKind } from './gitHostIcons.js';

// --- Marks -----------------------------------------------------------------

/** A PR's state as one glyph: checks failing, something waiting on you, checks running, passing, or a draft. */
export function PrGlyph({ pr, size = 16 }: { pr: GitPr; size?: number }) {
  const group = gitPrGroup(pr);
  const state = pr.ci === 'failing' ? 'fail'
    : group === 'needsYou' ? 'attn'
    : pr.draft ? 'draft'
    : pr.ci === 'running' ? 'run'
    : pr.ci === 'passing' ? 'pass' : 'none';
  const label = { fail: 'Checks failing', attn: 'Needs you', draft: 'Draft', run: 'Checks running', pass: 'Checks passed', none: 'No checks' }[state];
  return (
    <svg className={`git-glyph git-glyph--${state}`} width={size} height={size} viewBox="0 0 16 16" role="img" aria-label={label}>
      <title>{label}</title>
      {state === 'run' ? <>
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--line)" strokeWidth="1.5" />
        <path className="git-spin" d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25" fill="none" stroke="var(--warning)" strokeWidth="1.6" strokeLinecap="round" />
      </> : <circle cx="8" cy="8" r="6.25" fill="none" strokeWidth="1.5" strokeDasharray={state === 'draft' || state === 'none' ? '2.4 2.4' : undefined} />}
      {state === 'pass' && <path d="M5.2 8.2l1.9 1.9 3.8-4" fill="none" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />}
      {state === 'fail' && <path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6" strokeWidth="1.6" strokeLinecap="round" />}
      {state === 'attn' && <><path d="M6.3 6.3a1.8 1.8 0 1 1 2.5 1.6c-.5.3-.8.6-.8 1.2" fill="none" strokeWidth="1.5" strokeLinecap="round" /><circle cx="8" cy="11.4" r=".9" className="git-glyph__dot" /></>}
    </svg>
  );
}

// --- Words -----------------------------------------------------------------

const METHOD_LABEL: Record<GitMergeMethod, string> = { squash: 'Squash and merge', merge: 'Merge with a commit', rebase: 'Rebase and merge' };
export const HOST_LABEL: Record<GitPr['provider'], string> = { github: 'GitHub', ghe: 'GitHub Enterprise', gitlab: 'GitLab', gitea: 'Gitea', forgejo: 'Forgejo', bitbucket: 'Bitbucket', azure: 'Azure DevOps' };

/** Why a PR sits where it does, in a few words: the one thing to know. */
export function prReason(pr: GitPr): string {
  const bits: string[] = [];
  if (pr.ci === 'failing') bits.push(pr.checks ? `${pr.checks.failed} check${pr.checks.failed === 1 ? '' : 's'} failing` : 'checks failing');
  if (pr.review === 'changesRequested') bits.push('changes requested');
  if (pr.unresolved > 0) bits.push(`${pr.unresolved} open thread${pr.unresolved === 1 ? '' : 's'}`);
  if (pr.mergeable === 'conflicts') bits.push('conflicts');
  if (bits.length) return bits.join(' · ');
  if (pr.draft) return 'draft';
  if (pr.autoMerge) return 'merges itself when ready';
  if (pr.ci === 'running') return pr.checks ? `checks ${pr.checks.passed}/${pr.checks.total}` : 'checks running';
  if (pr.review === 'required') return 'needs a review';
  // Checks done and no review asked for, yet the host still says no: a rule or required check.
  if (pr.mergeable === 'blocked') return 'blocked by branch rules';
  if (pr.review === 'approved') return pr.checks ? `approved · ${pr.checks.passed}/${pr.checks.total} checks` : 'approved';
  return pr.ci === 'passing' ? 'checks passed' : 'no checks';
}

export const prDetail = (pr: GitPr) => `${gitRepoName(pr.repo)} ${gitPrRef(pr)} · ${prReason(pr)}`;

const openUrl = (url: string) => void window.nekko.openPath(url);

// --- Scope -----------------------------------------------------------------

/** The org switches and the repository dropdown. All repos by default. */
export function ScopeBar({ prs, scope, onChange, className = '' }: { prs: GitPr[]; scope: GitScope; onChange: (s: GitScope) => void; className?: string }) {
  const orgs = gitOrgs(prs, scope);
  const repos = gitRepos(prs, scope);
  return (
    <div className={`git-scope ${className}`}>
      {orgs.length > 1 && <div className="git-scope__orgs" role="group" aria-label="Organizations">
        {orgs.map((o) => (
          <span key={o.key} className="git-org" data-on={o.on || undefined}>
            <HostMark kind={o.provider} size={12} />
            <span className="truncate">{o.name}</span>
            <Toggle value={o.on} label={`Show ${o.name}`} onChange={(on) => onChange(toggleOrg(scope, o.key, on))} />
          </span>
        ))}
      </div>}
      <select className="quiet-field git-scope__repo" aria-label="Repository" value={scope.repo ?? ''} onChange={(e) => onChange({ ...scope, repo: e.target.value || null })}>
        <option value="">All repos · {repos.length}</option>
        {repos.map((r) => <option key={r.repo} value={r.repo}>{r.repo} · {r.open}</option>)}
        {scope.repo && !repos.some((r) => r.repo === scope.repo) && <option value={scope.repo}>{scope.repo}</option>}
      </select>
    </div>
  );
}

// --- Merge -----------------------------------------------------------------

/** Closes a popover on an outside press or Escape. */
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>, menu?: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !menu?.current?.contains(t)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key); };
  }, [open, close, ref, menu]);
}

/**
 * Where a body-level menu goes: below its button, or above when there is no
 * room, right edges aligned and kept inside the window.
 */
function placeMenu(anchor: HTMLElement, width = 280): React.CSSProperties {
  const r = anchor.getBoundingClientRect();
  const w = Math.min(width, window.innerWidth - 16);
  const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
  return window.innerHeight - r.bottom < 300 && r.top > 300 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 };
}

/**
 * The monitor's scope: one quiet button that says what is shown, opening the
 * org switches and the repositories (git-panel-design.html, C3). Keeps the
 * dock monitor about PRs instead of a row of switches.
 */
export function ScopeMenu({ prs, scope, onChange }: { prs: GitPr[]; scope: GitScope; onChange: (s: GitScope) => void }) {
  const orgs = gitOrgs(prs, scope);
  const repos = gitRepos(prs, scope);
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<React.CSSProperties>({});
  const close = React.useCallback(() => { setOpen(false); setFind(''); }, []);
  useDismiss(open, close, ref, menuRef);
  useLayoutEffect(() => {
    if (open && ref.current) setAt(placeMenu(ref.current, 264));
  }, [open]);
  const off = orgs.filter((o) => !o.on).length;
  const label = scope.repo ? gitRepoName(scope.repo) : off ? `${orgs.length - off} of ${orgs.length} orgs` : 'All repos';
  const q = find.trim().toLowerCase();
  const shown = q ? repos.filter((r) => r.repo.toLowerCase().includes(q)) : repos;
  const pick = (repo: string | null) => { onChange({ ...scope, repo }); close(); };
  // Same-named repos in different orgs (two "app"s) are told apart by their owner.
  const owners = orgs.filter((o) => o.on).length > 1;
  const repoRow = (repo: string | null, name: string, count: number, faint = false) => {
    const on = scope.repo === repo;
    return (
      <button key={repo ?? ''} type="button" className="git-scope-menu__repo" aria-pressed={on} title={repo ?? undefined} onClick={() => pick(repo)}>
        <span className="git-scope-menu__check" aria-hidden>{on && <CheckIcon className="h-3.5 w-3.5" />}</span>
        <span className="truncate" data-faint={faint || undefined}>{owners && repo && <span className="git-scope-menu__owner">{repo.slice(0, repo.length - name.length)}</span>}{name}</span>
        <span className="git-scope-menu__count">{count}</span>
      </button>
    );
  };
  return (
    <div className="git-anchor" ref={ref}>
      <button type="button" className="git-scope-btn" aria-haspopup="dialog" aria-expanded={open} title="Which organizations and repositories show" onClick={() => setOpen((v) => !v)}>
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="h-3 w-3" data-open={open || undefined} />
      </button>
      {open && createPortal(
        <div ref={menuRef} className="git-menu git-scope-menu quiet-popover" role="dialog" aria-label="What the Git monitor shows" style={at}>
          {orgs.length > 1 && <>
            <p className="git-menu__label">Organizations</p>
            {orgs.map((o) => (
              <div key={o.key} className="git-scope-menu__org" data-on={o.on || undefined}>
                <HostMark kind={o.provider} size={14} />
                <span className="truncate">{o.name}</span>
                <span className="git-scope-menu__count">{o.open} open</span>
                <Toggle value={o.on} label={`Show ${o.name}`} onChange={(on) => onChange(toggleOrg(scope, o.key, on))} />
              </div>
            ))}
            <hr className="git-menu__rule" />
          </>}
          {repos.length > 6 && (
            <label className="git-scope-menu__find">
              <SearchIcon className="h-3.5 w-3.5" />
              <input placeholder="Find a repo" aria-label="Find a repo" value={find} autoFocus onChange={(e) => setFind(e.target.value)} />
            </label>
          )}
          <div className="git-scope-menu__repos" role="group" aria-label="Repository">
            {!q && repoRow(null, 'All repos', repos.length)}
            {shown.map((r) => repoRow(r.repo, gitRepoName(r.repo), r.open))}
            {!q && scope.repo && !repos.some((r) => r.repo === scope.repo) && repoRow(scope.repo, gitRepoName(scope.repo), 0, true)}
            {q && shown.length === 0 && <p className="git-menu__detail git-scope-menu__none">No repository matches.</p>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Merge is always a disclosure, not an implicit merge or schedule action. */
export function MergeButton({ pr, size = 'sm' }: { pr: GitPr; size?: 'sm' | 'md' }) {
  const merge = useGitPanel((s) => s.merge);
  const busy = useGitPanel((s) => s.busy[pr.url]);
  const [open, setOpen] = useState(false);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<React.CSSProperties>({});
  const close = React.useCallback(() => { setOpen(false); setConfirmAdmin(false); }, []);
  useDismiss(open, close, ref, menuRef);
  // The menu floats in the body, so a scrolling monitor or column never clips it; it opens below
  // the button, or above when there is no room, right edges aligned.
  useLayoutEffect(() => {
    if (open && ref.current) setAt(placeMenu(ref.current));
  }, [open, confirmAdmin]);
  const blocked = gitMergeBlockedReason(pr);
  const canAuto = pr.canMerge === true && pr.canAutoMerge === true && !pr.autoMerge && !pr.draft && pr.mergeable !== 'conflicts' && pr.methods.includes(pr.defaultMethod);
  const canAdmin = pr.canAdminMerge && !pr.draft && pr.mergeable !== 'conflicts' && pr.methods.includes(pr.defaultMethod);
  const run = (method: GitMergeMethod, mode: 'now' | 'auto' | 'admin') => { close(); void merge(pr, method, mode); };
  const btn = size === 'sm' ? 'btn py-0.5 text-xs' : 'btn';
  if (busy) return <span className="git-busy text-xs text-ink-faint" role="status">{busy}…</span>;
  return (
    <div className="git-merge" ref={ref}>
      <button type="button" className={btn} aria-haspopup="menu" aria-expanded={open} title={blocked ?? undefined} onClick={() => setOpen((v) => !v)}>
        Merge <ChevronDownIcon className="h-3.5 w-3.5" />
      </button>
      {open && createPortal(
        <div ref={menuRef} className="git-menu quiet-popover" role="menu" aria-label="Merge options" style={at}>
          {confirmAdmin ? (
            <div className="git-confirm" role="alertdialog" aria-label={`Merge ${gitPrRef(pr)} as admin`}>
              <strong>Merge {gitRepoName(pr.repo)} {gitPrRef(pr)} as admin?</strong>
              <p>Skips the branch rules on <code>{pr.base}</code>: {blocked ?? 'nothing is blocking it'}. {METHOD_LABEL[pr.defaultMethod]}.</p>
              <div className="git-confirm__actions">
                <button type="button" className="btn btn-ghost py-0.5 text-xs" onClick={() => setConfirmAdmin(false)}>Cancel</button>
                <button type="button" className="btn git-danger-fill py-0.5 text-xs" autoFocus onClick={() => run(pr.defaultMethod, 'admin')}>Merge as admin</button>
              </div>
            </div>
          ) : <>
            {canAuto && (
              <button type="button" role="menuitem" className="git-menu__item" onClick={() => run(pr.defaultMethod, 'auto')}>
                <span className="git-menu__title">Auto-merge when ready</span>
                <span className="git-menu__detail">{METHOD_LABEL[pr.defaultMethod].toLowerCase()}, after review and checks</span>
              </button>
            )}
            {pr.methods.length === 0 && <span className="git-menu__item git-menu__detail">No merge methods are available on this repository.</span>}
            {pr.methods.map((m) => {
              const reason = gitMergeBlockedReason(pr, m);
              return <button key={m} type="button" role="menuitem" className="git-menu__item" aria-disabled={reason ? true : undefined} title={reason ?? undefined} onClick={() => { if (!reason) run(m, 'now'); }}>
                <span className="git-menu__title">{pr.provider === 'gitlab' && m === 'merge' ? 'Merge' : METHOD_LABEL[m]}</span>
                {reason && <span className="git-menu__detail">{reason}</span>}
              </button>;
            })}
            {canAdmin && <>
              <hr className="git-menu__rule" />
              <button type="button" role="menuitem" className="git-menu__item git-menu__item--danger" onClick={() => setConfirmAdmin(true)}>
                <span className="git-menu__title"><ShieldIcon className="h-3.5 w-3.5" />Merge as admin</span>
                <span className="git-menu__detail">{blocked ? `skips: ${blocked}` : 'skips the branch rules'}</span>
              </button>
            </>}
          </>}
        </div>,
        document.body,
      )}
    </div>
  );
}

// --- Threads ---------------------------------------------------------------

const timeAgo = (at: number) => agoLabel(at, Date.now()).replace('just now', 'now');

function ReplyBox({ placeholder, onSend, busy, conversation }: { placeholder: string; onSend: (body: string) => Promise<boolean>; busy: boolean; conversation?: boolean }) {
  const [text, setText] = useState('');
  const send = async () => { if (text.trim() && !busy && await onSend(text.trim())) setText(''); };
  return (
    <div className="git-reply">
      <textarea data-git-conversation={conversation || undefined} className="quiet-field git-reply__field" rows={text.includes('\n') ? 3 : 1} placeholder={placeholder} aria-label={placeholder} value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
      {text.trim() && <button type="button" className="btn btn-primary py-0.5 text-xs" disabled={busy} onClick={() => void send()}>Send</button>}
    </div>
  );
}

function Thread({ pr, thread }: { pr: GitPr; thread: GitThread }) {
  const comment = useGitPanel((s) => s.comment);
  const resolve = useGitPanel((s) => s.resolve);
  const sendToAgent = useGitPanel((s) => s.sendToAgent);
  const sent = useGitPanel((s) => s.sent.has(`${pr.url}:thread:${thread.id}`));
  const busy = Boolean(useGitPanel((s) => s.busy[pr.url]));
  const [first, ...replies] = thread.comments;
  return (
    <div className="git-thread" data-resolved={thread.resolved || undefined}>
      {thread.kind === 'review' && thread.path && <div className="git-thread__where">{thread.path}{thread.line ? `:${thread.line}` : ''}</div>}
      {thread.diffHunk && <pre className="git-hunk">{thread.diffHunk.split('\n').slice(-4).map((l, i) => <span key={i} data-line={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : undefined}>{l}{'\n'}</span>)}</pre>}
      {[first, ...replies].filter(Boolean).map((c) => (
        <div key={c.id} className="git-comment">
          <div className="git-comment__head"><span className="git-avatar" aria-hidden>{c.author.slice(0, 2).toUpperCase()}</span><strong>{c.mine ? 'You' : c.author}</strong><span className="text-ink-faint">{timeAgo(c.createdAt)}</span></div>
          <div className="git-comment__body">{c.body}</div>
        </div>
      ))}
      {!thread.resolved && <ReplyBox conversation={thread.kind === 'conversation'} placeholder={thread.kind === 'review' ? `Reply to ${first?.mine ? 'this thread' : first?.author ?? 'this thread'}` : 'Add a comment'} busy={busy} onSend={(body) => comment(pr.url, body, thread.kind === 'review' ? thread.id : undefined)} />}
      {thread.kind === 'review' && (
        <div className="git-thread__actions">
          {thread.canResolve && <button type="button" className="btn btn-ghost py-0.5 text-xs" data-git-resolve={!thread.resolved || undefined} disabled={busy} onClick={() => void resolve(pr.url, thread.id, !thread.resolved)}>{thread.resolved ? 'Reopen' : 'Resolve'}</button>}
          {!thread.resolved && (
            <SendButton pr={pr} sent={sent} disabled={busy} onSend={() => void sendToAgent(pr, { kind: 'thread', thread })} />
          )}
        </div>
      )}
    </div>
  );
}

/** A PR's threads: open review threads, then the conversation (with Add a comment), then resolved ones behind a disclosure. */
export function PrThreads({ pr }: { pr: GitPr }) {
  const state = useGitPanel((s) => s.threads[pr.url]);
  const loadThreads = useGitPanel((s) => s.loadThreads);
  const comment = useGitPanel((s) => s.comment);
  const busy = Boolean(useGitPanel((s) => s.busy[pr.url]));
  const [showResolved, setShowResolved] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const focusAction = (selector: string) => section.current?.querySelector<HTMLElement>(selector)?.focus();
  useEffect(() => { void loadThreads(pr.url); }, [pr.url, loadThreads]);
  if (state === undefined || state === 'loading') return <p className="git-faint" role="status">Loading comments…</p>;
  if (!isThreads(state)) return <p className="git-error" role="alert">{state.error}</p>;
  const open = state.threads.filter((t) => t.kind === 'review' && !t.resolved);
  const conversation = state.threads.find((t) => t.kind === 'conversation');
  const resolved = state.threads.filter((t) => t.kind === 'review' && t.resolved);
  return (
    <div className="git-threads" ref={section}>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Comment actions">
        <button type="button" className="btn btn-ghost py-0.5 text-xs" onClick={() => focusAction('[data-git-conversation]')}>Add a comment</button>
        {open.some((t) => t.canResolve) && <button type="button" className="btn btn-ghost py-0.5 text-xs" disabled={busy} onClick={() => focusAction('[data-git-resolve]')}>Resolve open comments</button>}
      </div>
      {open.map((t) => <Thread key={t.id} pr={pr} thread={t} />)}
      {conversation && conversation.comments.length > 0 && <Thread pr={pr} thread={conversation} />}
      {(!conversation || conversation.comments.length === 0) && <ReplyBox conversation placeholder={`Add a comment to ${gitPrRef(pr)}`} busy={busy} onSend={(body) => comment(pr.url, body)} />}
      {resolved.length > 0 && (
        <button type="button" className="git-disclosure" aria-expanded={showResolved} onClick={() => setShowResolved((v) => !v)}>
          <ChevronDownIcon className="h-3 w-3" data-open={showResolved || undefined} />{resolved.length} resolved thread{resolved.length === 1 ? '' : 's'}
        </button>
      )}
      {showResolved && resolved.map((t) => <Thread key={t.id} pr={pr} thread={t} />)}
    </div>
  );
}

/** Send to agent, named for where it goes ("Send to <chat>", "Start a chat"). */
function SendButton({ pr, sent, disabled, label, onSend }: { pr: GitPr; sent: boolean; disabled?: boolean; label?: string; onSend: () => void }) {
  const sessions = useStore((s) => s.sessions);
  const workspaces = useStore((s) => s.settings?.workspaces);
  const target = sendTarget(pr, sessions, workspaces ?? []);
  const none = target.kind === 'none';
  return (
    <button type="button" className="btn btn-ghost py-0.5 text-xs git-send-btn" data-sent={sent || undefined} disabled={disabled || none}
      title={none ? `No project folder for ${pr.repo}` : undefined} onClick={onSend}>
      {sent ? 'Sent' : (label ?? sendLabel(target))}
    </button>
  );
}

// --- Failing checks (shown in the opened PR row when ci === 'failing') -------

/** A compact list of failing checks, each with a Log link and Send to agent. */
export function FailingChecks({ pr }: { pr: GitPr }) {
  const checksState = useGitPanel((s) => s.checks[pr.url]);
  const loadChecks = useGitPanel((s) => s.loadChecks);
  const sendToAgent = useGitPanel((s) => s.sendToAgent);
  const sent = useGitPanel((s) => s.sent);
  useEffect(() => { void loadChecks(pr.url); }, [pr.url, loadChecks]);
  if (!checksState || checksState === 'loading') return <p className="git-faint" role="status">Loading checks…</p>;
  if ('error' in checksState) return <p className="git-error" role="alert">Could not load checks: {checksState.error}</p>;
  const failing = isChecks(checksState) ? checksState.items.filter((c: GitCheckItem) => c.state === 'fail') : [];
  if (!failing.length) return null;
  return (
    <div className="git-failing-checks" aria-label="Failing checks">
      <span className="git-label">Failing checks</span>
      {failing.map((c: GitCheckItem) => {
        const key = `${pr.url}:check:${c.name}`;
        const wasSent = sent.has(key);
        return (
          <div key={c.name} className="git-check-row">
            <span className="git-check-name truncate" title={c.name}>{c.name}</span>
            <span className="git-check-actions">
              {c.link && <a href={c.link} className="git-link text-xs" target="_blank" rel="noreferrer" onClick={(e) => { e.preventDefault(); openUrl(c.link!); }}>Log</a>}
              <SendButton pr={pr} sent={wasSent} onSend={() => void sendToAgent(pr, { kind: 'check', check: c })} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function ResolveConflicts({ pr }: { pr: GitPr }) {
  const send = useGitPanel((s) => s.sendToAgent);
  const sent = useGitPanel((s) => s.sent.has(`${pr.url}:conflicts`));
  return <SendButton pr={pr} sent={sent} disabled={sent} label="Resolve conflicts with an agent" onSend={() => void send(pr, { kind: 'conflicts' })} />;
}

function ProviderPrLink({ pr }: { pr: GitPr }) {
  const host = HOST_LABEL[pr.provider];
  const label = host ? `Open in ${host}` : 'Open in browser';
  if (!/^https?:\/\//i.test(pr.url)) return null;
  return <a className="git-icon-btn" title={label} aria-label={label} href={pr.url} target="_blank" rel="noopener noreferrer">
    <span aria-hidden="true">{host ? <HostMark kind={pr.provider} size={15} /> : <ExternalIcon className="h-3.5 w-3.5" />}</span>
  </a>;
}

// --- Rows ------------------------------------------------------------------

/**
 * One PR: glyph, title, the reason it sits in its group. Pressing it opens its
 * comments underneath; Merge and the comment count show on hover (always on
 * touch), and stay while it is open.
 */
export function PrRow({ pr, open, onToggle, dense = false }: { pr: GitPr; open: boolean; onToggle: () => void; dense?: boolean }) {
  const actionsId = useMemo(() => `git-pr-${pr.id.replace(/[^a-zA-Z0-9]/g, '')}`, [pr.id]);
  return (
    <div className="git-pr" data-open={open || undefined} data-dense={dense || undefined}>
      <div className="git-pr__row">
        <button type="button" className="git-pr__main" aria-expanded={open} aria-controls={actionsId} onClick={onToggle}>
          <PrGlyph pr={pr} />
          <span className="git-pr__text">
            <span className="git-pr__title" data-draft={pr.draft || undefined}>{pr.title}</span>
            <span className="git-pr__detail">{pr.provider === 'gitlab' && <HostMark kind="gitlab" size={10} />}{prDetail(pr)}</span>
          </span>
        </button>
        <span className="git-pr__actions">
          <MergeButton pr={pr} />
          <ProviderPrLink pr={pr} />
        </span>
      </div>
      {open && <div id={actionsId} className="git-pr__more">
        {pr.mergeable === 'conflicts' && <ResolveConflicts pr={pr} />}
        {pr.ci === 'failing' && <FailingChecks pr={pr} />}
        <PrThreads pr={pr} />
      </div>}
    </div>
  );
}

// --- Cleanup ---------------------------------------------------------------

/** One line: how many branches and worktrees can go, or how far the check is; the totals sit in its tooltip. */
export function CleanupLine({ repos, running, checkedAt, onReview, onRecheck }: { repos: GitRepoHygiene[]; running: boolean; checkedAt: number; onReview: () => void; onRecheck: () => void }) {
  const t = hygieneTotals(repos);
  const checking = running || t.pending > 0;
  const canGo = t.branches.canGo + t.worktrees.canGo;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [t.branches.canGo && plural(t.branches.canGo, 'branch', 'branches'), t.worktrees.canGo && plural(t.worktrees.canGo, 'worktree', 'worktrees')].filter(Boolean);
  const held = `Branches: ${t.branches.remote} on the host, ${t.branches.local} on this computer. Worktrees: ${t.worktrees.local} on this computer${t.worktrees.remoteTotal ? `, ${t.worktrees.remoteTotal} on other computers` : ''}.`;
  return (
    <div className="git-cleanup">
      <div className="git-cleanup__line" title={checking ? undefined : held}>
        <BranchIcon className="h-3.5 w-3.5" />
        <span className="git-cleanup__text" role="status">
          {checking ? `Checking ${repos.length - t.pending} of ${repos.length} repos`
            : canGo ? <><span className="git-go">{canGo} can go</span><span className="git-faint"> · {parts.join(', ')}</span></>
            : <>Nothing to clean up<span className="git-faint"> · checked {agoLabel(checkedAt, Date.now())}</span></>}
        </span>
        {!checking && (canGo
          ? <button type="button" className="git-link" onClick={onReview}>Review</button>
          : <button type="button" className="git-link" onClick={onRecheck}>Check again</button>)}
      </div>
      {checking && repos.length > 0 && <div className="git-bar" aria-hidden><i style={{ width: `${Math.round(((repos.length - t.pending) / repos.length) * 100)}%` }} /></div>}
      {t.errors > 0 && <p className="git-error">{t.errors} repo{t.errors === 1 ? '' : 's'} could not be checked</p>}
    </div>
  );
}

/**
 * The cleanup review: what can go, grouped by why, with the safe groups
 * checked; what is kept, with why. Deleting offers Undo in a toast.
 */
export function CleanupReview({ repos, running, onClose }: { repos: GitRepoHygiene[]; running: boolean; onClose: () => void }) {
  const cleanup = useGitPanel((s) => s.cleanup);
  const groups = cleanupGroups(repos);
  const [selected, setSelected] = useState<Set<string>>(() => defaultCleanupSelection(repos));
  const [deleting, setDeleting] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  // Repos the check finishes while the review is open add their safe items.
  const seen = useRef(new Set(repos.flatMap((r) => r.candidates.map((c) => c.id))));
  useEffect(() => {
    const fresh = repos.flatMap((r) => r.candidates).filter((c) => !seen.current.has(c.id));
    if (!fresh.length) return;
    fresh.forEach((c) => seen.current.add(c.id));
    setSelected((s) => new Set([...s, ...fresh.filter((c) => c.safe).map((c) => c.id)]));
  }, [repos]);
  const kept = repos.flatMap((r) => r.kept);
  const pending = repos.filter((r) => r.state === 'waiting' || r.state === 'checking').length;
  const setGroup = (ids: string[], on: boolean) => setSelected((s) => { const n = new Set(s); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); return n; });
  const del = async () => { setDeleting(true); await cleanup([...selected]); setDeleting(false); onClose(); };
  return (
    <div className="git-review" role="dialog" aria-label="Review cleanup">
      <div className="git-review__head">
        <h3>Cleanup</h3>
        {(running || pending > 0) && <span className="git-faint" role="status">{pending} repo{pending === 1 ? '' : 's'} still checking</span>}
        <button type="button" className="git-link ml-auto" onClick={onClose}>Close</button>
      </div>
      {groups.length === 0 && <p className="git-faint">Nothing to clean up{pending ? ' yet' : ''}.</p>}
      {(['branch', 'worktree'] as const).map((kind) => {
        const gs = groups.filter((g) => g.kind === kind);
        if (!gs.length) return null;
        return (
          <section key={kind} className="git-review__group">
            <h4 className="git-label">{kind === 'branch' ? 'Branches' : 'Worktrees'}</h4>
            {gs.map((g) => {
              const ids = g.items.map((i) => i.id);
              const on = ids.filter((id) => selected.has(id)).length;
              return (
                <div key={g.key} className="git-review__row">
                  <label className="git-review__pick">
                    <input type="checkbox" checked={on === ids.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < ids.length; }} onChange={(e) => setGroup(ids, e.target.checked)} />
                    <span className="git-pr__text">
                      <span className="git-pr__title">{g.label}</span>
                      <span className="git-pr__detail">{summarizeWhere(g.items)}</span>
                    </span>
                  </label>
                  <button type="button" className="git-icon-btn" aria-expanded={openGroup === g.key} aria-label={`Show ${g.label}`} onClick={() => setOpenGroup((k) => (k === g.key ? null : g.key))}><ChevronDownIcon className="h-3.5 w-3.5" data-open={openGroup === g.key || undefined} /></button>
                  {openGroup === g.key && <ul className="git-review__items">
                    {g.items.map((i) => (
                      <li key={i.id}><label><input type="checkbox" checked={selected.has(i.id)} onChange={(e) => setGroup([i.id], e.target.checked)} /><code>{i.name}</code><span className="git-faint">{i.kind === 'remoteBranch' ? 'on the host' : i.kind === 'localBranch' ? 'this computer' : ''} · {repoLabel(repos, i.repoPath)}</span></label></li>
                    ))}
                  </ul>}
                </div>
              );
            })}
          </section>
        );
      })}
      {kept.length > 0 && <p className="git-faint git-review__kept"><CheckIcon className="h-3 w-3" />Kept {kept.length}: {kept.slice(0, 3).map((k) => `${k.name} (${k.reason})`).join(', ')}{kept.length > 3 ? ', …' : ''}</p>}
      <RemoteWorktreesInfo repos={repos} />
      <div className="git-review__foot">
        <button type="button" className="btn git-danger-text" disabled={!selected.size || deleting} onClick={() => void del()}>{deleting ? 'Deleting…' : `Delete ${selected.size}`}</button>
      </div>
    </div>
  );
}

/**
 * Informational panel: idle worktrees on connected computers, grouped by
 * computer. Cleanup there goes through that computer, never from here.
 */
function RemoteWorktreesInfo({ repos }: { repos: GitRepoHygiene[] }) {
  // Aggregate: computerId -> { name, state, total, idle }.
  const byComputer = new Map<string, { name: string; state: string; total: number; idle: number }>();
  for (const r of repos) {
    for (const cw of r.worktrees.remote) {
      const existing = byComputer.get(cw.computerId);
      if (existing) {
        existing.total += cw.total;
        existing.idle += cw.idle;
      } else {
        byComputer.set(cw.computerId, { name: cw.name, state: cw.state, total: cw.total, idle: cw.idle });
      }
    }
  }
  if (!byComputer.size) return null;
  return (
    <section className="git-review__group git-review__remote-wt">
      <h4 className="git-label">Other computers</h4>
      <p className="git-faint" style={{ marginBottom: 4 }}>Worktrees there: check on that computer to clean up.</p>
      {[...byComputer.values()].map((c) => (
        <div key={c.name} className="git-count" style={{ paddingLeft: 0 }}>
          <CloudIcon className="h-3 w-3" />
          <span className="git-count__name">{c.name}</span>
          <span className="git-count__nums git-faint">
            {c.state === 'offline' ? 'offline' : c.state === 'unreachable' ? 'unreachable' : `${c.total} worktree${c.total === 1 ? '' : 's'}${c.idle > 0 ? `, ${c.idle} idle` : ''}`}
          </span>
        </div>
      ))}
    </section>
  );
}

function repoLabel(repos: GitRepoHygiene[], path: string) {
  return gitRepoName(repos.find((r) => r.path === path)?.repo ?? path.replace(/\\/g, '/'));
}

function summarizeWhere(items: { kind: string }[]): string {
  const remote = items.filter((i) => i.kind === 'remoteBranch').length;
  const local = items.filter((i) => i.kind === 'localBranch').length;
  const wt = items.filter((i) => i.kind === 'worktree').length;
  return [remote && `${remote} on the host`, local && `${local} on this computer`, wt && `${wt} on this computer`].filter(Boolean).join(', ');
}
