# One Nekko GitHub App, and Cloud automations that only decide (design, 2026-11-30)

Status: **accepted 2026-11-30**, with Philip's answers at the end. Decision record: [0130](../docs/decisions/0130-one-nekko-github-app-and-cloud-automations-only-decide.md). Spec: [The Nekko GitHub App and Cloud automations](../spec/automation/nekko-github-app-and-cloud-automations.md). Builds on [decision 0064](../docs/decisions/0064-ci-runner-fleet-through-nekko-cloud.md) (one Nekko-owned App, its key held by Cloud).

## Why

Three problems, one cause: we have no single identity or control plane for the work that happens around our repos.

1. **Codex is the repair path, and it isn't set up.** `queue-repair.yml` hands judgment work (a code conflict, `gate` still red after the sweeper's re-run) to Codex with an `@codex` comment. With no `CODEX_TRIGGER_TOKEN` secret it labels the PR `needs-human` instead, so stuck PRs wait for Philip. We want Nekko Agent itself to do that work.
2. **Six GitHub Apps do pieces of one job.** In the `nekko-labs` org today:

   | App | What it does |
   | --- | --- |
   | `agent-nekko-runtime-updates` | Pushes and opens PRs for `runtime-updates.yml`, `queue-repair.yml`, `queue-sweeper.yml`, `docs-site.yml`, approves in `team-auto-approve.yml` |
   | `nekko-cloud-mac` | Runner registration for the first Mac |
   | `nekko-runner-nekko-labs-5c4a`, `-5863`, `-9053` | One more runner App per Mac that ran **Connect GitHub** |
   | (not registered) | The server's comment-triggered PR review ([docs/github-app-review.md](../docs/github-app-review.md)), built but never deployed |

3. **The schedules live in GitHub cron.** The sweeper and repair run every 15 minutes whether or not anything changed, and nothing outside GitHub (a phone, the desktop, another repo) can start or watch them.

## The shape

```mermaid
flowchart LR
  subgraph GitHub
    GH[(Repos)]
    GA[GitHub Actions]
  end
  subgraph Cloud["Nekko Cloud: decides, never computes"]
    IN[Inbox: webhooks, schedules, manual]
    RU[Rules: listeners]
    WF[Runs: state, budgets, markers]
    BR[Token broker: App key]
  end
  subgraph Fleet["Your machines"]
    M1[Mac / PC running Nekko]
    M2[Mac runner VMs]
  end
  GH -- "nekko App webhooks" --> IN
  IN --> RU --> WF
  WF -- "workflow_dispatch / repository_dispatch" --> GA
  WF -- "run request over the relay" --> M1
  GA -- "workflow_run completed" --> IN
  M1 -- "result" --> WF
  BR -- "narrowed 1h tokens" --> GA
  BR -- "narrowed 1h tokens" --> M1
  BR -- "JIT runner configs" --> M2
  M1 -- "push / comment as the App" --> GH
```

Three layers, each with one job:

