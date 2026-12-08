---
title: "Talking to Nekko Agent on GitHub and in chat apps"
area: automation
---

# Talking to Nekko Agent on GitHub and in chat apps

**Status: `[partly implemented]`: Free works end to end on one computer (phases 1 and 2), not yet run against live GitHub.** Decisions: [0168](../../docs/decisions/0168-nekko-agent-answers-on-the-requesters-own-computers.md) (who it answers and where it runs), which amends [0140](../../docs/decisions/0140-talk-to-nekko-agent-by-mention-free-polls-pro-routes.md), which amends [0130](../../docs/decisions/0130-one-nekko-github-app-and-cloud-automations-only-decide.md). The App itself: [The Nekko GitHub App and Cloud automations](nekko-github-app-and-cloud-automations.md).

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

- **It answers you on your own computers.** A request runs on the computers of the person who wrote it, never on the repo owner's or a teammate's, so nobody's models or subscriptions pay for someone else's question. The asker needs write access to the repo (author association `OWNER`, `MEMBER` or `COLLABORATOR`) and either a Nekko Cloud account with GitHub linked or a computer of their own listening for their mentions. Bots and edits of old comments are ignored.
- **It shows it heard you.** An `eyes` reaction on your comment when a computer picks it up, then one reply comment. A retry edits that reply instead of adding another.
- **Questions never change anything.** It may read and search the code; it does not run the repo's commands, write files or push. To change code, ask for `fix`.
- **Fork PRs:** every request but `help` gets a one-line reply saying it works on branches of this repository, and the fork is never checked out. `[planned]` Questions on fork PRs answered from the thread and the diff.

## Who answers, in order `[designed, 0168]`

1. **Your fleet, through Nekko Cloud.** With a Nekko Cloud account (Free is enough) and GitHub linked to it, Cloud sees your mention within seconds through the App's webhook and hands it to the best of your computers that turned **Answer @nekko-agent** on: one that is idle (no chat replying, nobody at the keyboard), then one that already has the repo, then the one used least recently. If that computer does not take it within 15 seconds, or stops partway, the next one does. Cloud adds the eyes reaction when it hands the request over. Syncing the run's chat to your other devices is Pro.
2. **Your own listening computer.** With no fleet computer available (or no Cloud account), a computer of yours that runs the **Answer @nekko-agent** automation for that repo picks your mention up on its next check, about once a minute. It only answers mentions written by the GitHub account its GitHub connector belongs to.
3. **Neither.** If nothing picks the request up within a few minutes, the bot replies once (at most once a day per person) with a short note and two links: set up Nekko Cloud, or turn on the automation on your computer. Signing in to Nekko Cloud from that link links your GitHub and sends the waiting request to your computers, or keeps it for a day until one is on.

Replies come from `nekko-agent[bot]` when the answering computer is signed in to Nekko Cloud, else from your GitHub account. Nekko Cloud never runs the model or checks out the code.

## Chat apps `[planned]`

Slack, Teams and Discord work the same way: mention the Nekko app in a channel or thread, and it answers in the thread. Free polls through the connectors you already connected; Pro has Cloud receive the events and route them. Each app is registered when its surface is built.

## Never changes

- Nobody can make it spend another person's computers, models or tokens: it only runs on the asker's own.
- A question never pushes, never runs the repo's scripts and never writes to the checkout.
- Fork code is never checked out or run on anyone's computer.
- The bot never pushes changes to `.github/workflows/` (0130).

## Phases

1. `[implemented 2026-12-02, #3931; scripted-HTTP and parser tests, not yet polled live]` The `github_mention` poll source and its parser (new requests, write-access only, commands and questions). It is an event a GitHub connector trigger can listen for ([the GitHub sources](workflows-procedural-automation.md)); nothing answers it until phase 2.
2. `[implemented 2026-12-02, #3931; engine tests run the real template through a fake host; not yet run against live GitHub or a real model]` The **Answer @nekko-agent** automation template (`answer-nekko-agent-mentions`): a `github_mention` trigger polling every minute; `github.claimComment` adds the eyes reaction and ends the run quietly when it was already there; `help`, fork PRs, `fix`/`update` and a review asked on an issue get a one-line reply; `review`/`approve` run the picked skill (nyaa first) in a checkout of the PR head; a question runs as a prompt step allowed only `Read`, `Grep` and `Glob`; one reply per request through `github.upsertPRComment` with the marker `nekko-agent:reply:<comment id>`. Every GitHub write carries `asBot`, so it posts as the bot once phase 3 is in, else as the connected GitHub user. Branching uses a new step condition, `when` ([the step kinds](workflows-procedural-automation.md)). Not yet: `fix` and `update` (they reply that they are not available), `approve` approving (it reviews only), the thread as context for a question, and showing a step's `when` in the editor.
3. `[implemented]` Cloud's token broker for signed-in computers (Free accounts included): replies as `nekko-agent[bot]`.
4. `[planned, 0168]` A linked GitHub identity on Nekko Cloud accounts (user id and login, from signing in with GitHub or **Link GitHub** under the account), shown with Unlink.
5. `[planned, 0168]` The webhook inbox: `POST /hooks/github` with the App's webhook secret, the shared request parser, the requester lookup and write-access check, the pending-request record, and the once-a-day reply with its resume link.
6. `[implemented 2026-12-08, #4488; unit tests for the client, the loop's decisions and the engine scenario; not run against the deployed Cloud API or live GitHub]` **Computer side.**
   - **Owner-only poll.** The `github_mention` poll looks up the GitHub account its connector token belongs to (`GET /user`, cached in `pollState` with a tag of the token, so reconnecting as another account looks it up again) and fires only for that account's comments, matched by GitHub user id. Unknown owner: nothing fires.
   - **Offer loop.** Signed in to Nekko Cloud with at least one enabled Answer workflow whose `github_mention` trigger names a repo, the daemon waits on `GET /v1/nekko-app/offers?wait=25&repos=&idle=` (idle: `activity:state` says nobody is using the computer). It ignores an offer for a repo it does not serve, accepts within the window, dispatches the same event the poll would make (`kind: connector`, `connector: github`, the repo, the snake_case payload) with `claimed: "true"`, renews the lease every 30 s, and reports `answered` only when a workflow ran and succeeded, else `failed` with the reason. Failed polls back off (2 s doubling to 60 s; 5 minutes when Cloud says the Nekko App is off for the account).
   - **The claim step is skipped for an offered request** (`when` on `{{trigger.claimed}}`): Cloud already added the bot's reaction.
7. `[planned]` The run's chat syncing to other devices (Pro).
8. `[planned]` Slack, then Teams and Discord, as surfaces of the same handler.
