---
title: "Web tasks: the agent works in a browser for you"
area: agents
---

# Web tasks

`[first part implemented 2026-12-29: one approval per task, the task's sites, and stops that ask before paying, typing a password, sending, deleting, running a script or acting on another site; engine and bridge unit-tested against scripted pages; not yet run against a live site or a live model. Kept sign-ins, hand-over, downloads, the task and stop cards, the reasons, the phone, settings, usage reports and screen control are planned, see Status]`

**User intent (Philip, 2026-12-27):** "I want to add functionality for models to be able to utilize a browser and do work on behalf of the user."

**Decisions (Philip, 2026-12-28 and 2026-12-29):**

- Build the agent's own browser with the person's sign-ins kept first. Screen control (any app, not only the browser) is also wanted, as a beta that is off by default.
- Paying and passwords always stop and ask, in every mode, YOLO included.
- "We should have analytics around this, especially to understand if we're doing the things the user wants or something else. Understanding why a user doesn't want to pay is important (did we do something wrong, not what they want, etc)."
- A download asks each time, with a choice to always download without asking, or at least to always save safe files.
- Sign-ins stay on the one computer.
- Free, and part of the beta.
- The name is **Web tasks** for now and may change.

## What it is for

A person asks for something that lives on websites: "get November's invoices from Vercel, Fly and PostHog and put them in Accounting". The agent does it in a browser inside the app, on the person's own computer, with whichever model the chat uses. A local text-only model can do it, because the browser gives the model a page as a list of its controls (`snapshot`) and needs no screenshots.

The browser tool already existed ([In-app browser automation](../chat/chat-isolation-and-prompt-customization.md)): an isolated Chromium window per chat, never the person's own browser. Before web tasks every single action asked for approval, so a task of fourteen steps asked fourteen times.

## One approval for the task

- The agent declares the task before it starts: `browser` with `action: "task"`, a `goal` (one plain sentence, at most 300 characters) and `sites` (1 to 10 hosts).
- The person is asked once. The prompt gives the goal, the sites, and says what will still ask.
- After that, steps on those sites run without asking.
- A site covers its subdomains (`fly.io` covers `www.fly.io` and `api.fly.io`), nothing else. A site is a host: a registry such as `com` or `co.jp` is refused, because it would cover every site under it. `localhost` and an IP address match exactly.
- Each site must be one Settings > Connections allows for web tools, as for any page the agent opens.
- The task ends when the agent closes the browser, when a new task is declared, when the chat is forgotten, or after 30 minutes with no browser action. The next action then asks again.
- A chat with no task behaves as before: each action asks, by the chat's mode.

## Stops

A stop is a step the browser will not take until the person has been asked. **The app decides what a stop is, never the model.** The desktop bridge looks at the element a step is about to touch and answers with a stop instead of acting; the engine asks; only then is the step sent again, marked confirmed, and the bridge checks it is still the same kind of step before taking it. The model cannot mark a step confirmed or add a site itself: both fields are dropped from what it sends.

| Stop | When | Who is asked |
| --- | --- | --- |
| Paying | A button that says it spends money (pay, buy, purchase, place order, donate, add funds, and the Japanese equivalents); any confirm, continue or submit button on a form that takes a card, or at a checkout address; Enter in such a form; typing into a card field; a script on such a page | Every mode, YOLO included |
| Password | Typing into a password field | Every mode, YOLO included |
| Sending | A button that sends, posts, publishes, replies or invites | The chat's mode |
| Deleting | A button that deletes, removes, revokes, unsubscribes, or cancels a plan or account | The chat's mode |
| Script | `evaluate`, which runs script in the page | The chat's mode |
| Another site | Acting on a page whose host is not one of the task's sites, or opening one | The chat's mode. Agreeing adds the site to the task. |

- "The chat's mode" means it asks in Ask and Guardrails and is approved without asking in YOLO.
- Paying and passwords are asked the way a paid cloud picture is: never skipped, and refused outright in an unattended run (an automation or a workflow), whatever its tool policy allows.
- Outside a task each step has already been asked, so only paying and passwords ask a second time.
- When the person says no, nothing is done and the model is told not to try the step another way.
- Reading never stops: `inspect`, `snapshot`, `extract`, `scroll`, `wait`, `screenshot`, `tabs` and `logs`. Reading a page of another site is not acting on it.
- The prompt says what would happen in plain words: `This would spend money: click "Pay $11.40 now" on fly.io.`

### What the stops can and cannot promise

The stops are judged from the page as it is: the words on a button, the type of a field, whether a form or a payment provider's frame takes a card, and the address. They catch the ordinary cases on ordinary sites, in English and Japanese.

- A page that sets out to disguise what a button does can defeat them. The list of sites is the outer boundary: an untrusted page cannot move the agent to act on a site the person did not approve without a stop.
- A site that charges a saved card behind a button with no payment words, on a page with no card fields and no checkout address, is not caught.
- Other languages are not covered yet.
- A ref the last snapshot did not list cannot be read; on a page where money can be spent, pressing one is treated as paying.
- A threat review (prompt injection from page text, what kept sign-ins expose) comes before sign-ins are kept.

## Privacy and security

- Everything runs on the person's computer. No cloud browser is used.
- Page content goes only to the model the chat uses.
- The audit trail records that a stop was asked and how it was answered, never the prompt (it quotes labels and sites).
- The browser itself is unchanged in this part: sandboxed, per chat, storage not kept, downloads, popups and device permissions denied.

## Status

Implemented:

- The `task` action, its one approval, the task's sites and its 30 minute limit (`crates/nekko-web/src/web_task.rs`, `browser.rs`).
- Stops, found in the desktop bridge (`apps/desktop/src/main/agentBrowserStops.ts`) and asked by the engine.
- An approval that asks in every mode for the built-in tools (`Approver::approve_always`).

Planned, each its own change:

- **Sign-ins kept, and hand-over.** One browser profile kept on this computer; the agent hands the window to the person to sign in, and nothing on the page reaches the model while they type. Never synced.
- **Downloads.** Ask each time, with "always from this site" and "always save safe files" (documents, images and spreadsheets from a site in the task). Apps, installers, scripts and archives always ask.
- **The task and stop cards.** The plan as a card with its sites, the stop as a card that shows the step, and a live view with Pause and Take over.
- **Why not.** After a stop is skipped, one optional tap: I didn't ask for this, wrong amount or item, I'll do it myself, not now, I don't trust it with this.
- **Usage reports.** For people who have reports on: tasks started and ended, stops and how they were answered, the reason when one is given, take-overs. Fixed choices and counts only, with the kind of site and never its name, an amount, page text or the task's words.
- **Phone.** A stop arrives as a notification and can be approved or skipped there.
- **Settings > Browser.** The sites the agent is signed in to, a rule for each (including never use), sign out of one or all, and the download choice.
- **Screen control (beta).** Off by default, limited to apps the person picks, with the same stops.
