---
title: "Where each automation setting goes in the new screens"
area: automation
---

# Where each automation setting goes in the new screens

Everything today's form (`WorkflowEditor.tsx`, read on 2026-12-25) can set, and where it lives in [the new automation screens](automations-made-by-asking.md). `[planned]`: today's form is still the only editor.

**A setting is dropped only with a reason in this file.** "Not drawn" means the design has no picture of it. The place given here is this spec's choice, and the PR that builds it shows it.

Places: the **sentence**; a **block** in the flow, with **Fine tuning** folded inside it; the **start** block; the **Settings** tab, with **For developers** folded at its end; the **list**.

## The automation itself

| Today | What it holds | New place |
| --- | --- | --- |
| Name | Required | The title. Nekko suggests one |
| Category | Free text, groups the list | Settings, as **Group**, and the list's grouping. Not drawn |
| Description | Optional free text | **Dropped as a field.** The sentence says what it does and cannot go out of date. A description already written is kept, still searched, and shown in Settings |
| Workspace | Which project folder; default the first | Settings, **Works in**, and the draft asks when a step needs a folder. Not drawn |
| Notify me | When a run fails, after every run, never | Settings, **Telling me**, with "only if something needs me" and where to tell you added |
| Enabled | Starts fire or not | The switch on the row and inside the automation |

## How runs behave

| Today | What it holds | New place |
| --- | --- | --- |
| Model | One model, or the app's default. No Auto | Settings, For developers. A step's own model is on its block |
| Tool access | None, read only, a list for each step, or everything in the workspace | Settings, **What it may do**, in plain words. The four levels are under For developers |
| Local models only | Refuses a cloud model and goes offline | Settings, For developers. The sentence says "on this computer" |
| When a scheduled run may start | Only when I'm away, low priority, on time, or the app's default | Settings, **If I'm using the computer**, with all four |
| Check out the pull request | A checkout made for the run | Settings, For developers. Set by itself when a pull request starts it and a step needs the code. Not drawn |

## Steps

| Today | What it holds | New place |
| --- | --- | --- |
| Step name | Free text | The block's title |
| Kind | Prompt, skill, another task, shell, action | The kinds offered on **+**: ask Nekko, use a skill, run another automation, run a command, use an app |
| Order | Move up, move down | Drag, or Move earlier and Move later on the block |
| Prompt | What the agent should do | **What should happen** on the block |
| Extra context | Added to a prompt or skill | Fine tuning |
| Skill, and its arguments | Built in, installed, Claude Code, plugin; `$ARGUMENTS` | The block, with where the skill comes from. A missing skill is said on the block |
| Another automation | Which one | The block. One that would run itself is refused |
| Command, and its folder | A shell line; a folder in the project | The block. The folder is in Fine tuning |
| Action, and its fields | 15 actions for Slack, Linear, Jira, GitHub, GitLab, Discord, Teams and a web address | The block, as a plain form with pickers. An app that is not connected offers to connect without losing the draft |
| Values such as `{{trigger.number}}` | Filled in when the step runs | Named pills ("the pull request's number") in any field. The raw form is in Show as code |
| Model for this step | Prompt and skill steps | Fine tuning |
| Allowed tools | Claude Code syntax, when access is a list | Fine tuning, **May use** |
| No tools | Only reads what it is given | Fine tuning, May use: **Nothing**. Nekko sets it for text other people wrote |
| Retries | 0 to 10 | Fine tuning, **Try again** |
| Timeout | Seconds; default 600. The form shows it on every step, but the engine only stops commands with it | Fine tuning, **Give up after**. It must work for every kind before the new screens show it there (#5807) |
| On success, on failure | Next, a named step, finish, stop as failed | The lines of the flow, and **If it still fails** in Fine tuning |
| Keep going if it fails | A failure counts as a pass | Fine tuning, If it still fails: **Carry on** |

## What starts it

Several starts can share one flow. Each is a line in the start block.

| Today | What it holds | New place |
| --- | --- | --- |
| Armed | On or off for each start | A switch on that start. Not drawn |
| Manual | The Run button | **I press Run**. Always possible |
| Schedule | A cron expression, or every N minutes | **The clock**: a time and days, or every so often. A cron line can be typed, and one that has no plain form is shown as it is with its next run |
| CLI | The command it answers to | **A terminal command** |
| Slack | Channel, only when it contains | **Slack**, with both |
| Git provider | GitHub, GitLab, Bitbucket or other; 10 events; repo; branches | **GitHub**, **GitLab** or **another git host**: the event, then "only in" and "only on". Bitbucket and other are not drawn |
| Connector | Slack, Linear, Jira, GitHub, GitLab; event; how often to look; channel; repo; drafts; action; only by; filter | The same app entries. How often to look and the raw action are in that start's Fine tuning |
| Webhook | Its address and secret, and a new secret | **A web address is called**, with copy and replace |

For GitHub, GitLab and Slack today's form has two starts each, one that is told and one that looks every so often. The new screens show one entry for each app and pick the way that works on this computer. Which one it is stays visible in Fine tuning, and an automation that already uses one keeps it.

## Saved today but not in the form

These survive a save now and must survive the new editor too. Each one gets a face.

| Saved | What it does | New place |
| --- | --- | --- |
| `when` on a step | Run the step only if a value matches | Fine tuning, **Only run when**, or a check block |
| `asBot` on two GitHub actions | Answers as the GitHub App | Show as code. Said on the block when it is on |
| `templateId` | The example it came from | Not shown. Kept |

## What the form tells you

- A step nothing leads to: said on that block.
- A model that is not local under Local models only: said on the block and in Settings, before turning on.
- A schedule that cannot be read, and the next run: in the start block.
- An app that is not connected: on the block, with Connect.
- Unattended runs refuse anything that needs approval: in What it may do. The new choice is a step that waits for an OK.

## Tasks made in a chat

The Automate menu's tasks have a title, a prompt, a time or an interval, a folder, a model and the same rule for when they may run. They become one-step automations with those values, and remember their chat (#5803). A background task that keeps going is open question 1 in [the main file](automations-made-by-asking.md#open-questions-none-of-them-block-the-work).
