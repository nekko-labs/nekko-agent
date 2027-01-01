---
title: "Web tasks: the agent works in a browser for you"
area: agents
---

# Web tasks

`[implemented 2026-12-29: one approval per task, the task's sites, and stops that ask before paying, typing a password, sending, deleting, running a script or acting on another site. Implemented 2026-12-30: sign-ins kept on this computer, the sign-in window handed to the person, signing out; downloads that ask before a file is kept, and the engine's side of the standing download choices. Engine and bridge unit-tested against scripted pages, a scripted window and scripted downloads; not yet run against a live site, a live model or a real window. The prompts are drawn as cards on the desktop, with the reasons for a no and the buttons that set a standing download choice. Watching the browser, Pause and Take over, the reasons, the phone, settings, usage reports and screen control are planned, see Status]`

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

### Other tools during a task

- While a chat has a web task, `fetch_url` to a host that is not one of the task's sites asks first, the way a site outside the task does: by the chat's mode, so YOLO does not ask. The prompt names the address and the host and says a request can carry what the agent read out.
- Approving it lets that one request go. It does not add the host to the task.
- A fetch to one of the task's sites, and any fetch once the task has ended, follows the usual fetch rules.
- Checking does not count as using the task, so fetching cannot keep a task alive.
- Not covered: a redirect from a fetched page to another host, and connectors.

## Sign-ins

**User intent (Philip, 2026-12-28):** sign-ins are kept, and stay on the one computer.

- **One kept browser.** A chat with an approved task works in one browser profile that keeps cookies and site storage on disk, on this computer, under the app's own data. Sign in to a site once and later tasks find it signed in. It is never synced and never sent anywhere.
- **Only inside a task.** A chat without a task keeps its own private, in-memory browser as before, and cannot see the kept sign-ins. When a task starts, the pages the chat had open are closed; nothing carries over in either direction.
- **The person signs in, not the model.** The agent opens the site's sign-in page and calls `sign_in`. The person is asked first, in every mode, with the site named: `Nekko needs you to sign in to fly.io.` Then the browser window is shown to them, titled with the site it is on.
- **Nothing sees the window while they have it.** Until they close it, every browser action and every capture of that window is refused: no page text, no snapshot, no screenshot reaches the model. Closing the window hides it and gives it back; the tool call returns then. After 10 minutes, or if the turn is stopped, the window is taken back.
- **Only a page of the task can be handed over.** `sign_in` is refused unless the tab is on one of the task's sites, so a page cannot have itself presented for a password under another site's name. The window has no address bar; its title is set by the app and follows the page's site if it moves (to a single sign-on provider, say).
- **A typed password still stops.** If the model tries to type into a password field itself, the password stop asks as before.
- **No scripts where sign-ins are.** `evaluate` is refused in the kept browser: a script can read a signed-in page's tokens and return them to the model. Pages are read with `snapshot`, `extract` and `inspect`.
- **A signed-in site outside the task always asks.** Opening or acting on a site that is not part of the task follows the chat's mode, except when the kept browser is signed in there: then it asks in every mode, YOLO included, and the prompt says so.
- **Signing out.** `sign_out` forgets one site's sign-in (cookies and stored data for the site and its subdomains) or every site's, after asking by the chat's mode. A Settings page for this is planned; until then the person asks the agent.

Limits known today:

