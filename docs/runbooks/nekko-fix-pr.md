# Fix PR: Nekko Agent picks up stuck PRs

When `queue-repair.yml` can't land a ready PR by rule (a code conflict, or `gate` still red after the sweeper's re-run), it hands the PR to Nekko Agent instead of Codex ([decision 0130](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0130-one-nekko-github-app-and-cloud-automations-only-decide.md)). It posts a status notice as the App and adds the `needs-agent` label. The notice carries only the repair kind and head commit, not a brief. A machine running Nekko picks the PR up with [`scripts/nekko-fix-pr.mjs`](../../scripts/nekko-fix-pr.mjs):

1. It accepts a notice from the configured GitHub App for the exact head commit, claims the PR, and takes the label off. Older notices are read for their marker only.
2. It checks the head out detached in `.worktrees/nekko-fix-<n>`.
3. It builds the brief on the worker from the repair kind, PR metadata and any local instructions, then runs one Nekko chat there. The default is Claude Code with Sonnet 5.5, unattended (`--approve yolo`). Same-repo PRs only.
4. It seals the agent's work into one commit by `nekko-agent[bot]`, stages it at `refs/nekko-fix/<n>`, and starts [`nekko-review.yml`](../../.github/workflows/nekko-review.yml). That workflow holds the App's key: it checks that the commit builds on the PR's head and changes no workflow file, then moves the branch to it (never a force-push). With nothing to push, the PR gets `needs-human`. Every update uses fixed status text; details stay in the worker's Nekko chat.

If a machine starts and pushes nothing within an hour, or none starts within six, queue repair labels the PR `needs-human` itself. Each PR gets at most three hand-offs.

## Run it

[Review every PR](review-every-pr.md) runs this first in its fixes half, so a computer with that automation needs nothing more. To run the fixer alone:

The machine needs this repo's checkout on `main`, with `npm install` already run, Nekko Agent running with the account to use signed in, and Hypergate's GitHub credential.

Try one pass by hand first:

```bash
cd ~/code/nekko-agent
hypergate run --agent claude-code --with github-personal-access-token -- node scripts/nekko-fix-pr.mjs --dry-run
```

Then make it a scheduled task in Nekko: **Automations > New scheduled task**, a **Schedule** trigger every 15 minutes, and one **Shell** step in `~/code/nekko-agent`:

```bash
git pull -q --no-rebase && NEKKO_FIX_PROVIDER=claude-code-mwbk9wwc hypergate run --agent claude-code --with github-personal-access-token -- node scripts/nekko-fix-pr.mjs
```

`NEKKO_FIX_PROVIDER` takes a provider id, or a kind (`claude-code`, the default) that picks the first enabled account of that kind. With more than one Claude account, name the one to use: on Philip's Mac that is the Nekko Labs account, `NEKKO_FIX_PROVIDER=claude-code-mwbk9wwc`. `NEKKO_FIX_MODEL` picks the model (`claude-sonnet-5-5` by default; `nekko-agent models <provider> --json` lists them). `NEKKO_FIX_TIMEOUT` caps one chat (3600 seconds by default).

## Private worker instructions and rollout

To add repository-specific instructions, set `NEKKO_FIX_INSTRUCTIONS_FILE` to a private file outside the checkout. Use a separate file for each repository and restrict it to the worker account. If a configured file cannot be read, the worker does not claim the repair. The selected model still receives the instructions, so use a local model if they cannot leave the machine. Do not use this file to pass credentials.

The worker trusts `nekko-agent[bot]` by default. Repositories that publish through another App must configure its exact slug in `NEKKO_FIX_APP_SLUG` (without `[bot]`). Stop any worker pinned to an older script before enabling status-only dispatch. The scheduled command above pulls the updated worker before it polls.

This change does not remove earlier public comments. A maintainer can remove old comments and review any copies such as GitHub notifications. Rotate any credential that actually appeared publicly.

## Limits until Cloud dispatch (phases 2 and 3)

- Labels, and the push that stages a fix, still use the machine owner's GitHub account. Reviews, comments and the PR's branch use `nekko-agent[bot]`.
- Pickup polls every 15 minutes. In phase 2, Cloud sends the run request to the machine as soon as the PR is handed off.
- The agent can't change `.github/workflows/` (the App has no Workflows permission). A fix that needs a workflow change ends as `needs-human`.
