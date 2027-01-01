---
title: "The Nekko GitHub App and Cloud automations"
area: automation
---

# The Nekko GitHub App and Cloud automations

**Status: `[designed, not built]`.** Design: [reports/nekko-app-and-cloud-automations-design.md](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/nekko-app-and-cloud-automations-design.md). Decision: [0130](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0130-one-nekko-github-app-and-cloud-automations-only-decide.md) (accepted 2026-11-30), which extends [0064](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0064-ci-runner-fleet-through-nekko-cloud.md).

## What it is for

Nekko does work around your repositories: it keeps ready PRs merging, fixes the ones that get stuck, reviews PRs when asked, runs CI jobs on your Macs and opens update PRs when something it depends on releases. Each of those should come from **one recognisable bot**, start the moment something happens rather than on a timer, and run on compute you already have, not on Nekko's servers.

## User intent

- **One bot.** Everything Nekko does on GitHub shows up as the Nekko App: pushes, comments, reviews, labels and runner registration. You install one App, not one per feature or per Mac. The App is `nekko-agent` (`nekko` belongs to another GitHub account). Each feature only ever uses the narrow slice of the App's access it needs.
- **Talk to it with `@nekko-agent`.** On an issue or PR, `@nekko-agent review`, `approve`, `fix`, `update`, or any question asks the bot (`/nekko <command>` is a short alias). Only people with write access can ask. `@nekko` is never used, because it would notify an unrelated GitHub user; `@nekko-agent` notifies nobody, since the App holds that name. Details, and what Free and Pro each get: [Talking to Nekko Agent](nekko-agent-mentions.md) ([0140](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0140-talk-to-nekko-agent-by-mention-free-polls-pro-routes.md)).
- **Nekko Cloud decides, it doesn't run.** Cloud keeps the triggers (GitHub events, schedules, a tap on the phone), the rules that say what each one starts, and the record of every run. It never checks out your code, runs your scripts or skills, or calls a model.
- **The work runs where you already pay for it:** in your repo's GitHub Actions, or on a computer in your fleet running Nekko with your own models and keys. A rule names where it runs and what to do when that place is unavailable.
- **Stuck PRs fix themselves.** A ready PR that conflicts with main or whose checks stay red first gets the mechanical repair on GitHub Actions. If it needs judgment, a worker fixes it, pushes to the branch, and posts a status update. If no worker can, or the retry budget is spent, the PR is labelled `needs-human`.
- **Every PR gets a review.** `[implemented for this repo, #6262]` A scheduled task on a team computer reads each ready PR and posts one review as the bot. It fixes what the review calls blocking and pushes to the PR's branch, or opens a follow-up PR when the PR merged first. After two rounds it asks a person. A merge waits up to 30 minutes for the review and its fix, and never longer. How to run it: [Review every PR](../../docs/runbooks/review-every-pr.md).
- **Updates keep arriving.** When an engine runtime Nekko ships releases a new version, Cloud notices and starts the update workflow, which opens a PR as the bot.
- **One place to see it.** The Automations tab lists Cloud rules and their runs beside scheduled tasks and CI runners, on the desktop and the phones. `[planned, phase 5]`

## Private repair instructions

The polling repair implementation builds the prompt on the worker from the repair kind, the PR, and optional private local instructions. The worker uses only a matching head and known kind from the configured App; it does not turn comment text into instructions. GitHub publishes status and commit identifiers, never the prompt, raw reply or worker diagnostics. Details stay in the Nekko chat and are subject to the worker’s model and chat settings. Local fixture tests cover the hand-off and outcome bodies; live automated repair is not yet verified with this change.

Cloud dispatch is planned. It can route the repair kind and head to an authorized worker without storing the assembled prompt or publishing a job link on GitHub. The worker still assembles the prompt. Cloud unavailability must never cause a prompt to be posted publicly.

## Never changes

- A computer with no Cloud account keeps its scheduled tasks and its own-App CI runner exactly as today.
- Fork PRs are never pushed to and never run on anyone's computer.
- The bot never pushes changes to `.github/workflows/`.
- A Cloud outage makes automations slower (GitHub's own schedules still run as a fallback), never stops a merge that is already green.

## Phases

1. Register the App; move this repo's workflows onto it; remove Codex.
2. Cloud inbox, rules and runs, dispatching to GitHub Actions.
3. Fleet computers as a target, with the token broker: Fix PR and `/nekko review` go live.
4. Fleet CI runners on the App (0064 P4).
5. The Automations tab shows Cloud rules and runs; users write rules for their own repos.

## Nekko Labs repository pilot: fleet review (#6134)

[Implemented, not deployed](../../docs/runbooks/fleet-review.md): scheduled Shell steps on opted-in computers share review work by PR head. Dedicated worker accounts post comment reviews; the App reports their result. This repository-only pilot is separate from mention routing and does not yet provision team Automations automatically. Live distribution, large patch coverage and required-check enforcement remain unverified. Manual approval is not required (#4012).
