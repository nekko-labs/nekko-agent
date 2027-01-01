# Automations

An automation is a scheduled task that runs on its own: on a schedule, when something happens in a
connected app, or when you start it. They live in the **Automations** tab, drawn as one map. This page covers the
ready-made ones, how you hear about their runs, and how to stop them all at once. For building
your own step by step, see [Scheduled tasks](workflows.md); for running a repo's
CI on your machine, see [Local CI runner](git-runner.md).

Open an automation to see its steps. Press a step to see that one alone, in full: a start says which
repository, events, branches or channel it listens to, and when it runs next; a step says what it
does and how its last run went. **Run now**, **Pause**, **Edit**, **Duplicate** and **Delete** are above
the steps. What Nekko Agent set up for you is under **Built in**.

Choose a run in **History** to see each recorded attempt, including its output, errors, and any
chat transcript. Steps that have since been removed are still available in that run.

A **CI jobs for ...** line is this Mac's [CI runner](ci-runners.md). Its steps say which repositories it
listens to, the GitHub `runs-on` labels or GitLab tags it answers, and what happens to each job.

On the **Top to bottom** Automations map, open a folded person to see their first matching
automations at a readable zoom. Pan down to see more.

## Automations made in a chat

What you set up from a chat's **⚡ Automate** menu to run once or on a repeat is on the same map. Each run answers in the chat it was made in; **Open chat** opens it. Edit
one like any other: the **Schedule** trigger takes a time to run once, an interval or a cron
expression. A background agent (keep working until something is done) stays on the Agents wall.

After the update that brought them together, the ones you already had move over by themselves with
their times, results, chats and on or off state. Going back to an older version keeps them.

## Explore examples on iPhone and Android

If your paired computer has no automations, **Automations** shows Nekko's office. Tap a room or an example dot, or swipe the office to see how each job works. The examples do not run anything.

Choose **Start with this one** to edit the example's setup request, or **Make my first one** or **Start with my own** to start blank. Tap **Copy request** to use it on your computer. Nothing is saved or turned on from this screen. **Not now** dismisses the welcome on this phone; **Show examples** brings it back from the empty list. If the computer already has automations, you go straight to the list.

## Choose where Fleet's work goes from your phone

On the computer, turn on **Fleet** in **Settings > Developer > Experimental**. Then open **Automations** on the phone and choose **Allocation**. It shows the sizes of task, the computers that take each size and the model each one uses. Tap a computer to change its model, its size of task or when it takes work.

Every window and phone of that computer shares one set of choices. To change them, the phone needs the **Change** permission: on the computer, open **Settings > Remote access** and choose the phone. Without it you can still look.

## Turn on a ready-made automation

**Automations → New automation** opens on a gallery. Or say what you want done, and when, in the message box on the map.

| Automation | When it runs | What it needs |
|---|---|---|
| Summarize my GitHub notifications every morning | Weekdays at a time you pick | GitHub connected, the `gh` CLI signed in, a default model |
| Review every PR I open | Each pull request you open in a repo you pick (checked every 2 minutes) | GitHub connected, the `gh` CLI signed in, a default model |
| Diagnose failed CI | Each failed GitHub Actions run in a repo you pick (checked every 2 minutes) | GitHub connected, a local model |
| Review new PRs with a skill | Each new pull request in a repo you pick (checked every 2 minutes); new commits too if you turn on its second trigger | GitHub connected, a project folder that is a clone of the repo, a model (local if you leave **Local models only** on) |
| Answer @nekko-agent | A new comment on an issue or PR in a repo you pick that asks `@nekko-agent` something (checked every minute) | GitHub connected, a project folder that is a clone of the repo, a model |
| Nightly dependency check | Every night at a time you pick | A project folder, a default model |

Each card marks what you already have. Click one to open its setup sheet:

**Email drafts and sending.** Two Gmail steps exist for automations you build. **Save an email as a draft** (`gmail.createDraft`: To, Subject, Message, optional Attachments and Account) leaves a draft in Gmail and gives the draft id as its result. **Send a saved draft** (`gmail.sendDraft`: the draft id) sends exactly that draft, and refuses to run until a step that asks you first has approved it. Both need **Save drafts and send email** turned on for the Google account under Settings > Connectors (it is off by default, and an account that only reads is refused with a message that says so). Attachments are file paths, one per line, inside the automation's folder: up to 10 files and 5 MB together, and nothing outside the folder or reached by a link out of it is attached. Chats never get these steps.

