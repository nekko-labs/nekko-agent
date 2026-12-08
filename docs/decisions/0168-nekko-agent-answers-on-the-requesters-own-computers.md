---
status: accepted
date: 2026-12-08
---

# 0168. `@nekko-agent` answers on the requester's own computers, routed by Nekko Cloud first

Proposed and accepted by Philip on 2026-12-08. Amends [0140](0140-talk-to-nekko-agent-by-mention-free-polls-pro-routes.md) (who may ask, and where it runs). Spec: [Talking to Nekko Agent on GitHub and in chat apps](../../spec/automation/nekko-agent-mentions.md).

## Context

0140 answered any commenter with write access, from whichever computer polled the repo, so the repo owner's computer and models paid for every teammate's question. Philip asked for Nekko Agent to respond "based on who asks and how they have it connected": only when the author is signed in with Nekko Agent, on the next available machine of their fleet.

A polling computer cannot know whether a commenter has a Nekko account; only Nekko Cloud can, and only if it sees the comment. The App already sends events to a webhook when one is set. The Cloud API has no way to push to a computer (the relay is end to end between devices; the API is not a party to it).

## Decision

- **The requester's computers do the work, never anyone else's.** A request is identified by the comment author's GitHub user id (the number, not the login, which can change).
- **First: Nekko Cloud routes to the requester's fleet.** The App's `issue_comment` webhook reaches Cloud (`POST /hooks/github`, HMAC checked on the raw bytes). Cloud parses the request with the same rules as the poller (0140), looks the author up among accounts with a **linked GitHub identity**, checks write access as the broker does, and offers the request to the requester's computers that turned **Answer @nekko-agent** on. Cloud claims it with the bot's `eyes` reaction, so no other computer runs it.
- **Computers wait for work by long-poll.** An opted-in computer holds `GET /v1/nekko-app/offers` open (about 25 seconds, then again). That is also its presence: a computer holding the poll is online and willing. Cloud offers each request to the best waiting computer: idle first (no chat replying, nobody at the keyboard, the same rule as the phone's free-computer pick), then one with a clone of the repo, then the one used least recently. The computer accepts within 15 seconds and renews a lease while it works; a missed accept or a lapsed lease moves the offer to the next computer. Replies are keyed by comment id, so a request is answered once.
- **Second: the requester's own listener.** With no fleet computer available, Cloud leaves the request unclaimed, and a computer of the requester's that polls the repo with the automation (0140) answers it. A polling computer now answers **only its owner's** mentions: the comment author must be the GitHub account its connector belongs to.
- **Neither: one friendly reply a day.** If after a grace period (longer than the poll interval) nobody has picked the request up and the requester has no active Nekko Cloud account or no listener, the bot replies at most once a day per person: a short note that they can set up Nekko Cloud or turn on the automation on their computer, with a link to each. Nothing else is said to that person until the next day.
- **Signing in resumes the request.** The Nekko Cloud link carries the pending request. Signing in with GitHub links the identity and sends the waiting request to the person's fleet (or tells them to turn a computer on, keeping it for a day).
- **Plan:** routing needs an active Nekko Cloud account, Free included; Cloud only makes a few API calls per request. Syncing the run's chat to other devices stays Pro (0140). Philip's answer ("see last response") was read this way; change this line if Pro was meant.

## Consequences

- Nobody's computer or model subscription is spent on someone else's question.
- Cloud becomes the first stop for every mention on a repo with the App's webhook on. A Cloud outage falls back to the requester's polling computer, if they have one.
- Accounts gain a linked GitHub identity (user id and login), shown under the account with a way to unlink it.
- The App needs its webhook switched on (URL and secret), and the secret is a Cloud secret.
- Requests from people with write access but no Nekko account get at most one reply a day, so a busy repo is not flooded.
- We were wrong if people expect a teammate's or the org's computers to answer for them (then add org fleets as a fallback, as 0140 planned), or if the long-poll keeps too many idle connections open on Cloud (then move offers onto the relay channel).
