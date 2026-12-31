# Following verification and PR progress

Agent chats show verification progress above the footer pull-request panel in the desktop app and Local Web UI.

## Tool duration versus the ongoing reply

While a reply is active, one status line under the conversation identifies running tools, thinking, model response/wait, approval, pause or retry, with how long the reply has run (for example **9m 32s**), not just the last tool. It stays visible whatever What shows hides, and whether the steps above it are open or folded (see **Working steps** below). In a Claude Agent chat, Claude Code can keep a reply open after it stops writing, until background commands or sub-agents it started finish. The status then reads **Waiting on N background tasks** instead of a model wait; open Agent Monitor to see them. A Claude Agent chat also names the quiet stretches Claude Code reports: **Starting Claude Code**, **Running session hooks** and **Thinking**. After the answer is written, Claude Code takes a second or more to report the reply finished; the line reads **Finishing up** for that stretch. Background commands are listed by the name Claude Code gives them, during the reply and after it. Once a wait has been silent for a minute the line adds **Last activity 4m ago**, so a long wait can be told from a stuck one.

A tool's duration freezes when that call returns—even if it returned an error and the assistant continues working. For example, a fixed **1.1s** tool time can sit beside an increasing turn timer. That is not evidence that the tool is still running. The turn status disappears when the reply ends; it does not diagnose a quiet provider as stuck or infer background CI progress from a command's output.

## Continue when a usage limit resets

If a reply stops at a usage limit and Nekko knows when it resets, choose **Continue at** in the failed reply notice. The computer running the chat retries once, a minute after the reset, even if you close the window. Choose **Don't continue** to cancel but keep Retry, or dismiss the notice to cancel and hide it.

For a chat on a connected computer, the computer running the chat must have granted your computer both **Read** and **Change** access.

## Reading a failed tool call

Open the group marked **1 failed**, then hover, focus, or expand the failed call. Its recorded error appears above its input. Shell commands are shown as commands, with options such as the working directory underneath. Other inputs use formatted JSON. Code blocks in replies use syntax colors when the agent labels the language; **Copy** still copies the original code.

If consecutive calls to the same tool hit the same error, Nekko asks the model to change its approach, even if it changed the arguments. If the model stays stuck, the reply wraps up without more tool calls and explains what blocked it.

## Thoughts in the conversation

When a provider supplies thought text, the desktop app and Local Web UI show it directly in the conversation with a thought-bubble icon. Thoughts stay visible while streaming and after the reply is saved, even when the tool activity is collapsed. They appear between tool groups in the order they arrived.

This changes only the display. It does not send another chat message to the model or expose provider metadata that was not already supplied as thought text.

## When a conversation is compacted

A zigzag line marks where the model starts using a summary in place of earlier messages. **Show summary** opens the text it kept. You can still scroll back in the original chat.

The timestamp is when compaction finished, in your local time. The numbers show context before and after that event, not the current size. **Estimated** counts cover the conversation, including recent messages kept in full, not system instructions or tool definitions. Older events may not have a time or token counts.

## Closing summaries

In the desktop app and Local Web UI, a closing summary after tool activity is marked by a colored left border, without a card background or rounded outline. Text, topic headers, and message actions keep their positions. Mid-turn questions and other attention panels keep their highlighted background; ordinary conversation stays plain prose.

## A flat plan, with related details together

The desktop app and Local Web UI show the agent's steps as one flat list in the order the agent published them. There are no Build, Verify or Ship labels, and checks are not gathered into a separate “Check the work” group. Each check keeps its own row and status mark; progress counts the original steps.

Related details still belong together: expand a step to see its note or check report, PRs, task links, files, previews and subagents. Unfinished steps start expanded; finished steps start folded, except the last one with results for you. You can open or close each step independently. Fold the whole plan to keep only the current step, its position and its links.

## Plan step activity

In the desktop and Local Web UI plan sheet, each active step has an accent-coloured concentric ripple, including when several steps work at once. The centre pulses every 1.5 seconds and outward rings repeat over 3 seconds. An interrupted step shows pause bars instead. Reduced motion uses still rings. Done, pending and skipped retain their usual marks. Activity indicators are not verification passes.

## Following subagents and plan links

The delegation row shows elapsed time first. A quiet child shows one **no progress** badge after a full minute without reported work. The next child update clears the badge without restarting the elapsed timer. Expand the row to see individual calls.

In the desktop and Local Web UI Agents panel, select a chat’s subagent count to see the whole tree. If a subagent delegates work, its helpers appear beneath it and count toward the original chat’s total. Select any row to open that chat. Completed children remain accessible until archived; explicitly collapsed groups stay collapsed.

Subagents appear as live cards beneath the plan, whether the plan is open or folded. Select a card or a step’s subagent chip to open its chat. Link chips say what they open: **PR**, **CI**, **Task**, **File**, or **Preview**. A reported check appears on its step’s status mark, not as a separate verification chip; hover the mark for its reported state, device and freshness, or select it to open attached evidence.

## Verification checklist

The checklist reports **n of n passed**, followed by each check's state, device, current activity and last update. Expand it to follow individual checks or open an evidence link. You can collapse it to keep more room for the conversation.