- **The GitHub App** is the identity. Everything Nekko does on GitHub (pushes, comments, reviews, labels, runner registration) is done as one bot.
- **Nekko Cloud automations** are the control plane: triggers, listeners and the run state. Cloud stores small rows and makes API calls. It never checks out code, runs a script, loads a skill or calls a model, so it costs almost nothing per run.
- **Compute** happens where it is free or already paid for: **GitHub Actions** (the repo's own minutes) or **the user's machines and fleet** (their hardware, their models, their keys).

## 1. The App

### Name

Philip asked for the bot to be called **nekko** (short, easy to type and say). Two catches, so this is question 1:

- **github.com/Nekko is someone else's account** (a dormant user since 2011, one public repo). GitHub refuses an App name that matches an existing account that isn't yours, so registering `nekko` will most likely fail. We can file a [name-squatting / inactive account request](https://docs.github.com/en/site-policy/other-site-policies/github-username-policy) for it, which can take weeks and may be refused.
- **A mention would notify that person.** An App bot can't be @-mentioned like a user, and `@nekko` in a comment notifies `Nekko`. So commands are a slash command, `/nekko review`, never `@nekko`, whatever the App is called.

Free today (checked 2026-11-30, both as an account and as an App): `nekko-agent`, `nekko-bot`, `nekko-ai`. Taken accounts: `nekko`, `nekkobot`, `nekko-app`, `nekko-dev`.

**Recommendation:** register **`nekko-agent`** as the working App now (it matches the product and is free), file the request for `nekko`, and if it is granted, register `nekko` and move installations over. If you'd rather have a short name today, `nekko-bot` is free. The slash command is `/nekko` either way, so people type the short name no matter which App answers.

Philip also asked to hold the namespace. Whichever name is not the working App gets registered as an **empty placeholder**: private, no permissions beyond Metadata, no webhook, installed nowhere. It only reserves the name.

### Ownership and key

- Owned by the `nekko-labs` org, **public** (others can install it for runners and reviews, as the CI runners spec's "Install the Nekko GitHub App" already assumes).
- The private key is a **Nekko Cloud secret** (Fly), per [0064](../docs/decisions/0064-ci-runner-fleet-through-nekko-cloud.md). Nothing else holds it long-term.
- **Phase 1 bridge:** this repo's workflows need tokens before the Cloud broker exists, so the key is also stored as the repo secret `NEKKO_APP_PRIVATE_KEY` (with variable `NEKKO_APP_CLIENT_ID`), replacing `RUNTIME_UPDATE_APP_*`. Phase 3 removes it: workflows get tokens from Cloud through GitHub OIDC, the same way 0064's picker proves itself.

### Permissions: one App, narrowed tokens

One App means one permission list, and an installer sees all of it. We keep each feature at least privilege by **always minting installation tokens narrowed to the repositories and permissions that feature needs** (`create-github-app-token`'s `permission-*` inputs, and the `permissions` body of `POST /app/installations/{id}/access_tokens` in the broker). No code path holds the full set.

| Permission | Needed for |
| --- | --- |
| Metadata: read | Always (GitHub requires it) |
| Contents: read and write | Pushing merges and fixes; runtime update branches |
| Pull requests: read and write | Opening runtime update PRs; comments; reviews; labels on PRs |
| Issues: read and write | Labels (`needs-human`), issue comments, `/nekko` commands (PR comments are issue comments) |
| Checks: read | Reading `gate` and job results |
| Actions: read and write | Dispatching workflows; re-running a red `gate`; reading failed job logs; repo runner registration |
| Self-hosted runners (org): read and write | Org runner groups and JIT configs (CI runners) |
| Administration (repo): read and write | **Only** a personal account's repo runner (GitHub has no account-wide runners). See question 3 |
| Workflows: write | **Not requested.** Pushing a change to `.github/workflows/` stays a human's job. See question 4 |

Webhook events: `issue_comment`, `pull_request`, `pull_request_review`, `check_suite`, `workflow_run`, `workflow_job`, `push`, `installation`, `installation_repositories`.

### What moves onto it

| Today | After |
| --- | --- |
| `agent-nekko-runtime-updates` in 5 workflows | The Nekko App, narrowed per workflow |
| `nekko-cloud-mac` and 3 `nekko-runner-*` Apps | The Nekko App through Cloud's broker for fleet Macs (0064 phase P4). **Connect GitHub** with your own App stays the Free path for people without Cloud |
| Server review App (unregistered) | The Nekko App; the review runs on a fleet machine (below), not on an always-on public server |
| `@codex` with `CODEX_TRIGGER_TOKEN` | `/nekko fix` handled by a fleet machine (below). Codex code and docs are removed |

The old Apps are deleted by hand on GitHub once nothing uses them (only the owner can do that).

## 2. Cloud automations: triggers, listeners, runs

Cloud gets a small automations service inside `apps/nekko-agent-api`. Its data:

- **Trigger**: something happened. Sources: the App's webhook (`POST /hooks/github`, HMAC checked against the raw bytes, as the server's review integration already does), a schedule (cron in Cloud), a manual start (desktop, phone, CLI), and Cloud's own events (an upstream runtime release seen by a poller).
- **Listener (rule)**: `when <event + filter> then <action> on <target>`. For example: `when check_suite completed and gate failed on a ready PR into main, then repair on fleet, else github`.
- **Run**: one firing of a rule, with state `queued > dispatched > running > done | failed | gave-up`, a dedupe key (`repo + PR + head sha + kind`, the same idea as queue-repair's comment markers but in a table instead of comments), a budget counter and a timeout.

What Cloud **does not** have: a checkout, a script runtime, skills, models or provider keys. If a step needs any of those, it is dispatched.

### Targets

1. **GitHub Actions.** Cloud mints a narrowed token and calls `workflow_dispatch` (or `repository_dispatch`) with the run id as an input. The workflow does the work with Actions minutes. Cloud learns the result from the `workflow_run` webhook (matched by the run id in the run name), so nothing polls.
2. **A machine in the user's fleet.** Cloud sends a run request to one computer over the existing account channel and relay ([0128](../docs/decisions/0128-account-devices-connect-without-pairing.md)). The computer runs it as a **scheduled task** (`scheduled-task trigger`) with the skills and model its owner chose, under the same guardrails and approvals as any other background automation ([0011](../docs/decisions/0011-background-automations-wait-for-idle-on-local-models.md): it waits for idle on a local model). It gets a narrowed one-hour App token from the broker to push and comment as the bot, and reports the result back to the run.
   - **Which machine**: one the owner named, else any online fleet machine that opted in to that kind of work, picked with 0064's presence data.
   - **None online**: the run falls back to the rule's `else` target (Actions, if the work can run there without model keys) or waits, then gives up with `needs-human`.
3. **The user's own runners.** Not a target of their own: a GitHub Actions dispatch whose workflow says `runs-on: nekko-cloud-mac` lands on the fleet's Mac VMs through the existing runner path.

### Why not compute in Cloud

Running agents in Cloud means paying for CPU, GPU and model tokens on every PR of every user, and holding their provider keys. Users already have both: Actions minutes on their repos, and machines with Nekko and their models on them. Cloud only adds what neither has: a stable public address for webhooks, schedules that don't depend on a laptop being awake, and one view of every run.

## 3. The automations we have, moved onto this

### Runtime updates (stays an automation)

- **Trigger:** a Cloud poller watches the upstream runtime releases (llama.cpp, the diffusion runtime) and fires on a new tag. The 6-hourly Actions cron stays as a fallback, daily.
- **Target:** GitHub Actions, the existing `runtime-updates.yml` through its existing `repository_dispatch: runtime-release`. The script stays where it is. The PR it opens is authored by the Nekko App.

### Keeping ready PRs merging (sweeper and repair)

- **Triggers:** `check_suite` / `workflow_run` completed with `gate` red; `pull_request` opened, synchronized, labelled or marked ready; `push` to `main` (open PRs may now conflict). The Actions crons drop to hourly as a safety net.
- **Mechanical step, target GitHub Actions:** `queue-repair.yml` for that one PR (`PR=<n>`): re-arm auto-merge, re-run a flaky `gate` once, merge `main` and settle the rule-based conflicts, the baseline-failure check. Unchanged logic.
- **Judgment step (replaces Codex), target fleet:** when the mechanical step reports `needs-judgment`, Cloud dispatches a **Fix PR** run to a fleet machine. That machine checks the branch out in a worktree, gives the failure context (conflicted files, or failed jobs and their log excerpts) to a Nekko agent with the repo's `AGENTS.md`, pushes the result as the bot, and comments what it did. Budget: 3 attempts per PR and at most one per head commit, as today. Out of budget, no machine online, or the agent gives up: label `needs-human` with the reason, as today.
- Fork PRs are never pushed to and never run on a fleet machine.

### Code review (`/nekko review`)

- **Trigger:** a PR comment that starts with `/nekko review [focus]` or `/nekko approve [focus]`, from an allowlisted requester (the rules in [docs/github-app-review.md](../docs/github-app-review.md) carry over: same-repo PRs only, the exact head pinned, `approve` off by default).
- **Target:** fleet. The review logic moves from the server's webhook handler into a task a fleet machine runs, using that machine's models. That removes the need for an always-on public HTTPS server, which is what kept it from being deployed. A repo that wants reviews with no machine online can opt into an Actions target that uses its own provider secret.

### Other `/nekko` commands

`/nekko fix` (ask for the judgment step by hand) and `/nekko update` (merge `main` in; we merge, never rebase). The command list is one table in the spec, and adding one is a new rule, not new infrastructure.

### CI runners

Unchanged in shape, per 0064: fleet Macs get JIT runner configs from the broker under the Nekko App. The App's webhook also gives Cloud `workflow_job` queued events, so the picker can warm a Mac's VM before the job is assigned instead of polling.

## 4. Phases

1. **Register and switch identity** (small). Philip registers the App (the link above). Swap `RUNTIME_UPDATE_APP_*` for `NEKKO_APP_*` in the 5 workflows. Remove the Codex step from `queue-repair` (it labels `needs-human` as it does today with no secret) and its docs. Delete the old runtime App.
2. **Cloud inbox and Actions target** (medium). Webhook endpoint, rules, runs table, dispatch to Actions, `workflow_run` completion. Move runtime updates and sweeper/repair triggers onto it; slow the crons to fallbacks.
3. **Fleet target and broker** (large, shares 0064 P4). Run requests to machines over the relay, the broker's narrowed tokens, OIDC for workflows (drop the repo secret). Fix PR and `/nekko review` go live here.
4. **Fleet runners on the App** (0064 P4). Retire the per-Mac runner Apps for brokered Macs.
5. **Product surface.** The Automations tab lists Cloud rules and runs beside scheduled tasks and CI runners, on desktop, iPhone and Android, and users can write their own rules for their own repos.

## Answers (Philip, 2026-11-30)

1. **Name: `nekko-agent`.** GitHub's username policy says it does not release names for being inactive; only a valid trademark complaint can free one. So `nekko` is possible only if Nekko Labs holds a registered trademark for it and files that complaint. The command stays `/nekko`.
2. **Public.**
3. **No repository Administration.** Personal-account runners keep the bring-your-own-App path. Org runners (Self-hosted runners) stay in.
4. **No Workflows write.** A fix that needs a workflow change goes to `needs-human`.
5. **Fix PR on `nekko-agent` runs on Philip's Mac, with Sonnet 5.5 as the subagent that does the fix.**

## Registering the App

One click from Philip, on GitHub, using [URL parameters](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters) that pre-fill the form with the permissions above (the webhook stays off until phase 2's Cloud inbox exists):

`https://github.com/organizations/nekko-labs/settings/apps/new?name=nekko-agent&url=https%3A%2F%2Fnekkoagent.com&public=true&webhook_active=false&contents=write&pull_requests=write&issues=write&checks=read&actions=write&organization_self_hosted_runners=write&metadata=read&events%5B%5D=issue_comment&events%5B%5D=pull_request&events%5B%5D=pull_request_review&events%5B%5D=check_suite&events%5B%5D=workflow_run&events%5B%5D=workflow_job&events%5B%5D=push`

Then, by hand (only the owner can): **Generate a private key**, **Install App** on `nekko-agent`, and save the App's Client ID as the repo variable `NEKKO_APP_CLIENT_ID` and the key as the repo secret `NEKKO_APP_PRIVATE_KEY`. No agent ever sees the key.
