---
title: "Automations: set up by asking, seen as a flow, kept in one list"
area: automation
---

# Automations: set up by asking, seen as a flow, kept in one list

**User intent (Philip, 2026-12-25).** Setting up and looking after automations should be simple enough for someone who knows nothing technical, and still hold the detailed flows an advanced user builds. An agent does the setup with you. You see the result as a flow and as one sentence.

**Status: `[planned]`, except drafting in a chat, the phone welcome, one list and what a phone may change below.** This file says what the new screens must do. What runs today is in [Scheduled tasks (procedural automation)](workflows-procedural-automation.md) and [the Automations tab](automating-repeatable-work-workflows-tab.md). Where every setting of today's form goes is in [Where each automation setting goes](automation-settings-in-the-new-screens.md).

- Work: parent issue #5799, one issue per step.
- Decisions: [0194](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0194-automations-one-name-one-list-one-setup-screen.md) (accepted), [0195](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0195-automations-on-phones-new-icon-and-welcome.md) (phone changes accepted, the icon still open).
- Designs: [desktop](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/automations-experience-design-v3.html), [phone](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-automations-design.html). The approved [office welcome](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/automations-welcome-options-design-v2.html) replaces the train in the earlier designs.
- The page's place in the sidebar and its icon are #5802 and #5830.

## On for everyone `[2027-01-01; unit, renderer and daemon tests; not yet in a release]`

