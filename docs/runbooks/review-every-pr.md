# Review every PR

A scheduled task on a team computer reviews every ready PR into `main` and fixes what gets stuck. Everything it says on GitHub comes from `nekko-agent[bot]`.

```mermaid
flowchart LR
  task([Scheduled task]) --> worker[nekko-review-pr.mjs on a computer]
  worker --> model[(Nekko chat, your model)]
  worker -->|payload| action[nekko-review.yml on main]
  action -->|bot| pr[Review, comment or commit on the PR]
```

One pass of [`scripts/nekko-review-pr.mjs`](../../scripts/nekko-review-pr.mjs):

1. **Stuck PRs first.** It fixes the merge conflicts and failed checks queue repair handed over ([Fix PR](nekko-fix-pr.md)).
2. **Reviews.** Each ready PR whose changes have no review yet gets one, then PRs that merged in the last six hours before a review reached them. A push that only brings `main` in is not reviewed again.
3. **Fixes.** A blocking finding is fixed on the PR's branch. If the PR already merged, the fix opens as a draft PR for a person to read. After two rounds on one PR it stops and adds `needs-human`.

It leaves drafts, `hold`, stacked layers and forks alone. The review is advice: it is not a required check, and a PR can merge before its review arrives.

## Set it up

The computer needs this repo's checkout with the CLI built (`npm install`, `npm run build:core`, `npm run build -w nekko-agent`), Nekko Agent running, and Hypergate's GitHub credential with write access to the repo. Read one review without posting it:

```bash
PR=123 NEKKO_REVIEW_PROVIDER=<provider id> NEKKO_REVIEW_MODEL=<model> \
  hypergate run --agent nekko-agent --with github-personal-access-token -- node scripts/nekko-review-pr.mjs --dry-run
```

Then make a scheduled task that runs every 15 minutes. It uses its own worktree, always at `origin/main`, so nobody's checkout moves:

```bash
cd ~/code/nekko-agent && git fetch -q origin main &&
  { [ -d .worktrees/nekko-reviewer ] || git worktree add -q --detach .worktrees/nekko-reviewer origin/main; } &&
  cd .worktrees/nekko-reviewer && git checkout -q --detach origin/main &&
  NEKKO_FIX_PROVIDER=<provider id> NEKKO_FIX_MODEL=<model> NEKKO_FIX_TIMEOUT=2700 \
  hypergate run --agent nekko-agent --with github-personal-access-token -- node scripts/nekko-review-pr.mjs --start
```

`--start` returns at once and says how the last pass went. Only one pass runs at a time per clone. Use a provider that allows unattended runs; Nekko Agent refuses a Claude subscription for them.

## Who can do what

- The App's key stays in GitHub Actions. The computer sends a JSON payload; [`nekko-review-publish.mjs`](../../scripts/nekko-review-publish.mjs) on `main` checks it. No PR code runs in that workflow.
- Anyone with write access to the repo can start the workflow, so they can also post as the bot.
- Model text is capped, and mentions, HTML, images, links and home folder names are defused. A payload that looks like it holds a key is refused.
- A fix must build on the PR's current head and may not change `.github/workflows/`.
- The reviewing chat runs under guardrails; the fixing chat runs unattended (`yolo`) on that computer. Both see only same-repo PRs, whose authors already have write access.

## When something looks wrong

- The log and the last pass are in `.git/nekko-review/` of the main checkout. The log says why a chat failed; GitHub never does.
- A busy or signed-out provider is tried three times in a pass. A review waits for the next pass, and its fix for up to four, before a person is asked.
- To stop it, turn the task off. To stop it on one PR, add `hold`.
- A PR marked `needs-human` starts again on the next push.