| State | What it means |
| --- | --- |
| Pending | Published but not started |
| Working | The agent reports it is checking this item |
| Passed | The agent explicitly reports inspection passed |
| Failed | The reported inspection found a failure |
| Blocked | Something prevents this check; read the activity detail |
| Unknown | No reliable verification result was reported |
| Stale | No update for at least two minutes; this does not itself mean stuck |

These are agent reports, not an independent guarantee. A screenshot captured or a browser tool finished is not evidence that the pixels were inspected. Ordinary plan steps marked done do not count as verification passes. **No checklist published** means the agent has not supplied structured checks; you can ask it to publish or update its verification checklist and device/activity details.

## PRs on agent cards

The Agents panel shows each chat's pull-request chip, including finished chats in **Done**, without needing to open the chat first. A chip shows the primary PR number and state; **+N** counts additional PRs. Hover or select **+N** to list and open each PR separately. Chats are associated with confirmed PR creation, not arbitrary links mentioned in the conversation. Missing live metadata can still mean GitHub access or authentication needs attention.

Finished **Done** chats hide context size and compaction activity, keeping their model and PR details. Context remains useful for work in progress, chats waiting on input, interrupted replies, drafts and chats with an armed watch, so those retain it when enabled in View options.

## Pull-request progress

The PR panel shows finished/total head checks, successful/neutral/skipped, pending and failing checks, and any unknown outcomes. Finished includes failures, so all checks finished does not necessarily mean passing. **Check details** expands the named checks and their links. **CI checks** opens GitHub's checks tab.

**Review threads** shows resolved and unresolved thread counts and opens the PR files tab. These are threads, not individual comments, approvals or review requests. One thread can contain several comments.

Unknown means GitHub data could not be read completely, not that there are zero checks or threads. No checks reported is shown only for a complete empty response. The panel uses existing cached polling while the chat is visible. Its checked time is the local observation time, not GitHub's PR edit time. Failed refreshes can retain older observations, which become stale. Sign in to `gh` or reconnect GitHub if metadata remains unavailable, and confirm access to the repository.

The initial presentation is shared by desktop and Local Web UI. Native phone progress presentation is not included. Links open in the normal external-link flow and do not approve or merge a PR.

## Message times and starting a chat

Swipe left on the trackpad, or drag left from non-interactive chat space, to reveal local times beside messages and working steps in the desktop or Local Web UI transcript. The pull stops at its limit; reversing direction pulls it back immediately. Swiping right does not reveal times. Expand working steps and purpose groups to see each tool call's start time. The gutter leaves room for the full time, including AM/PM.

A mouse or touch drag keeps the times visible while held still, then springs back on release. Vertical scrolling, buttons, links, editors and code blocks keep their normal behavior. Trackpad wheel events do not report finger release to the renderer, so the return starts after a brief 80ms without horizontal input rather than using an exact finger-up event. Trackpad momentum can still generate input after your fingers lift.

A new, empty focused chat places Nekko beside a welcoming question. Ten questions rotate every eight seconds while idle. Starting a draft or attaching a file pauses the questions. Reduced-motion preferences and hidden windows disable automatic rotation. The questions are bundled text, not requests sent to a model.

## Working steps

Settings > Look and layout > In a chat > **Working steps** decides how much of each reply's working steps (tool calls and reasoning) a chat shows:

- **Smart** (the default): when the agent works on a project, the steps show. A chat counts as a project when its folder is a git repository, it has changed files or a pull request, or its sandbox has repositories. How many chats share its folder does not count: a folder that holds several repositories, or the one quick questions start in, is not a project by itself. Anything else (a greeting, research, questions, "how much storage am I using?") folds the steps behind one summary line and keeps reasoning out of sight, so the status line says what is happening.
- **Always show**: every chat shows its steps, as before.
- **Always fold**: every chat folds them.

The choice matters while a reply is being written: finished steps fold to one line either way. To see the difference, open **Customization** from the account menu and scroll to **Working steps**, where two sample chats play each choice.

A folded summary still opens with a click. The setting is kept on this computer.


### Writing from Agents on a phone

Tap **Ask anything** at the bottom of Agents to write a new message. The editor stays above the keyboard and reveals computer, model and mode choices. You can go back to Agents without sending; opening the editor alone does not create a chat.

On phones, accepted sends, successful completions and opening the side menu have tactile feedback where supported. On desktop and phones, only newly arriving reply text fades in; a moving highlight marks active work. Enable reduced motion for immediate text and static activity labels.


## Open an evidence screenshot at full resolution

In desktop and Local Web UI chats, file-backed PNG, JPEG, GIF and WebP screenshots appear as small, uncropped previews. Click a preview (or focus it and press Enter) to read the original file and open it in the photo viewer. A GIF or animated WebP shows a still in chat and animates when opened. **Open source** still opens the file in the chat’s file pane. If the file is missing or too large for the viewer, the preview cannot substitute for the original.

This does not change your original screenshots or any copy uploaded as PR evidence. It applies to local screenshot links, not image attachments or remote images.
