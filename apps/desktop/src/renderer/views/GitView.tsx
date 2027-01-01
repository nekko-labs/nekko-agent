import React, { useState } from 'react';
import { gitMergeBlockedReason, gitRepoName } from '@nekko-agent/shared';
import { useGitPanel } from '../components/git/gitPanelStore.js';
import { agoLabel, groupPrs, hygieneInScope } from '../components/git/gitScope.js';
import { CleanupReview, PrRow, ScopeBar } from '../components/git/GitParts.js';
import { GitConnect } from '../components/git/GitConnect.js';
import { useGitLive } from '../components/git/useGitLive.js';
import { GfRefreshIcon } from '../gentleface-icons.js';
import '../components/git/git.css';

/**
 * The Git page: every open PR you made, across hosts and repositories, in
 * columns by what it needs (Needs you, Ready to merge, Waiting), with the
 * ready ones mergeable together, and the cleanup check as a table per
 * repository beside them. With no host connected it is the connect step.
 */
export function GitView() {
  useGitLive();
  const list = useGitPanel((s) => s.list);
  const loading = useGitPanel((s) => s.loading);
  const error = useGitPanel((s) => s.error);
  const hygiene = useGitPanel((s) => s.hygiene);
  const scope = useGitPanel((s) => s.scope);
  const setScope = useGitPanel((s) => s.setScope);
  const load = useGitPanel((s) => s.load);
  const merge = useGitPanel((s) => s.merge);
  const checkHygiene = useGitPanel((s) => s.checkHygiene);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [reviewing, setReviewing] = useState(false);

  if (!list) return <div className="git-page"><p className="git-faint" role="status">{error ? `Could not read pull requests: ${error}` : 'Reading your pull requests…'}</p></div>;
  if (!list.providers.some((p) => p.connected)) return <div className="git-page git-page--empty"><GitConnect errors={list.errors} /></div>;

  const groups = groupPrs(list.prs, scope);
  const ready = groups.find((g) => g.key === 'ready')?.prs ?? [];
  const pickedReady = ready.filter((pr) => picked.has(pr.id) && !gitMergeBlockedReason(pr));
  const total = groups.reduce((n, g) => n + g.prs.length, 0);
  // Counted in the current scope, like the PRs beside it.
  const shownRepos = new Set(groups.flatMap((g) => g.prs.map((p) => p.repo))).size;
  const repos = hygieneInScope(hygiene, scope);
  const mergePicked = async () => {
    for (const pr of pickedReady) await merge(pr, pr.defaultMethod, 'now');
    setPicked(new Set());
  };

  return (
    <div className="git-page">
      <header className="git-page__head">
        <h1>Git</h1>
        <span className="git-faint">{total} open across {shownRepos} repo{shownRepos === 1 ? '' : 's'}{list.checkedAt ? ` · read ${agoLabel(list.checkedAt, Date.now())}` : ''}</span>
        <button type="button" className="git-icon-btn" title="Read again" aria-label="Read pull requests again" disabled={loading} onClick={() => void load(true)}><GfRefreshIcon className="h-4 w-4" /></button>
        <ScopeBar prs={list.prs} scope={scope} onChange={setScope} className="git-page__scope" />
      </header>
      {list.errors.map((e) => <p key={e.provider} className="git-error" role="alert">{e.provider === 'github' ? 'GitHub' : 'GitLab'}: {e.message}</p>)}
      <div className="git-board">
        {groups.map((g) => (
          <section key={g.key} className="git-column" aria-label={g.label}>
            <div className="git-column__head">
              <h2 className="git-label">{g.label} <span className="git-faint">{g.prs.length}</span></h2>
              {g.key === 'ready' && pickedReady.length > 0 && <button type="button" className="btn btn-primary py-0.5 text-xs ml-auto" onClick={() => void mergePicked()}>Merge {pickedReady.length}</button>}
            </div>
            {g.prs.length === 0 && <p className="git-faint">{g.key === 'needsYou' ? 'Nothing needs you.' : g.key === 'ready' ? 'Nothing is ready yet.' : 'Nothing waiting.'}</p>}
            {g.prs.map((pr) => (
              <div key={pr.id} className="git-column__item">
                {g.key === 'ready' && <input type="checkbox" className="git-pick" aria-label={`Pick ${gitRepoName(pr.repo)} ${pr.title} to merge`} checked={picked.has(pr.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(pr.id); else n.delete(pr.id); return n; })} />}
                <PrRow pr={pr} open={open === pr.id} onToggle={() => setOpen((v) => (v === pr.id ? null : pr.id))} />
              </div>
            ))}
          </section>
        ))}
        <aside className="git-column git-column--cleanup" aria-label="Cleanup">
          {reviewing ? <CleanupReview repos={repos} running={Boolean(hygiene?.running)} onClose={() => setReviewing(false)} /> : (
            <HygieneTable repos={repos} running={Boolean(hygiene?.running)} checkedAt={hygiene?.checkedAt ?? 0} onRecheck={() => void checkHygiene(true)} onReview={() => setReviewing(true)} />
          )}
        </aside>
      </div>
    </div>
  );
}

