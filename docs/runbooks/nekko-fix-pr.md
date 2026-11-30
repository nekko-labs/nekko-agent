# Fix PR: Nekko Agent picks up stuck PRs

When `queue-repair.yml` can't land a ready PR by rule (a code conflict, or `gate` still red after the sweeper's re-run), it hands the PR to Nekko Agent instead of Codex ([decision 0130](../decisions/0130-one-nekko-github-app-and-cloud-automations-only-decide.md)). It posts a brief comment that starts with `Nekko:` and adds the `needs-agent` label. A machine running Nekko picks the PR up with [`scripts/nekko-fix-pr.mjs`](../../scripts/nekko-fix-pr.mjs):

1. It claims the PR at its head commit and takes the label off.
2. It checks the head out detached in `.worktrees/nekko-fix-<n>`.
3. It runs one Nekko chat there with the brief. The default is Claude Code with Sonnet 5.5, unattended (`--approve yolo`). Same-repo PRs only.
4. It pushes the agent's commits to the PR branch with a plain push (never a force-push), or labels the PR `needs-human` with the agent's answer.

If no machine pushes within an hour, queue repair labels the PR `needs-human` itself. Each PR gets at most three hand-offs.

## Set it up on a Mac (Philip's, for this repo)

The machine needs this repo's checkout on `main`, with `npm install` already run, Nekko Agent running with a Claude Code account signed in, and Hypergate's GitHub credential.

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

## Limits until Cloud dispatch (phases 2 and 3)

- Pushes and comments come from the machine owner's GitHub account, not `nekko-agent[bot]`. Phase 3's token broker changes that.
- Pickup polls every 15 minutes. In phase 2, Cloud sends the run request to the machine as soon as the PR is handed off.
- The agent can't change `.github/workflows/` (the App has no Workflows permission). A fix that needs a workflow change ends as `needs-human`.
