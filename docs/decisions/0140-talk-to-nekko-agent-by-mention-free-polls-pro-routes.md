---
status: accepted
date: 2026-12-02
---

# 0140. Talk to Nekko Agent by `@nekko-agent`: Free answers from your own computer by polling, Pro gets Cloud routing and sync

Proposed and accepted by Philip on 2026-12-02. Amended by [0168](0168-nekko-agent-answers-on-the-requesters-own-computers.md) (answers on the requester's own computers). Amends [0130](0130-one-nekko-github-app-and-cloud-automations-only-decide.md) (commands, and who gets Cloud routing). Spec: [Talking to Nekko Agent on GitHub and in chat apps](../../spec/automation/nekko-agent-mentions.md).

## Context

0130 made the `nekko-agent` GitHub App Nekko's one identity on GitHub and planned `/nekko review` for phase 3, with Cloud routing the command to a fleet computer. Philip asked for more than a review command:

- typing `@nekko-agent review` on a PR runs the nyaa review council;
- any other `@nekko-agent` message is a question, and it answers;
- Slack, Teams, Discord and other chat apps work the same way later;
- anyone can use it for free, but syncing through Nekko Cloud needs Pro or higher.

0130 ruled out `@` because `@nekko` notifies an unrelated GitHub account. That does not apply to `@nekko-agent`: the App owns that slug (`nekko-agent[bot]`, id 363138630), and `github.com/nekko-agent` is not a user account and cannot become one while the App holds the name. A mention of it notifies nobody.

Cloud never computes (0130), so a Free user's run has to happen on something they already have.

## Options considered

**How people address it**

1. `/nekko <command>` only (0130). Safe, but it is not how people talk to bots on GitHub, and it has no natural form for a question.
2. `@nekko-agent <command or question>`, with `/nekko` kept as a short alias for commands.

**Where Free runs**

3. GitHub Actions: a workflow file and a model key in the repo, with Cloud swapping the workflow's OIDC token for an App token. Works with every computer off, but needs a key in GitHub and a file in every repo.
4. The user's own computer, polling GitHub for mentions while Nekko Agent is running. Nothing to add to the repo; runs on that computer's models and subscriptions; only answers while that computer is on, and within a poll interval.
5. Both.

**What a question may do**

6. Thread and diff only, no checkout.
7. A read-only checkout of the code: read and search, never push, never run the repo's scripts.

## Decision

2, 4 and 7.

- **`@nekko-agent` is how you talk to it.** A new comment on an issue or PR whose line starts with `@nekko-agent` is a request. The first word after it picks a command: `review [focus]` (the nyaa council: `nyaa:cr`, else `vaizer:cr`, else the built-in `review`), `approve [focus]` (off unless the repo opts in, as in [the review integration](../github-app-review.md)), `fix`, `update` and `help`. Anything else is a question. `/nekko <command>` at the start of a comment still works for the commands.
- **Only people with write access can ask.** The comment's author association must be `OWNER`, `MEMBER` or `COLLABORATOR`. Bots, edited comments and comments from before the trigger was turned on are ignored. Anyone else gets nothing, not even a refusal, so a public repo cannot be used to spend its owner's tokens.
- **A question is read-only.** It gets the thread plus a read-only checkout (the PR head, or the default branch for an issue). The agent may read and search; it may not run commands from the repo, write files or push. Changing code takes an explicit `@nekko-agent fix`. On a fork PR it answers from the thread and the diff only, without a checkout, and `review`, `fix` and `update` refuse with one line.
- **One reply per request.** Picking a request up adds an `eyes` reaction to the comment, which also serves as the claim: GitHub answers `201` to the reaction that created it and `200` to a repeat, so only the machine that got `201` runs it. The answer is one comment carrying `<!-- nekko-agent:reply:<comment id> -->`, edited in place if the run is retried.
- **Free: your own computer polls.** Anyone can install the App. With the GitHub connector connected, turning on the **Answer @nekko-agent** automation for a repo makes that computer poll its comments about once a minute while Nekko Agent runs, and answer with that computer's models. Replies post as `nekko-agent[bot]` when the computer is signed in to a Nekko Cloud account (Free is enough) and Cloud's token broker can mint a token narrowed to that repo; otherwise they post as the connected GitHub user. Nothing about the run leaves that computer.
- **Pro and Enterprise: Cloud routes and syncs.** Cloud takes the App's webhooks for installations linked to a Pro or Enterprise account, so a request starts within seconds on any online computer of the account (or the organization's fleet) that opted in, not only the one polling. The run's chat syncs to the account's other devices like any chat. Computers of an account Cloud covers stop polling those repos. With no computer online the request waits (up to a rule's limit) and then gets a one-line reply saying so.
- **Chat apps use the same shape.** Each surface (GitHub first; Slack, Teams, Discord later) is an adapter that turns an event into `{ surface, place, thread, requester, trusted, text }` and posts a reply. One parser picks the command, one handler runs it on a computer. Free uses the existing connector polls (Slack, Discord and Teams triggers already poll); Pro has Cloud receive each platform's events and route them the same way. Each platform needs its own app registration, done when that surface is built.

## Consequences

- Nekko on GitHub becomes conversational, and the Free version needs no Cloud plan, no repo secret and no workflow file: just the App, a connected GitHub account and a running Nekko Agent.
- Free answers are only as available as the user's computer, and arrive within the poll interval. That is the upgrade reason for Pro, along with sync.
- Two computers polling the same repo can both see a request; the reaction claim settles it only when both post as the same identity (the bot). Two Free users posting as themselves can both answer until the broker serves Free accounts. Accepted for the first version.
- Cloud's broker mints tokens for Free accounts too. It costs one GitHub API call per run and no compute, and keeps the one-bot identity of 0130.
- Cloud must link an installation to an account before routing its webhooks: the App's setup URL returns to Cloud, which checks with the installer's GitHub sign-in that they can administer it.
- We were wrong if Free users mostly have no computer on when teammates ask (then add option 3, Actions, as a Free target), or if read-only questions prove too weak to be useful (then let a question ask to run the repo's tests, behind an approval).