- User intent (Philip, 2027-01-01): "Turn on new automations experience everywhere as the default now and remove the switch and old code".
- There is no switch. In any chat the agent can draft an automation ([Drafting in a chat](#drafting-in-a-chat-5804)), and Fleet and Automations are [the flow map](flow-map.md) on the desktop, in the Local Web UI and on the phones. A saved `experimental.newAutomations` is ignored.
- Gone with it: Fleet's dotted map with its panel, totals and Customize, Allocation as a form, and the phones' Automations list.
- **Kept:** Automations' **Map | List** list (history, the run a notification opens, categories, CI runners, System automations), the step editor, the gallery and the first-task wizard. Nothing replaces them yet; taking them away is what is left of #5829.
- The settings a computer shows its phones still say `experimental.newAutomations: true`, always. Phone apps already installed show the map by it, and newer ones read it as "this computer can draft and change automations": without it they show the map with *Update Nekko Agent on <computer> to change automations from this phone.*

## One list `[implemented 2026-12-29, #5803; engine, daemon and renderer tests, hidden captures]`

- The once and recurring tasks made in chats are automations in `workflows.json`, with one step and their chat. They are in the Automations list beside the rest, under **From chats**. No switch is needed for it.
- **They run as before:** in the same chat, with the prompt as the person wrote it, on time to the second, under the same run policy and pause. A failure is told by the chat, so the automation does not tell it a second time.
- **The move** happens when the daemon starts, before anything runs. An automation is written before its task goes, so a move cut short finishes the next time without doubling. A file that cannot be read is left alone. `tasks-before-one-list.json` keeps the first copy.
- **What they keep:** id, name, times, on or off, how they ended, result, run count, model, project, profile and chat. A run due during the move happens once.
- **Going back to an older version** loses none of them: it reads the same file, and finds an interval or a cron it can run. Tasks added there join the list at the next update.
- **Older phones, computers and the command line** still ask for tasks and still get them, and their changes reach the automation. A paired client's `workflows:list` leaves the chat ones out unless it asks (`includeChats`), so none shows twice.
- **Once** is a time on the schedule trigger. After its run the automation is off and says done.
- **Said once:** the first visit after the move says all of them are in one list now.
- **Not moved:** background agents (open question 1) and the ones Nekko Agent made for the person (Built in).

## Drafting in a chat (#5804)

**Status: implemented 2026-12-29; crate, daemon and renderer tests, and a hidden renderer capture. How well models draft: see [Measured](#measured).**

Say in a chat what should happen by itself, or what should change about an automation you have. The agent calls `propose_automation`, and the chat shows a card. This is the first part of [Setting one up](#setting-one-up); the setup screen with its flow is a later step.

- **The tool only drafts.** It is given a copy of the list and returns a proposal. It has no way to save, turn on or run anything. Saving happens in the app, from the button, through the same `workflow:create` and `workflow:update` every screen uses. `enabled` in a call is ignored.
- **The card** shows the name, when it runs in words, every step in full, what it may do, when it tells you, and the model. **Turn on** saves it on. **Not now** saves nothing, and the draft can be shown again.
- **A change** shows only what changes, each with what it was before. **Keep** saves all of it, **Undo** none of it. If the automation was changed after the draft, Keep refuses and says to ask again. New times replace the old times and GitHub starts; a webhook, a command or another connector's start stays.
- **Nothing is changed unseen.** Every field Keep would change has a line on the card: tries after a failure, where a step goes next, the tools it may use, the order. A step that is a command, an action, a skill or another automation says so. When the access is held to reading, the card adds that commands and actions still run as they are written.
- **Stored values stay out of the chat.** A step can hold a webhook address, a key or a password, and a chat is saved, copied and read by its model. So the proposal carries only what the call said, and the ids of the steps it keeps. The card reads the current values from the list on the computer, and Keep lays the change over the automation as it is saved. In the text for the agent, a stored text that looks like it holds a key is replaced by a mark; the agent can keep that step or write a whole new one, not edit around the mark. The check is the one paired phones use (`nekko_privacy::secretish`). It goes by looks, so a password that reads like an ordinary word in a command is not recognised.
- **Phones** get a new draft for their own card ([A draft on a phone](#a-draft-on-a-phone-5804)) and a proposed change. **Paired computers** get only the words of both.
- **A step written back is the same step.** Models list the steps again as they were shown them, with the kind behind the name or the words unchanged. Both are read as "keep it", so an action keeps its channel and its text.
- The tool is offered directly in code mode too: a draft made inside a script would not reach the person.
- A later draft of the same automation in the chat takes the buttons off the earlier card.
- **What is missing** comes back to the agent as a list, with nothing shown to the person: no time, no repository, no work. It asks for that and does not guess. A request with neither work nor a start ends in a question.
- **Asking first** `[implemented 2026-12-30; drafter and card tests, not tried with a live model]`. "Show me before you send it" drafts an **Ask me** step ([the step that waits for a yes](#the-step-that-waits-for-a-yes-5806)). The agent marks a step `ask_me` and writes the question; the drafter adds the result of the step before it, so the person sees the thing itself and not the agent's words about it. A no stops the run or goes back to a named step, never on. Refused with what to do instead: an ask with nothing after it, a step that both works and asks, one that shows a step no longer before it, and one in an automation that works in a pull request's checkout, which cannot wait. The card names the step whose result is shown and says where a no goes. A change that takes the step out says **It will no longer wait for your yes here.**
- **An approval that would not happen is refused.** A step that says it waits for the user, without `ask_me`, does not stop the run. The check knows common English wordings only; for other wordings, the agent is told that nothing in the draft waits whenever the work may change something.
- **What it may do** starts at reading (files, web pages, and git and GitHub held to reads). Changing files, running commands and connected apps are drafted only when the work needs them, and the card says so.
- **Repairs:** times such as "8am", day names, steps given as one text, numbers given as text and a call given as a JSON string are read for what they mean. What cannot be read is refused with the reason and what to send instead.
- **The model** is the chat's own. If it may not run with nobody there (a Claude subscription, an agent app on a consumer plan), the draft names no model, the card says why and Turn on waits until another is picked. The card checks a picked model by the same rules.
- **In the list** it is under **From chats**, once. One step at a set time is the same kind of automation as the ones in [One list](#one-list-implemented-2026-12-29-5803-engine-daemon-and-renderer-tests-hidden-captures): its runs answer in one chat. That chat is its own, made at the first run, not the chat it was asked for in: a run puts the automation's limits and model on its chat, and the person's chat must keep its own. One started by GitHub, or with several steps, is an ordinary automation with a chat for each run, because it needs the event's details and the earlier steps' results. One made here and later changed to start on an event keeps its chat; a run started by an event is told what happened, a run by the clock or by hand gets the bare prompt.
- **Where it is not offered:** in a turn nobody started, a sub-agent, an automation's own chat, a training run, incognito and Sandbox chats; and in chats Claude Code or another agent app runs, which have their own tools.
- The MCP tool `nekko-agent_task_create` keeps what it does and reads its input through the same checks (`draft::check_task`).
- Code: `crates/nekko-turn/src/automation_tool.rs` (the tool), `crates/nekko-automation/src/draft.rs` (reading a call), `AutomationProposalCard.tsx` and `automationProposal.ts` (the card). What the person answered is kept on the chat as `automationAnswers`.

### A draft on a phone (#5804)

**Status: the computer's side is implemented; crate tests with a simulated phone. The screens on iPhone and Android are separate changes.**

- A phone receives `toolResult.automation` in the saved chat, its pages, a live event and a replay: `{ kind: 'new', at, draft, refused? }`. `draft` holds only the fields a phone may send, so `workflow:create` takes it as it came.
- A proposed change arrives as `{ kind: 'change', at, workflowId, name, updatedAt, patch }`. The phone reads the automation with `automations:flow`, lays the patch over it as **Keep** does on the computer, and sends it as `workflow:update`. If `updatedAt` is another by then, it says so and keeps nothing.
- `atComputer: true` marks a draft or a change the phone was not shown all of: a hidden value, or a field a phone may not send. The phone shows it and says to answer on the computer.
- A value that looks like a key or a password arrives as a hidden marker, as in `automations:flow`. A draft that holds one is turned on at the computer: from a phone `workflow:create` is refused with the reason, before the owner is asked anything.
- **Turn on** from a phone is `workflow:create` through the owner's yes for that phone, the Change proof and the authenticator ([What a phone may change](#what-a-phone-may-change-5832)). A phone cannot mark an automation as made in a chat (`chat`).
- The answer is written on the chat with `session:setOptions`: `automationAnswers: { [callId]: { did: 'on' | 'kept' | 'dismissed', workflowId? } }`. Anything of another shape is refused. The computer adds it to the answers it has and tells every open copy of the chat, so an answer on one device shows on the others. A paired computer cannot answer.

### Measured

`scripts/automation-drafts/requests.json` holds 42 fixed requests, from one line to a long paragraph, in English, German and Japanese, with changes to existing automations and requests that must end in a question. `scripts/automation-drafts/run.mjs` gives them to a model with a chat's own system prompt and tool list and the real drafter, and counts those that come out right.

`held-out.json` holds 30 more, asked only to check a change made with the first set in view. Never tune to one of them.

| Model | Where | Asked | Fixed set, before | Fixed set, after | Held out, before | Held out, after |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen3 8B, Q4_K_M | Local | 3 times each | 45 of 126 (36%) | 75 of 126 (60%) | 24 of 90 (27%) | 49 of 90 (54%) |
| Qwen3.8 27B, Q4_K_M | Local | Once each | 34 of 42 | 38 of 42 | 26 of 30 | 27 of 30 |
| A cloud model | Cloud | `[not measured]`: no model provider key was available to the run | | | | |

- Measured 2026-12-31 with llama.cpp at temperature 0.7, all 42 requests with the four on asking first. "Before" is the tool as of #6214. An earlier single run of Qwen3 8B gave 19 of 38 (2026-12-29).
- The fixed set was in view while the tool's text and the drafter were changed, so its "after" flatters them. The held-out set was not. One run of the 27B model is noisy: a difference of one is none.
- **What made the difference:**
  - A model writes the fields in the order they are listed and skips those it has passed. The time now comes after the days, and the steps after both.
  - Access names both answers, `look_and_report` and `edit_or_post`. A small model set a yes or no to yes by habit.
  - The call starts with the user's own words for when (`when_said`). If they name days and the start is every day, the drafter sends the call back; it never corrects it unseen.
  - A step that only says it waits for the user's approval is refused, because the run would go straight on and send.
  - A change of days keeps the time the automation has, and a new one named like one there is shows what is there.
- **Still wrong on the 8B model:** some work is done at once and not drafted (checks that fail, a date), a time is sometimes made up, and changes to an automation called only by its name are mostly missed: the model does not know the names. The card shows a wrong draft before anything is saved, and an 8B model is not good enough to rely on.
- To measure a cloud model: `node scripts/automation-drafts/run.mjs --url <endpoint>/v1 --model <name> --key-env <variable>`.

## Rules for every screen

1. **Nekko proposes, a person decides.** Nekko can draft an automation or a change. Only a person turns one on, keeps a change or gives an OK.
2. **Nothing that can be set today becomes impossible to set.** A setting may move, take plainer words or fold away.
3. **Automations that exist keep running** through every step of this work. No run is lost or doubled.
4. **One automation is an "automation"** wherever a person reads it. Saved files, IPC channels and code keep `workflow`. The older command names keep working. GitHub's own workflows keep GitHub's word.
5. **Plain words first.** A cron expression, a template value or a tool rule is never needed for a common job, and never hidden from someone who wants it.

## The first visit: the welcome

The office shows Nekko and his crew working on five examples:

- Shown once, on the first visit, before the start page. Someone who already has automations sees the one-list page after the update instead (see The list).
- It explains three things: Nekko does the job without you, it runs at a time or when something happens, and it tells you what matters.
- It shows jobs from small to big: check email, watch a price online, review every pull request, try the app like a new user, keep a site up. A newcomer should see that the first is easy and that the last is possible.
- Any example can be opened for one line on what it does, and **started from**. That opens setup with the job filled in. It turns nothing on.
- It can be skipped at any moment, by click or key. Skipping leads to the start page with nothing lost. It can be seen again from help.
- With Reduce Motion it is one finished, still picture that says the same. It never blocks: the way in works from the first frame.
- The examples are a real list to a screen reader and a keyboard, and the picture has one description.
- It uses made-up data, reads nothing of yours and needs no network.

### Phone office welcome (#5838)

**Status: implemented for iPhone and Android; not shipped.** Saving on the phone is outside this change: the computer accepts it since #5832, and no phone screen uses it yet.

- Open **Automations** after the computer successfully returns no scheduled tasks or workflows. Loading, errors, and populated lists do not show the office or change their existing controls.
- Tap a room or one of the five named example controls, or swipe across the illustration. The room zooms in, the runners return to their desks, and the example plays through its steps top to bottom, including parallel checks, retries and a wait for approval. Reduced motion shows the still office and completed steps. The example data is fictional and the preview does not run a job.
- **Not now** remembers dismissal on this device, not on the computer or account. **Show examples** in the empty list reopens it without clearing that preference.
- **Start with this one** fills an editable setup request. **Make my first one** and **Start with my own** open the same request blank. Only **Copy request** puts it on the phone clipboard to take to the computer. Opening or editing it never sends, saves, or turns on an automation, and closing it discards the local text.

## Setting one up

One screen for every new automation. The chat is on the left. The flow is on the right, with its sentence floating over it.

- **Start.** Type what should happen, pick something you have asked for before, or pick an example. The first automation starts from a large message box. Later ones open the setup screen at once, with an empty sentence to fill.
- **Drafting.** Nekko fills in what it understood. What it does not know stays open, in the sentence and in the flow, and Nekko asks only for that, one thing at a time, with choices to press.
- **Connecting.** If a step needs an account, Nekko asks for it at that moment and says first what it will be able to do and what it will not.
- **Trying it once.** A trial runs the real steps up to anything that sends, writes or changes something. Those steps show what they would have done. The answer appears in the chat as you would have received it.
- **Turning it on.** One button. Nekko says when the first run is and what has to be awake for it.
- Leaving halfway keeps the draft. A draft never runs by itself.
- A request that makes no sense, or holds nothing to repeat, ends in a question or an ordinary chat, not in a broken draft.

**Starting from a chat.** From a good answer, a chat can become an automation. Nekko shows which parts of the chat it used and which it left out as a one-off.

## The sentence and the flow

- They are two views of one automation. Changing either changes the other. Pointing at a phrase marks its block, and the other way round.
- Every step keeps its own words. The sentence joins them. A long sentence folds to one line and opens again.
- **The flow** reads When, Do, Then. It has blocks for starts, steps, checks, branches, loops, steps side by side and a wait for your OK. A line can go back to an earlier step, and a loop says how often it may try and where it goes after that.
- **Changing it by hand:** choose another word, open a block, add a step on a line, drag a block, remove one, undo.
- **Changing it by asking:** proposed steps arrive marked as proposed, in the flow and in the sentence. **Keep** or **Undo** takes them together.
- A step that nothing leads to, or a missing answer, is marked on the block in words. An automation with a missing answer cannot be turned on.
- Fine tuning is folded inside each block. **Show as code** shows what is saved, for people who want it.
- Earlier versions are kept, and going back to one is a normal change that can be undone.

## The list

- The list is the page. The day is on one line, then **Needs you**, **Running** and **On**, in that order. Empty groups are not shown.
- A row has its small shape, its name, its last result in words, when it runs next and its switch.
- Automations made in a chat and automations made on the page are the same thing in the same list ([One list](#one-list-implemented-2026-12-29-5803-engine-daemon-and-renderer-tests-hidden-captures)).
- **Pause all** says since when. Rows keep their own switches. Runs started by hand still work.
- Search (names and what steps say), grouping by what starts it or by group, filters and selecting several appear once there are enough to need them. It stays fast with 200.
- **Built in** and **CI runners** stay as tabs beside **Yours**.

## Opening one

**The flow is built, on [the flow map](flow-map.md) (2026-12-31).** What is below and not said there is still planned.

- Opening a row shows its flow in the whole window, the sentence over it, and the chat folded to its message box. Three tabs: **How it works**, **Results**, **Settings**.
- **How it works** has the last run written on the blocks and its answer one tap away.
- **Results** has every run, newest first, in the words it sent. A missed or quiet run is listed too. Each step of a run can be opened, with its output, its tries and its chat.
- **Settings** has plain choices: where it runs, what happens if you are using the computer or it was asleep, when and where it tells you, and what it may do. Developer controls stay folded. Duplicate (arrives off) and Delete are at the end.

## Suggestions from what you have done

- When the same thing has been asked for more than once, Nekko may offer to make it automatic: once in the chat after a good answer, and at most two under the list, never above what is running.
- A suggestion says why, and shows the chats it came from.
- **Not this one** ends that suggestion for good. **Suggest from my chats** turns all of them off.
- Chats are compared on this computer. Nothing is sent anywhere for it. Incognito chats and other profiles' chats are left out.
- Taking one fills in the draft from those chats. It turns nothing on.

## Running

What the engine does today holds, unless a line here changes it:

- Steps run in order unless a step sends the run elsewhere. A step can retry, give up after a time, and carry on or stop when it fails. An agent step says itself whether it passed.
- A run started by an event or by hand starts at once. A scheduled run follows its rule for when you are using the computer ([Background automations yield to the user](background-automations-yield-to-the-user.md)).
- An unattended run never waits for a permission prompt. What it may not do is refused at once and told to the step.
- **Local models only** never falls back to a cloud model. Text from other people goes to steps that cannot act. A pull request from a fork or a stranger gets reading tools only.

New, each with its own issue:

- **A step that waits for my OK** (#5806). The run stops there and asks, on the computer and on a paired phone. The first answer counts. The OK covers exactly what was shown, and it lapses if that changes.
- **Try it once** (#5805) sends and changes nothing.
- **Loop limits** (#5807). A limit for each loop with a way out after it. Without one, today's limit of 10 stays.
- **Quiet runs** (#5807). Tell me only if something needs me.
- **Missed runs** (#5807). Run when it wakes, or skip. A missed run is always listed.
- **When an email arrives** (#5810) as a start.

## When something goes wrong

Every message says what happened, what it means for you, and one thing to do.

| What happened | What is offered |
| --- | --- |
| Something it uses was never set up | Finish setup. It is not a failure: nothing ran, nothing is red, and it starts by itself afterwards |
| An account is signed out | Sign in again. What was waiting is done right after |
| A step failed because something changed | The fix Nekko found, as a proposal to use |
| It tried something it may not do | Keep it that way, or ask me each time. It never widens its own rights |
| It was missed | Run it now, or move it to a computer that is awake |
| It went in circles | See what it tried, or give it a hint |
| It waits for an OK | The thing itself, with yes, change and skip |

A failure with nothing for you to do is written in Results and does not interrupt.

### The step that waits for a yes (#5806)

**Status: implemented on the computer, with engine and page tests, and on iPhone and Android ([Answering from a phone](#answering-from-a-phone-5806)).**

- An `approve` step shows `run` (a template) and `files` (in the automation's folder, links followed, at most 10 of 50 MB), and stops the run as `waiting`. What it shows is never shortened: too much is refused.
- **The run is saved, not held.** Where it was (steps as they were, outputs so far, the event without its webhook secret) goes to `workflow-paused.json`, which only the owner can read, moves with the run history when profiles are turned on, and goes with **Delete everything** (#6133); the task ends, and with it the turn and any model. A restart keeps it waiting. Edits to the automation apply from its next run.
- **`workflow:answer { runId, hash, yes, text? }`.** `hash` names the exact question, and claiming it is one write under the file lock, so the first answer wins. The answers `answered`, `expired` and `changed` say why one did not count.
- **A yes covers the bytes shown.** Files are hashed when asked, when answered, before the step right after the yes, and again before anything is sent. A different file asks again.
- **Nothing sends without it.** An action marked `sends` (`gmail.sendDraft`) runs only after a yes in the same run. It spends that yes, and is tried once whatever its retries. This binds the yes to the run, not to the draft's contents in Gmail, which the engine cannot see.
- **No answer is never a yes.** After `waitHours` (72 by default, at most 30 days) the run ends as cancelled. So does a no, unless `onFailure` names a step.
- While one waits, Run opens it and the schedule starts no other. Events may each wait on their own.
- It cannot be inside another automation's run or a pull request's checkout: neither can be left open. Every other approval in an unattended run is still refused.
- The question is notified even when an automation tells nothing about its runs.

### Setup, and the kinds of message (#5816)

**Status: implemented on the computer, with engine and page tests. iPhone and Android say it on [the flow map](flow-map.md#what-a-stopped-one-needs).**

- **Setup is looked at before a run, not found by failing.** Before a run starts by hand or on a schedule, the engine checks what every step uses: the connector of an action or a trigger's reply, a model for an agent step, and the credential of a plain `hypergate run` command. Anything missing is kept on the automation as `needs` (`{ kind, id, label, stepIds, access? }`) and no run is recorded. An event is not lost silently: it gets a cancelled run that says setup is unfinished. A due schedule looks again every 5 minutes, and the page looks again when it opens, when its window gets the focus and on **Check again** (`workflow:checkSetup`).
- **What Hypergate is asked.** `hypergate run --check` starts nothing and answers with its exit code: 78 is not set up or signed out, 77 is not allowed for this agent. A command that is not one plain `hypergate run` (pipes, variables, substitutions) is not checked. An older Hypergate without `--check` is judged by what the step says when it stops.
- **A stopped run may carry a `reason`:** `setup`, `signIn`, `network`, `circles`, `interrupted` (Nekko Agent closed during it) or `busy` (50 events were already waiting). Those are never red. A stop with no reason is red, names the step, says whether later steps ran, and offers **Ask Nekko to look** (below). The raw text is in one place, under **Technical details**.
- **Every error is one of these kinds.** The engine's tests write each failure it can make to `run-problems.json`, and fail when the source has one that is not in it. The page's tests read that file: each has a plain message, and its raw text is only under Technical details. A notice about a run nobody can name says which step it stopped at, and never quotes the error.
- **Waiting for the network.** Only a step with `retries` is tried again (after 1, 5 and 15 minutes, up to its retries), because repeating a step nobody allowed to repeat could send something twice.
- **What starts it is the first box in the picture**, and a command step says **Runs a command**; the command is in its tooltip and the editor.

### A suggested fix (#5816)

**Status: implemented on the computer, with engine, daemon and page tests.**

- **A press starts it, never a failure.** Reading a run costs a model, so nothing is read until **Ask Nekko to look**. The line under the button says which model reads it. It is offered for a stop with no reason and for one that went in circles. Setup, a sign-in and the network have their own answers.
- **`workflow:look(runId)`** makes one chat for the run (in Ask mode, in the automation's folder) and returns the last 4,000 characters of what it said, without the lines that look like secrets. A second press opens the same chat. For **Local models only** the chat is held offline to a model on this computer, and it is refused when there is none.
- **The chat reads and proposes, nothing else.** It has the reading tools, a question for the person and `propose_automation`, bound to this automation. The run's output is sent as a quote and called untrusted. It cannot run the automation or a command.
- **The rules are in the engine, not in the prompt.** A fix is refused if it widens what may be used, changes what starts the automation, or removes, changes, moves or goes round a step that waits for a yes. A person who wants one of those asks in an ordinary chat, where the card says in words that a yes is no longer asked for.
- **The answer is the card of any change:** before and after, **Keep**, **Undo**, a refusal when the automation changed since, and no stored value copied into the chat. With no fix to suggest, it says so plainly.
- **Limit:** a chat answered by Claude Code or another agent app has no `propose_automation`. There the fix comes in words, and that app's own tools ask first.

### Pausing itself (#5816)

**Status: implemented on the computer, with engine and page tests. iPhone and Android say it on [the flow map](flow-map.md#what-a-stopped-one-needs), with **Turn it back on**.**

- **After 3 failures in a row** (`FAILURES_BEFORE_PAUSE`) of runs nobody started by hand, an automation turns itself off. Schedules and events both count, and so does a run that went in circles.
- **What does not count:** unfinished setup, signed out, no network, interrupted, too many waiting, waiting for a yes, a no, no answer, and cancelled. These leave the count as it was. A success resets it, also one started by hand, and so does changing the steps or turning it on.
- **Told once.** The first failure is told as before, those after it are not (unless it tells every run), and the pause is told once whatever it tells about its runs, because it will not run again by itself. A run that ends after the pause does not pause or tell again.
- **The row says it** (paused, when, how many) with **Turn it back on**, which moves into the page when the row is open. The page adds since when it has failed. Run still works, and a success by hand does not turn it back on. Keeping a fix does not either; the card says that it is still paused.
- It is kept on the automation (`failStreak`, `autoPaused`), so it survives a restart. Only the engine writes those two.

## Phones

iPhone and Android have the same features, each in its own platform's style.

- **Make** one by speaking, typing or starting from something asked before. The flow draws itself above the chat. On a tablet or an unfolded phone they sit side by side.
- **Change** it in its flow: a word, a step, a new step on a line, the order, or by asking Nekko, with keep and undo. Everything the computer can set can be seen. What cannot be changed on a phone says so, and why.
- **Watch** it: the list with trouble first, a run step by step, results, settings, a live card or progress notification, and widgets.
- **Answer** from the lock screen after unlocking. Nothing private shows on a locked screen unless the person allows it.
- **Away from the computer:** the phone shows what it last knew and says so. A change waits and is sent when the computer is back. If both changed, the newer one is shown and the other is kept.

### What a phone may change (#5832)

**Status: implemented on the computer; tested with a simulated phone against the real daemon. The phones use it to answer a waiting step (#5806); the iPhone and Android maps make and change them from a draft (#5834, #5836)** (also #5839, #5840).

- **One yes on the computer for each phone.** The first time a phone tries to make, change, delete or stop an automation, the computer refuses it with `automations-ask` and asks its owner. The question says that automations keep running after the phone is gone and can run commands and use connected accounts. **Not now** has the focus, so Enter is never a yes. After a no, the same phone cannot ask again for 10 minutes.
- **What the yes does not replace.** The Change switch must be on, and every change carries a fresh signed proof. The yes is held for the key that signed the asking call; another key needs its own.
- **Where it is kept.** Settings > Remote access > What phones can do lists who allowed the phone and when, with **Take back**. Revoking the phone, signing out of remote access or rotating the secret clears it. Phones signed in through a Nekko Cloud account are listed and asked the same way.
- **A phone cannot give itself the yes.** Allowing and taking back are `remote:` calls, which no phone or paired computer may make. Allowing also takes the authenticator on the computer when that is set up.
- **Turning off never waits for the yes.** A patch that is exactly `{ enabled: false }` or `{ status: 'paused' }` passes without it. Anything beside it makes it an ordinary change. The Change switch and the proof still apply.
- **Reading a flow.** `automations:flow` gives a phone one automation's steps. Values that look like credentials, environment values and webhook secrets arrive as hidden markers. Saving a marker back restores the value only in the same step with nothing else in it changed, so a phone cannot move a hidden value into a step that sends it somewhere. `automations:access` tells a phone whether it has the yes.
- **What a phone can never set.** A webhook secret (the computer makes a new one and does not show it to the phone), another agent profile, and fields the computer keeps for itself. Unknown fields are refused, not dropped. Copying an automation and sending it a made-up event stay on the computer.
- **Changes that let an automation do more** also take the authenticator code when it is set up:
  - wider tools, dropping "local models only" or the separate checkout for a pull request, and a new webhook start;
  - making a task, or an automation with every tool. A task has every tool of its folder;
  - in one that runs commands, starts another automation or has more than reading tools: any change to what its steps do, to their order, or to its folder. A command is filled in from the steps before it, so an edit to any of them can change what runs;
  - in one that runs commands or starts another automation: its name and what triggers it, except its times. Those are filled in too;
  - for a task: its words, its end condition or its folder.
  Turning one back on, changing its times, and renaming one without commands never take the code. An automation made in a chat is judged the same whether the phone changes it as a task or as an automation.
- **The yes is a large one.** An automation can run commands, so a phone that has the yes can in effect run commands on that computer. The question says so.
- **Activity.** Every one of these calls is in that phone's activity, done or refused, with the reason.
- **Old and new together.** An old phone never calls these and works as before. A new phone on an old computer is refused `channel-denied`, as today.

### Answering from a phone (#5806)

**Status: implemented on the computer, iPhone and Android. Tested with Rust, iOS and Android tests and on an iOS simulator and an Android emulator with made-up questions. Not yet on a physical phone, over a real push, or against a real waiting run through the relay.**

- **Where it shows.** Waiting questions are first on the phone's Automations screen, oldest first. One opens to everything the step shows: the whole text and each file, which opens on the phone. **Yes, go on**, **Not now** and changing the text first do what they do on the computer.
- **Two reads.** `automations:waiting` gives the questions of at most 100 waiting runs. `automations:file` (run, hash, index) gives one file, only while the run still waits on that hash and only if its bytes are still the ones asked about. Neither sends a path, a file hash, a step's output or a webhook secret.
- **No yes to something the phone was not shown.** If anything shown holds a hidden credential, a file is over 4 MiB (200,000 bytes for a text file), or the phone cannot open that kind of file, the phone says so, offers no yes and points to the computer. The computer refuses such a yes as well, with `approval-not-shown`. A no is always possible.
- **The answer** is `workflow:answer { runId, hash, yes, text? }`, a change to an automation: the Change switch, a fresh signed proof and the owner's yes for that phone, for a yes and a no alike. A yes also takes the authenticator code when that is set up. A no does not. The reply is only `{ ok }` and, when it did not count, `answered`, `expired` or `changed`, each said in plain words.
- **The question on screen is never swapped.** If it changes while open, the answers go away and **Look again** shows the new one. The first answer wins across the computer and every phone. An answer is never kept to send later: offline, the phone says so.
- **The notification** says an automation needs you. It names no automation, holds nothing of the question and has no yes or no, so nothing can be approved from a locked screen. Opening it leads to the question after unlocking. It goes away when the run stops waiting. How it travels: [mobile attention](../phone/mobile-attention-notifications.md#a-waiting-automation-5806).
- **Old and new together.** An old phone never asks and is sent nothing new it must understand. A new phone with an old computer is refused `channel-denied` and shows the Automations screen as before, without the questions.
- **`workflows:updated` is narrowed for phones.** It used to carry the computer's whole list, with steps, outputs and webhook secrets, to every connected phone. A phone now gets the same short view as `workflows:list`.

### Android setup request lifetime (#5838)

- Refreshing Automations or rotating Android keeps the open request and its exact text for the same paired computer. The list can reload independently of the request.
- Closing or dismissing the request, leaving Automations, switching computers, or restarting the app discards the in-memory draft. Returning to a computer does not restore it. Nothing is written to storage or sent to the computer; **Copy request** is still the only action that writes to the clipboard.

## Privacy and safety

- Nothing an automation reads (email, a web page, a pull request, a message) can add a step, widen what may be used, give an OK or turn anything on.
- What an automation may do is shown before it is turned on, and starts at the least it needs. More is a person's choice.
- Drafts, trials, suggestions and proposed fixes cannot turn themselves on.
- Credentials stay with the account they belong to. They are never in a step, a sentence, **Show as code** or a phone's copy.
- The review that tries to break these is #5823.

## Done when

- Someone who has never made one turns on their first automation from a sentence, without help and without meeting a technical word.
- Every setting in [the settings table](automation-settings-in-the-new-screens.md) can be read and changed.
- Every automation made before the change opens as a flow and a sentence, and saving it unchanged changes nothing in what it does.
- All of it works with a keyboard and a screen reader, in both themes, with Reduce Motion, and at 390px wide.
- The first-run wizard, the gallery and the form are removed only after the above holds (#5829).

## Open questions (none of them block the work)

1. **A one-off background task** (send now, keep working): an automation, or only a chat? Recommended: only a chat. #5803 can build that and change it later.
2. **How many times must something be asked before it is suggested?** The design shows two. Three gives fewer and better suggestions. It is one number, so #5813 can start.
