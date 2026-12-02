---
status: accepted
date: 2026-11-30
---

# 0130. Use one Nekko GitHub App, and let Cloud automations decide while Actions and the fleet compute

Proposed and accepted by Philip on 2026-11-30, with the answers recorded at the end of the design. Design: [reports/nekko-app-and-cloud-automations-design.md](../../reports/nekko-app-and-cloud-automations-design.md). Spec: [The Nekko GitHub App and Cloud automations](../../spec/automation/nekko-github-app-and-cloud-automations.md). Extends [0064](0064-ci-runner-fleet-through-nekko-cloud.md). Amended by [0140](0140-talk-to-nekko-agent-by-mention-free-polls-pro-routes.md) (`@nekko-agent` mentions and questions; Free answers by polling from the user's computer, Pro gets Cloud routing).

## Context

`queue-repair.yml` hands judgment work on stuck PRs to Codex through `CODEX_TRIGGER_TOKEN`, which was never set, so those PRs wait for a person. Six GitHub Apps in the org each do part of Nekko's GitHub work (runtime updates and pushes, one runner App per Mac), and the server's PR review App was built but never deployed because it needs an always-on public server. The sweeper and repair run on a 15-minute GitHub cron. Philip asked for Nekko Agent to replace Codex, for one App covering reviews, CI runners and the rest under the name `nekko`, for runtime updates to stay an automation, and for Nekko Cloud automations to be only triggers, listeners and workflow state, with scripts and skills running on GitHub Actions or the user's machines to avoid compute costs.

## Options considered

**Who does the judgment work Codex did**

1. A Nekko scheduled task on one always-on Mac, polling for labelled PRs. No Cloud, but only works while that Mac is on, and nothing else can start it.
2. A GitHub Actions job running the `nekko-agent` CLI with a cloud model key as a repo secret. Works with every machine off, but puts provider keys in GitHub and pays for tokens per PR.
3. Cloud decides, and dispatches to a fleet machine (its models, its keys) or to Actions. Fits Philip's control-plane split. Needs the Cloud inbox and a fleet target.

**Where compute runs**

4. In Cloud. Simple, but Cloud pays for CPU, GPU and tokens on every run and holds users' keys.
5. On GitHub Actions or the user's fleet, with Cloud holding only triggers, rules and run state.

**How many Apps**

6. One App per purpose (least privilege by registration).
7. One App, with every token narrowed to the feature's repositories and permissions when minted.

## Decision

3, 5 and 7.

- One public `nekko-labs` GitHub App is Nekko's identity on GitHub. Its key is a Cloud secret (0064), bridged as a repo secret only until workflows can get tokens through OIDC. Every token is narrowed when minted. It does not request Workflows write or repository Administration: personal-account runners keep using their own App.
- The App is called `nekko-agent` (bot `nekko-agent[bot]`). `nekko` is out of reach: `github.com/Nekko` is another person's account, GitHub refuses an App name matching someone else's account, and it releases a taken name only on a valid trademark complaint, never for inactivity. Commands are `/nekko <command>`, never `@nekko`, so they never notify that account.
- Nekko Cloud automations hold triggers (App webhooks, schedules, manual starts, Cloud events), listeners (rules) and runs (state, dedupe, budgets). Cloud never checks out code, runs scripts or skills, or calls a model.
- Runs dispatch to GitHub Actions (`workflow_dispatch` / `repository_dispatch`, completion from `workflow_run`) or to a fleet machine over the account channel, which runs a scheduled task with its owner's models and a narrowed one-hour App token.
- Codex is removed. Fix PR runs on the fleet; on `nekko-agent` itself that is Philip's Mac, with Sonnet 5.5 as the fixing subagent. Runtime updates stay an automation: a Cloud trigger dispatching the existing workflow. `/nekko review` runs on the fleet instead of a public server.

## Consequences

- One bot authors every automated push, comment and review; five Apps get deleted by hand.
- Stuck PRs get fixed whenever a fleet machine is online, and still fall back to `needs-human` when none is.
- Cloud becomes part of the path for event-driven automation. The GitHub crons stay, slowed, as fallbacks, so a Cloud outage only makes things slower.
- A fleet machine pushes to same-repo branches with an agent's work. Fork PRs are never pushed to or run on a fleet machine, and the push uses a token limited to one repo and one hour.
- Registering the Apps is a step only Philip can take.
- We were wrong if fleet machines are offline too often for Fix PR to matter (then option 2 as the `else` target), or if installers balk at one App's combined permission list (then split the runner App back out).