function HygieneTable({ repos, running, checkedAt, onRecheck, onReview }: { repos: ReturnType<typeof hygieneInScope>; running: boolean; checkedAt: number; onRecheck: () => void; onReview: () => void }) {
  const done = repos.filter((r) => r.state === 'done' || r.state === 'error').length;
  const canGo = repos.reduce((n, r) => n + r.candidates.length, 0);
  const kept = repos.reduce((n, r) => n + r.kept.filter((k) => k.kind === 'worktree').length, 0);
  return (
    <>
      <div className="git-column__head">
        <h2 className="git-label">Cleanup <span className="git-faint">{running || done < repos.length ? `${done} of ${repos.length} repos checked` : checkedAt ? `checked ${agoLabel(checkedAt, Date.now())}` : ''}</span></h2>
        <button type="button" className="git-icon-btn ml-auto" title="Check again" aria-label="Check branches again" disabled={running} onClick={onRecheck}><GfRefreshIcon className="h-4 w-4" /></button>
      </div>
      {repos.length === 0 && <p className="git-faint">{running ? 'Looking for repositories…' : 'No repositories in your folders. Add a project folder to check its branches.'}</p>}
      {repos.length > 0 && (
        <table className="git-table">
          <thead><tr><th>Repo</th><th title="On the host / on this computer">Branches</th><th title="This computer / other computers">Worktrees</th><th>Can go</th></tr></thead>
          <tbody>
            {repos.map((r) => {
              const remoteOnline = r.worktrees.remote.filter((cw) => cw.state === 'online');
              const remoteTotal = remoteOnline.reduce((n, cw) => n + cw.total, 0);
              const remoteLabel = remoteOnline.length > 0 ? ` + ${remoteTotal} on ${remoteOnline.length > 1 ? `${remoteOnline.length} others` : remoteOnline[0]!.name}` : '';
              return (
                <tr key={r.path} data-state={r.state}>
                  <td title={r.path}>{gitRepoName(r.repo)}</td>
                  {r.state === 'error' ? <td colSpan={3} className="git-error">{r.error ?? 'Could not check'}</td>
                    : r.state === 'done' ? <>
                      <td>{r.branches.remote} / {r.branches.local}</td>
                      <td title={remoteLabel ? `This computer: ${r.worktrees.local}${remoteLabel}` : undefined}>{r.worktrees.local}{remoteLabel && <span className="git-faint"> {remoteLabel}</span>}</td>
                      <td className={r.candidates.length ? 'git-go' : 'git-faint'}>{r.candidates.length}</td>
                    </> : <td colSpan={3} className="git-faint"><span className="git-dotspin" aria-hidden />{r.state === 'checking' ? 'checking' : 'waiting'}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {canGo > 0 && (
        <div className="git-column__foot">
          <span className="git-faint">{canGo} can go{kept ? ` · ${kept} worktree${kept === 1 ? '' : 's'} kept` : ''}</span>
          <button type="button" className="btn git-danger-text py-0.5 text-xs" onClick={onReview}>Review and delete</button>
        </div>
      )}
    </>
  );
}
