---
title: "Talking to Nekko Agent on GitHub and in chat apps"
area: automation
---

# Talking to Nekko Agent on GitHub and in chat apps

**Status: `[partly implemented]`: Free works end to end on one computer (phases 1 and 2), not yet run against live GitHub.** Decision: [0140](../../docs/decisions/0140-talk-to-nekko-agent-by-mention-free-polls-pro-routes.md), which amends [0130](../../docs/decisions/0130-one-nekko-github-app-and-cloud-automations-only-decide.md). The App itself: [The Nekko GitHub App and Cloud automations](nekko-github-app-and-cloud-automations.md).

## What it is for

You mention Nekko Agent where the work is being discussed and it answers there. On a pull request, `@nekko-agent review` runs the nyaa review council and posts the verdict. Anything else you write to it is a question, and it answers from the code. Later the same works in Slack, Teams, Discord and other chat apps.

## User intent

- **Mention it.** A new comment on an issue or PR with a line starting `@nekko-agent` is a request. `/nekko <command>` at the start of a comment is a short alias for the commands.
- **Commands:**

  | You write | It does |
  | --- | --- |
  | `@nekko-agent review [focus]` | Runs the nyaa council (`nyaa:cr`, else `vaizer:cr`, else the built-in `review`) on the PR and posts one review comment. Focus is optional. |
  | `@nekko-agent approve [focus]` | As review, and approves only when the repo opted in and the verdict is a clean approve of the exact head. |
  | `@nekko-agent fix` | Fixes the PR (conflict or red checks) and pushes to its branch, as queue repair's hand-off does. |
  | `@nekko-agent update` | Merges the base branch into the PR (merge, never rebase). |
  | `@nekko-agent help` | Lists these. |
  | `@nekko-agent <anything else>` | A question. It answers from the thread and a read-only checkout of the code. |

- **Only people with write access** (author association `OWNER`, `MEMBER` or `COLLABORATOR`) can ask. Everyone else, bots, and edits of old comments are ignored silently.
- **It shows it heard you.** An `eyes` reaction on your comment when a computer picks it up, then one reply comment. A retry edits that reply instead of adding another.
- **Questions never change anything.** It may read and search the code; it does not run the repo's commands, write files or push. To change code, ask for `fix`.
- **Fork PRs:** every request but `help` gets a one-line reply saying it works on branches of this repository, and the fork is never checked out. `[planned]` Questions on fork PRs answered from the thread and the diff.

## Free and Pro

- **Free, for anyone.** Install the `nekko-agent` App on your repos, connect GitHub in Nekko Agent, and turn on **Answer @nekko-agent** for the repos it should watch. That computer checks for new requests about once a minute while Nekko Agent is running and answers with its own models and subscriptions. Replies come from `nekko-agent[bot]` when the computer is signed in to Nekko Cloud (a Free account is enough), else from your GitHub account. The run stays on that computer.
- **Pro and Enterprise: instant, any computer, synced.** Nekko Cloud receives the App's events for your linked installations, so a request starts within seconds on whichever of your computers (or your organization's fleet) is online and opted in. The run's chat syncs to your other devices, phone included. With no computer online, the request waits and then gets a one-line reply saying none was available.
- Nekko Cloud never runs the model or checks out the code on either plan.

## Chat apps `[planned]`

Slack, Teams and Discord work the same way: mention the Nekko app in a channel or thread, and it answers in the thread. Free polls through the connectors you already connected; Pro has Cloud receive the events and route them. Each app is registered when its surface is built.

## Never changes

- Nobody without write access can make it spend the owner's tokens.
- A question never pushes, never runs the repo's scripts and never writes to the checkout.
- Fork code is never checked out or run on anyone's computer.
- The bot never pushes changes to `.github/workflows/` (0130).

## Phases

1. `[implemented 2026-12-02, #3931; scripted-HTTP and parser tests, not yet polled live]` The `github_mention` poll source and its parser (new requests, write-access only, commands and questions). It is an event a GitHub connector trigger can listen for ([the GitHub sources](workflows-procedural-automation.md)); nothing answers it until phase 2.
2. `[implemented 2026-12-02, #3931; engine tests run the real template through a fake host; not yet run against live GitHub or a real model]` The **Answer @nekko-agent** automation template (`answer-nekko-agent-mentions`): a `github_mention` trigger polling every minute; `github.claimComment` adds the eyes reaction and ends the run quietly when it was already there; `help`, fork PRs, `fix`/`update` and a review asked on an issue get a one-line reply; `review`/`approve` run the picked skill (nyaa first) in a checkout of the PR head; a question runs as a prompt step allowed only `Read`, `Grep` and `Glob`; one reply per request through `github.upsertPRComment` with the marker `nekko-agent:reply:<comment id>`. Every GitHub write carries `asBot`, so it posts as the bot once phase 3 is in, else as the connected GitHub user. Branching uses a new step condition, `when` ([the step kinds](workflows-procedural-automation.md)). Not yet: `fix` and `update` (they reply that they are not available), `approve` approving (it reviews only), the thread as context for a question, and showing a step's `when` in the editor.
3. `[implemented]` Cloud's token broker for signed-in computers (Free accounts included): replies as `nekko-agent[bot]`.
4. `[planned]` Pro: Cloud webhook inbox, installation linking, routing to an online computer, and the run's chat syncing (0130 phases 2 and 3).
5. `[planned]` Slack, then Teams and Discord, as surfaces of the same handler.
