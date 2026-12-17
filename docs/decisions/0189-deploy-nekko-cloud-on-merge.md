---
status: accepted
date: 2026-12-17
---

# 0189. Deploy the Nekko Cloud API and relay when their code merges, with no approval

Issue: [#5179](https://github.com/nekko-labs/nekko-agent/issues/5179). Changes how `deploy-cloud.yml` (issue #5145) starts.

## Context

`Deploy cloud` ran only when a person dispatched it and a nekkolabs-devs member approved it on the `Production` environment, so merged API and relay code stayed off the servers until someone remembered. The relay ticket fix (#5118) merged 2026-12-16 and went live 2026-12-17.

Only the 9 collaborators with write access can merge, and they are trusted. Team members could already approve their own deploys, so the approval only controlled timing. Bot PRs (`nekko-agent[bot]`) touch only engine files.

A `push` trigger alone would never fire: `auto-merge.yml` armed auto-merge with `GITHUB_TOKEN`, GitHub merges as whoever armed it, and a merge made with `GITHUB_TOKEN` starts no workflow. Merges armed by a person did start `push` runs (Docs site and Native iOS on 3639e5e3e); `github-actions[bot]` merges started none, and `nekko-agent-api.yml` had no `push` run from 2026-12-14 although #5007, #5126 and #5157 changed the API.

## Options considered

1. **Approval on every deploy** (as before). Deploys wait for someone to remember and approve.
2. **A daily check for undeployed code.** Still a person in the loop, and up to a day late.
3. **Deploy on merge, no approval.** Code is live minutes after `gate` passes; a broken change that passes `gate` reaches users at once.

To make merges fire `push`:

- a. **Arm auto-merge with the repo's GitHub App** (as `queue-sweeper.yml` and `team-auto-approve.yml` already use it). Also brings back the other `push` workflows on main.
- b. **Dispatch `Deploy cloud` from `auto-merge.yml`** once it sees the merge. PRs that merge after that job stops waiting (40 minutes) would need `queue-sweeper.yml` to dispatch too.

## Decision

Option 3 with a.

- `auto-merge.yml` arms with the App token, falling back to `GITHUB_TOKEN` (with a warning) when the PR has no access to the App's secret: a fork or Dependabot. Those merges deploy nothing.
- `deploy-cloud.yml` runs on `push` to main. `scripts/deploy-cloud-services.mjs` reads the merge's changed files (compare API, `before...sha`) and picks:
  - `api`: `apps/nekko-agent-api/**`
  - `relay`: `apps/relay-server/**`, `packages/shared/src/brand-env.ts` (the only file the relay imports from shared), `package-lock.json`
  - neither: Markdown and `*.test.ts`; both when the list reaches the API's 300-file limit or cannot be read.
- One deploy per service at a time; only the newest waiting run is kept. Each deploys the newest main, so a late run never puts older code over newer.
- The `Production` environment has no required reviewer and still limits deploys to `main`, which keeps the Fly deploy tokens off other branches. A dispatch by hand also skips approval.

## Consequences

- About 2 API deploys a day (56 API commits in the 30 days before). Each runs the database migrations right after the merge and restarts the single machine (`--ha=false`).
- The relay list is narrow on purpose: `packages/shared` changed in 252 commits in those 30 days, and every relay deploy briefly disconnects all computers and phones. If the relay starts importing more from shared, add those files to the script and the workflow's `paths` (a test keeps the two equal).
- A broken change that passes `gate` reaches users right away. Revert it; the revert deploys.
- `nekko-agent-api.yml`, Native iOS and Docs site run on every matching merge again, not only on merges a person armed. Native iOS uses the shared macOS runners for each iOS merge (one running, one waiting).
- GitHub should honour `Closes #n` on App merges itself. The close loops in `auto-merge.yml` and `queue-sweeper.yml` stay for fallback merges.
- If the App cannot merge a PR that changes `.github/workflows/**` (it has no `workflows` permission; `GITHUB_TOKEN` had none either and merged such PRs), auto-merge on that PR turns off: grant the App `workflows: write` or merge it by hand.