1. **What it needs.** Anything missing has a button: **Connect** opens Connectors, **Choose a
   model** opens Models. A template that runs in a project asks which folder. One that runs on
   a local model only lists your local models to pick from (your default model, if it is local,
   is already picked); with none set up, **Set up a local model** opens Models.
2. **Its questions.** A time of day, or a repository (`owner/name`) and your GitHub username.
   Only PRs you open start a review: the trigger checks the event's author and its `opened`
   action exactly, so other people's PRs, reopened PRs and closed ones never reach the agent.
3. **Notify me.** Digests default to *After every run*; change it here or later in the editor.
4. **Turn on.** The automation is created, enabled and armed. The toast says when it runs first.

**Customize** opens the same automation in the scheduled task editor instead, where you can change its
steps, triggers and model before saving.

Every ready-made automation but two only reads: it summarizes or reviews, and never comments,
posts, installs or changes anything. Results land in the run history (and a notification, if you
asked for one). The exceptions are **Diagnose failed CI**, which keeps one comment on the failing
PR (see [Diagnose failed CI](git-runner.md#diagnose-failed-ci)), and **Review new PRs with a
skill**, below.

## Keep an Android setup request open

Refreshing Automations or rotating your phone keeps your open request for the same paired computer. Closing the request, leaving Automations, switching computers, or restarting the app discards the draft. Use **Copy request** if you want to keep the text.

## Review new PRs with a skill

Runs a skill on every new pull request in a repo and keeps its verdict in one comment on the PR.

- **The skill.** The setup sheet picks the nyaa council (`nyaa:cr`, or `vaizer:cr` from the vaizer plugin) when its Claude Code plugin is enabled,
  else the built-in `review`; any skill a step can run is offered. It gets the PR number as its
  arguments and runs with only the tools its `allowed-tools` lists.
- **Where it runs.** On a checkout of the PR's head made for the run and removed after it; your
  own checkout is never touched. A project folder that is not a clone of the PR's repo fails the
  run. A draft PR waits until it is marked ready.
- **Untrusted PRs.** A PR from a fork, or from someone who cannot push to the repo, never runs its
  code: package managers, builds, linters and scripts are off, and the comment says
  *lint/audit skipped: untrusted PR*.
- **The comment.** Posted by an action step, not by the model: one comment per PR, marked with the
  scheduled task's name, with @mentions quieted and the length capped. Turn on the template's second
  trigger (*PR updated*) to re-review each new commit; the same comment is updated.
- **Model.** **Local models only** starts on when you have a local model set up; turn it off to
  use your default model.

How skills, plugins and the checkout work: [Scheduled tasks](workflows.md#skill-steps).

## Answer @nekko-agent

Lets the people working on a repo ask Nekko Agent things where they already talk: in a comment on
an issue or a pull request. This computer checks the repo about once a minute while Nekko Agent
runs and answers with its own models.

- **What people write.** A line starting `@nekko-agent review` reviews the PR with the skill you
  picked (the nyaa council when you have it), with anything after `review` as the focus. Any other
  `@nekko-agent ...` is a question. `@nekko-agent help` lists what it can do. `/nekko review` at the
  start of a comment works too.
- **Who can ask.** Only people who can push to the repo. Everyone else, bots and edits of old
  comments are ignored.
- **Questions only read.** A question is answered by reading and searching the code; it cannot run
  commands, change files or post anything itself.
- **What they see.** An eyes reaction when this computer picks the request up, then one reply.
  If two computers watch the same repo, the reaction decides which one answers.
- **Who replies.** The `nekko-agent` bot, when this computer is signed in to Nekko Cloud and the
  [nekko-agent GitHub App](https://github.com/apps/nekko-agent) is installed on the repo; otherwise
  your own GitHub account.
- **It only answers your own mentions.** A computer answers `@nekko-agent` comments written by the
  GitHub account its GitHub connection belongs to, never a teammate's: their requests run on their
  own computers.
- **Instant routing with Nekko Cloud.** When the person who asked is signed in to Nekko Cloud with
  their GitHub account, Nekko Cloud sends their request within seconds to one of their computers
  with this automation on for that repo, preferring one nobody is using, instead of waiting for the
  next check. It only ever uses the asker's own computers. If none picks it up, the bot replies once
  (at most once a day per person) with how to set things up, and the request waits for a day.
- **Not yet.** Pull requests from forks get a one-line reply and are not checked out. `fix` and
  `update` say they are not answered from a computer yet, and `approve` reviews without approving.

Digests read text other people wrote, such as notification titles or package advisories. So a
fixed command fetches it first, and the agent that summarizes it has **no tools**: it can only
write the summary, so nothing in that text can make it run a command. You can set **No tools** on
any prompt or skill step in the editor. Keep such a step last, because later steps share its
chat and see the same text.

## How a run went

Open an automation to see its last run beside each step. **History**, under the steps, lists the runs
waiting their turn, each with **Cancel**, and the last ten others with their status, duration, what
started them, and the step a failed run stopped at. Press one to see it on the steps, and **Show the
latest run** to go back. It shows either:

- **What stopped it**, in one message: what happened, whether the later steps ran, and one thing
  to do. The exact error is under **Technical details**, or
- what each step made: for a digest, the last agent step's text is the digest itself.

## Finish setup

A step can use something that is not connected yet: an app such as Slack, a sign-in Hypergate
holds, or a model. The automation then says **Needs Gmail** (or whatever it is). Open it for
a button for each thing to connect. Nothing has failed, so no run is
recorded and no notification is sent. Its schedule starts by itself after you connect them.

## Ask me before it goes on

Add an **Ask me** step where you want the last word, for example before an email is sent. The run
stops there, tells you, and shows everything it asks about: the text, and any files, which you can
open. Then:

- **Yes, go on** runs the steps after it. If you let yourself change the text, your version is used.
- **Not now** ends the run. The steps after it never run, unless you gave the step an **On failure** route.
- **No answer** in time (3 days, or what you set) also ends the run. It never counts as a yes.

A yes covers exactly what you saw. If a file changes before you answer, or right after, it asks
again. A waiting run survives a restart and uses no model. Until you answer, the schedule starts no
second one. You can answer on the computer or on a paired phone, and the first answer counts.

On a phone, open **Automations**: what waits for you is at the top, and a notification leads there
once the phone is unlocked. The notification never says what is being asked. The first time, your
computer asks you to allow automation changes from that phone. If something can't be shown in full
on the phone, such as a very large file or a hidden key, the phone says so and you say yes on the
computer. You can always say no.

A step that sends email needs a yes earlier in the same run. One yes is good for one sending, and a
sending that failed is not tried again by itself.

## Answer a program's chat

Other programs can start chats here through the API server, for example a bot that reviews or fixes
pull requests. Agents leaves those chats out. When one needs an answer, an approval or a secret, it
is above the **Automations** map under **Waiting for your answer**. Clicking its desktop
notification opens the map, even from **CI runners**. Answer it there and the chat carries on.
If you choose to add a folder or repository, it is added to the waiting chat before your
answer is sent. The program that started the chat can still answer instead.

Clicking the desktop notification opens **Scheduled tasks**, even if Automations is already on another section. Phones do not show these yet.

## When a run stops

| What it says | What it means | What to do |
| --- | --- | --- |
| **Needs setup** | Something it uses was never connected | **Connect** it |
| **Needs you** | An account it uses is signed out | **Sign in** again, then **Run it again** |
| **No connection** | The internet or the service didn't answer | Nothing yet if the step may retry: it tries again after 1, 5 and 15 minutes, up to the number of retries you set. Otherwise **Run it again** |
| **Interrupted** | Nekko Agent closed before it was done | **Run it again** if the work still needs doing |
| **Not started** | 50 events were already waiting for it | **Run it again** later |
| **Stopped** | Something else went wrong | **Ask Nekko to look**, which opens a chat about it |

A step you didn't give any retries is never repeated by itself, because repeating it might send
or change something twice.

### Let Nekko suggest a fix

**Ask Nekko to look** opens a chat that reads what the run said and looks for the cause. This uses a
model, so it starts only when you press it. An automation set to **Local models only** is read by a
model on this computer.

If Nekko finds a fix, the chat shows it as a card with what it was before and what it would be.
**Keep** saves it. Nothing changes until then, and Nekko tells you when it finds no fix. That chat
can't run the automation, give it more access, change when it starts, or take away a step that asks
for your yes. Pressing the button again opens the same chat.

If your chats are answered by Claude Code or another agent app, the suggestion comes in words, without the card.

### When it pauses itself

After 3 failed runs in a row, an automation turns itself off, so it does not keep failing while you
are away. It tells you once. Its row says **paused** and when, and has **Turn it back on**.

- Only runs that started by themselves count, on a schedule or from an event.
- Missing setup, a signed-out account, no connection, a run you cancelled and a question you didn't
  answer or said no to do not count. A run that works starts the count again.
- You can still press **Run** while it is paused, for example to test a fix. Keeping a fix does not
  turn it back on.

## Notifications

Each scheduled task's **Notify me** setting decides when a finished run tells you:

- **When a run fails** (the default, also for scheduled tasks made before this setting existed). Of
  several failures in a row you are told the first, and then that it paused itself,
- **After every run**, for digests, or
- **Never**, except to ask for your yes or to say that it paused itself.

Clicking a notification opens the Automations tab on that run. Notifications follow
**Settings → Notifications → Desktop notifications**, and stay quiet while the Automations tab is on
screen. A run cut short because the app quit is reported the next time it starts.

Phone notifications for failed runs are not available yet.

## Pause all automations

**Pause all automations** at the top of Automations is the kill switch, and **Resume** takes its place:

- schedules, pull request and push events, Slack messages, connector polls and webhooks start no
  runs, and the ones made from a chat's **⚡ Automate** menu wait;
- whatever is running when you switch it on is stopped;
- the **Run** button, a task's **Run now** and `nekko-agent scheduled-task run` still work.

A schedule that came due while paused runs once when you resume. Events that arrived during the
pause are skipped, not replayed. The setting is shared, so pausing from one window or the web
edition pauses everywhere.

## While you are using the computer

A scheduled run on a **local model** waits until you are away. It competes with you for the
GPU, memory and fans otherwise. You count as away when:

- there has been no keyboard, mouse or touch input for 5 minutes;
- no chat you started is replying, from the app or your phone;
- the computer is on mains power and not running hot.

A run that has waited 2 hours starts anyway, so nothing is skipped. While it waits, the
scheduled task row and the task in the Automations window say **waiting for you to be away**. The run
that starts says **low priority · waited 2 hr** in its history.

Choose this yourself:

- **Settings → Automations → When automations run** sets it for every automation: **By where
  the model runs** (the default above), **Only when I'm away**, **Low priority** (runs on time,
  even while you work, but not on a low battery or a hot computer) or **On time**.
- **Away after** sets how many minutes without input count as away (5 by default).
- **When it runs**, in a scheduled task's editor (under **Runs**) and in a chat's **⚡ Automate**
  dialog, overrides the setting for that one automation.

A run that is already going steps aside too. If you come back while it is working on a local
model, it pauses within about half a second, and its chat says **Paused until this computer is
free**. It carries on from where it was once you are away again. The model stays loaded, so
nothing is lost and it picks up at once. A **Low priority** run only pauses while a chat of
yours is using a local model, or when the battery is low or the computer is hot.

While an automation runs on a local model, the resource chip in the corner shows **BG
running** or **BG paused**. The Agent board's Monitors panel spells out why, for example
**Background: 1 paused · you're using the computer**. Neither shows when no automation is
running in the background.

What does not wait:

- runs on a **cloud model**, which do not load your computer;
- pull request, push, Slack, connector and webhook events, which run at once so none is lost;
- the **Run** button, a task's **Run now** and `nekko-agent scheduled-task run`;
- goal runs, which you start yourself.

On a machine nobody sits at (Docker, a server), you always count as away. On Linux, Nekko
reads the desktop's idle hint, which GNOME sets after its own 5-minute delay.