- Sites that sign in through a pop-up window do not work: pop-ups are denied.
- Some providers refuse to sign in to an embedded browser.
- Cookies are protected on disk the way Chromium protects them on each OS (the keychain on macOS, DPAPI on Windows; on Linux it depends on the desktop's keyring).
- What a signed-in page shows goes to the model the chat uses, like any page the agent reads.

## Downloads

`[implemented 2026-12-30: holding, asking, saving, the standing choices and the buttons on the download card that set them. A choice is seen and taken back in Settings > Browser]`

A page of a web task may start a download: an invoice, an export, a receipt.

- **Nothing reaches the person's folders without a yes.** The file arrives in a private holding folder under a random name, where nothing opens it. Nekko asks: the file's name, its size, the site, and the folder it would go to. Yes moves it into the chat's folder. No deletes it, and the agent is told not to fetch it another way.
- **It asks in every mode**, YOLO included, like paying. An automation or workflow running unattended is refused.
- **Standing choices.** The person can choose to always save safe files, or to always save them from one site. Safe files are documents, images and spreadsheets (PDF, text, CSV, Word, Excel, PowerPoint and their open formats, and common pictures), from a page on a site of the task. With a choice set those are saved without asking, and the audit trail says a download rule answered.
- **What always asks.** Programs, installers, scripts, archives, macro documents, web pages and anything without a known extension ask every time, whatever is set. The kind is judged from the last extension of the name, so `invoice.pdf.exe` is a program.
- **A download never replaces a file.** A name that is taken gets a number: `invoice (2).pdf`. The name comes from the site, so it is reduced to a plain file name first: no folders, no leading dot.
- **Limits.** Three downloads may wait for an answer at once and a file over 1 GB is refused. Closing the browser cancels what is still held. A chat without a task refuses every download, as before.

Limits known today:

- The kind of a file is judged by its name, not its contents. A harmful file named `.pdf` is saved like a PDF; nothing here opens or runs what it saves.
- The file is fetched before the person answers, as a browser does while it shows its own prompt. Declining deletes it.
- A standing choice is set from the download card and taken back in Settings > Browser.

## The prompts as cards

`[implemented 2026-12-30 on the desktop chat: captured in a hidden window, not yet used with a live task. Other surfaces (the phone, the command line, messaging bridges) still show the sentence]`

Each web task prompt says what it is about, so the person reads a card and not a sentence with a command under it.

- **The task.** Its goal, its sites as chips, and one line on what still asks. Start, or Not now.
- **A stop.** What the step would do as the title ("This would spend money"), the exact step (`click "Pay $11.40 now"`), and the site. Paying, a password, and a site the browser is signed in to are marked with a red edge. Allow, or Skip this step.
- **A download.** The file, its size, the site and the folder. Save, or Don't save. A file a standing choice can cover also offers "Always from this site" and "Always save safe files"; the choice is saved before the file is released, and shows in the setting.
- **Signing in.** What the window is for and that Nekko cannot see it. Open the sign-in window, or Not now.
- **No "allow all".** A card never offers to stop asking for the rest of the chat. The task is the wide approval; what stops inside one is asked each time.
- **Paying and passwords are never one keypress away.** Y approves the other cards; on these two it does nothing. N and Esc always say no.
- **Why not.** Under the buttons, one optional tap says no with a reason: I didn't ask for this, Wrong amount or item, I'll do it myself, Not now, I don't trust it with this. Each card offers only the reasons that can be true of it. The reason is one of these fixed five; it goes into the chat's audit trail and the agent is told in fixed words, so it can ask what was wanted instead of trying again. Anything that is not one of the five is dropped by the engine and never reaches the model.
- A prompt the app does not recognise (a newer engine, a damaged message) shows as the plain prompt.

## Pause and take over

While a chat has a web task open, a strip above the composer names the site the browser is on and gives the person two controls. They are the person's own: the model has no way to press them, so a page cannot ask for them.

| The strip says | Controls | What happens |
| --- | --- | --- |
| Web task, with the site | Pause, Take over | The agent is working |
| Web task paused | Resume, Take over | Every step is refused until Resume. The model is told the person paused and to wait, not to try another way |
| You have the browser window | Hand back | The task's window is shown to the person to drive. Nothing reads, drives or captures it meanwhile |
| Sign-in window open | None | Closing the sign-in window ends it |

- Take over shows the same window the agent was using, titled with the site, "You are driving" and "Nekko cannot see this window". Closing the window hands it back, the same as Hand back.
- After a hand back, the first step tells the model once that the person had the window and the page may have changed, so it looks before acting.
- Stops still apply after a hand back: what the person did in the window is theirs, what the agent does next is asked as before.
- The strip asks the window shell every 2 seconds while a turn runs or a task is open, and not otherwise. It shows nothing for a chat with no task.
- Desktop only. The Local Web UI and the phone do not have the strip.
- Not built yet: a live view of the browser beside the chat, and an address strip drawn by the app inside a handed-over window (the site is in the window's title).

## On the phone

`[implemented 2026-12-30 in the engine's card for both phones; unit-tested, not seen on a device. The phone's own screens still show the prompt as a sentence, and cannot give a reason for a no]`

A web task's prompt reaches a paired phone like any approval: a notification, the Live card, and Approve or Deny there. The card now says what kind of step is waiting in fixed words: Start a web task, Spend money, Type a password, Send or post, Delete or cancel, Run a script in a page, Use another site, Save a file, Sign in on your computer. Android shows these complete actions directly rather than treating them as tool names. End-to-end delivery to a paired phone remains unverified.

- The card never carries the site, the amount, the file or the goal. It travels through the relay and the push service as plain text, so only the kind goes.
- iPhone and Android read the same card, so both change together.
- Signing in still happens in a window on the computer; the phone can only allow the window to open.

Planned: the prompt as a card inside the phone apps, and the reasons for a no there.

## Settings > Browser

`[implemented 2026-12-30 on the desktop: the panel is captured in a hidden window from made-up data; the list and sign out are tested against a scripted cookie jar, not a real profile]`

Under Settings > Safety, a Browser panel for the agent's own browser.

- **Signed-in sites.** Every site the kept browser holds something for, with Sign out for one and Sign out of all. Signing out closes the browser's open pages first. The list is read on this computer only: the Local Web UI and a phone say to open the app on the computer.
- **Never use.** Sites a web task may not open. Like download permissions, this list stays on this computer and does not sync. A task that names one, or names a site that would cover one, does not start, and a step that would go to one mid-task is refused without asking: the agent is told the person blocked it and not to reach it another way. A site covers its subdomains. "Never use" on a signed-in site also signs it out.
- **Downloads.** Save safe files without asking, on or off, and each "always from this site" choice with Ask again to take it back.
- These are app settings a phone cannot change.

Limits known today:

- The list shows sites with a cookie in the kept browser, which is wider than "signed in": a site visited without signing in appears too.
- The never-use list is read when a turn starts, so a site added mid-turn applies from the next message.
- A site reached only through another tool (`fetch_url`, a connector) is not covered by Never use.

## Usage reports

`[implemented 2026-12-30: the engine queues the event; unit-tested. Not yet seen arriving in PostHog, and no dashboard yet]`

For people who have usage reports on, each web task prompt sends one event, `web_task_prompt`: the kind of prompt, the kind of stop, how it was answered, who or what answered (the person here, a phone, the chat's mode, a download choice, a workflow's policy), and the reason for a no when one was tapped. A task also sends how many sites it named.

- It never carries a site, an amount, a file name, a folder, the goal or anything a page said. The event is built from fixed words; the prompt's own details are not copied.
- The questions it answers: how often a step is refused and for which kind, how often the reason is "I didn't ask for this" or "Wrong amount or item" (the agent did the wrong thing) against "Not now" or "I'll do it myself" (the person's choice), and how often a task is approved at all.
- With reports off nothing is queued.

Not reported yet: the kind of site (shopping, billing, mail), a task ending, and a take-over.

### What the stops can and cannot promise

The stops are judged from the page as it is: the words on a button, the type of a field, whether a form or a payment provider's frame takes a card, and the address. They catch the ordinary cases on ordinary sites, in English and Japanese.

- A page that sets out to disguise what a button does can defeat them. The list of sites is the outer boundary: an untrusted page cannot move the agent to act on a site the person did not approve without a stop.
- A site that charges a saved card behind a button with no payment words, on a page with no card fields and no checkout address, is not caught.
- Other languages are not covered yet.
- A ref the last snapshot did not list cannot be read; on a page where money can be spent, pressing one is treated as paying.
- Text on a page can still try to steer the model. What holds is outside the model: it cannot leave the task's sites, reach a signed-in site outside the task, pay, type a password, or run a script in the kept browser without the person. It can still misread, or send something within a site of the task when the chat's mode approves sending. The [threat review](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/web-tasks-threat-review-2026-12-30.md) is in the private team repo.

## Privacy and security

- Everything runs on the person's computer. No cloud browser is used.
- Page content goes only to the model the chat uses.
- The audit trail records that a stop was asked and how it was answered, never the prompt (it quotes labels and sites).
- The browser is sandboxed, with popups and device permissions denied, and downloads denied outside a task. A chat without a task keeps nothing; a task uses the kept profile above.

## Status

Implemented:

- The `task` action, its one approval, the task's sites and its 30 minute limit (`crates/nekko-web/src/web_task.rs`, `browser.rs`).
- Stops, found in the desktop bridge (`apps/desktop/src/main/agentBrowserStops.ts`) and asked by the engine.
- An approval that asks in every mode for the built-in tools (`Approver::approve_always`).
- The kept profile, the sign-in hand-over and signing out (`sign_in`, `sign_out`; `agentBrowser.ts`).
- The prompts as cards (`WebTaskCard.tsx`), what each is about as data (`packages/shared/src/web-task.ts`, `Approver::approve_detailed`), and the reason for a no (`Approver::decline_reason`).
- Settings > Browser (`BrowserSettings.tsx`; the window shell's `webTask:signedInSites` and `webTask:signOut`), and the never-use list (`webTaskBlockedSites`, `web_task::blocked_site`).
- The phone's Live card names the kind of step (`web_task_step` in `crates/nekko-remote/src/card.rs`).
- Usage reports: one `web_task_prompt` event per prompt (`crates/nekkod/src/web_task_report.rs`).
- Downloads: held by the bridge, asked by the engine (`Approver::approve_download`), saved to the chat's folder; the `webTaskDownloads` setting.

Planned, each its own change:

- **Watch, Pause and Take over.** A live view of the browser beside the chat, pausing the task, and taking the window over outside a sign-in.
- **More in usage reports.** The kind of site (never its name), a task ending, a take-over, and a PostHog dashboard for the answers and reasons.
- **Cards in the phone apps.** The prompt drawn as a card on iPhone and Android, with the reasons for a no.
- **Screen control (beta).** Off by default, limited to apps the person picks, with the same stops.
