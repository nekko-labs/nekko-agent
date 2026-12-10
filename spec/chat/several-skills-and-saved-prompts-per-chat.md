---
title: "Several skills per prompt, and saved skills and prompts per chat"
area: chat
---

# Several skills per prompt, and saved skills and prompts per chat

`[implemented 2026-12-04 on desktop; unverified: a live model following several skills, and the Local Web UI]`

**User intent.** A prompt can carry more than one skill (a review skill and a tidy skill together), and a chat can keep its own skills and its own saved prompts without retyping them, picked from what the user already saved.

## Skills on one prompt

- Attaching a skill (the `/` menu, **+** > Skills, **Use in chat** on the Skills page) **adds** it to the chips above the composer; it no longer replaces the one already there. A skill already attached stays once.
- The first three show as pills (`/name` and an X). From the fourth on, a **+N** counter pill follows them. Hovering it, focusing it or pressing it opens a popover listing the rest, each with an X to remove it. Leaving the popover closes it; Escape closes it; removing the last folded skill closes it and the counter goes away.
- On send, every attached skill's template is added to the message text, in the order attached, then the user's own words. The same payload is queued when a reply is running. `/goal` is not a chip and is not combined.
- The message keeps the old record `skill: { name, input }`, where `name` is the first skill, so builds and readers that know one skill still work. When more than one ran it also carries `skill.names`, the full ordered list. The sent bubble, the queue list and the Context Inspector show every skill; the Inspector's token count is the sum.
- **Compatibility.** Nothing stored changes shape for a single skill. The Rust daemon passes `skill` through untouched, so no migration is needed. The phone's one-skill send is unchanged and still accepted.

## Picking several from the composer's menus

The **+** menu (Skills and Saved prompts) and the `/` menu let you pick several skills and saved prompts before they close.

- **A pick toggles.** A click, or Enter or Space on the highlighted row, turns a row on (a check and a tint) or off again; the menu stays open. Arrow keys still move. A skill is a pill above the box (`activeSkillsBySession`) and unpicking removes it. `/goal` has no pill, so picking it works as before and closes the menu.
- **What picking a saved prompt does there.** It inserts the prompt's text into the box (it does not add the prompt to the chat's `savedPromptIds`, which is the Approach picker's job). Each picked prompt goes in once, in pick order, on its own line; in the **+** menu at the end of the draft at once, and unpicking takes that text out again. A prompt whose text is already in the box shows as checked and is not added twice.
- **The `/` menu** keeps the `/query` in the box while picks are made, so it stays open, and a skill pick toggles its pill at once. Saved prompts are staged with a check and go into the box together, in place of the `/query`, when the menu closes. It closes on **Done**, Escape, a click outside the menu and the box, a space typed, or Enter on an empty query once something is picked. With nothing picked, Escape and a click outside leave the draft as typed, and Enter picks the highlighted row (so one quick pick still takes one key). If the query stops matching anything while picks are pending, they are applied.
- **The + menu** closes on **Done**, Escape, or a click outside.

## Approach: Skills and Saved prompt (Mode panel)

- **Skills** opens one searchable picker over the user's installed and saved skills. The description above the search is plain muted text; there are no section headings except **Added**, over the skills already picked, each with an X. With the search empty it lists the **five most used skills** under the picked ones (more can be found by searching, which looks through all of them); typing searches every skill by name and description, and Enter adds the first match. **Open Skills** goes to the Skills page. A picked skill that was since deleted stays in the list, marked as no longer saved, so it can be removed.
- **Where "most used" comes from.** There was no usage counter. It is counted from the chats' own history: once for each user message that ran the skill (`skill.names`, or `skill.name` on messages from before several skills), and once for each chat that always runs it (`approachSkills`), across the chats that are not incognito. The daemon's text-only chat view (the one the chat finder indexes) now carries those names; each chat is read once per version. Ties and the places left over (a new install, or fewer than five ever used) are filled alphabetically, and if the host cannot answer the list is alphabetical. Picked skills do not take one of the five.
- **The work-mode radio list is gone** (see Work modes retired, below).
- **Saved prompt** replaces the disabled, "Coming soon" **System prompt** row. It opens the same picker (same plain note, no "Add" heading) over **Saved prompts** (`AppSettings.prompts`): select, remove, add, search, and **Open saved prompts**, which opens the Skills page on its new **Saved prompts** tab (add, edit, delete).
- A chat stores its picks as `Session.approachSkills` (skill names) and `Session.savedPromptIds` (prompt ids), user fields a running turn does not overwrite. `approachSkills` is also kept in a saved mode's options (unset in the starters, which then match any), so applying a saved mode that lists skills sets them. Neither is a new-chat default: a new chat starts with no Approach skills or prompts unless an applied saved mode sets them, and any `approachSkills` already in the stored new-chat defaults is ignored.
- **They show in the chat.** Picked saved prompts appear as removable pills (the same `PillList`, with the +N counter past three) in a row above the composer's box. The Context Inspector lists the picked skills and prompts in one card and counts their tokens under **system** (not per message), added to the window total. Skills attached to a single prompt keep their own card and count.
- **Skills picked here** go into the chat's **system prompt**, the way saved prompts do, not into each message. When the daemon admits a turn it looks each name up in the user's skill library (built-in, installed, and other tools' skills, the same set a workflow's skill step can run), appends each skill's template once to the system prompt in the order picked (after the global system instructions and before the saved prompts), and skips a name the library lacks, a `/goal` skill, a skill with no text, and any Sandbox chat. Because it is the system prompt, it applies to every send of the chat: the desktop composer, a phone, an automation, a queued prompt. Skills attached to one prompt still join that message's text as before, and the composer sends only those.
- **Limits.** A chat holds at most 50 saved skills and 50 saved prompts (50 picks in each list). The daemon refuses a list with more, with an empty name, or with a name twice. What they add to the system prompt is held too: each skill template or prompt body to 16 KB, and all of them together to 64 KB, in pick order with the skills first. A longer text is cut with a marker and logged by the daemon (`nekkod: chat ...: skill "x" cut from ...`); one that no longer fits in the total is left out. The Context Inspector applies the same limits to its count (`limitPickedTexts`, mirroring `limit_picked` in `plan.rs`) and shows a warning when any text is cut.
- **Names and ids that do not resolve.** A skill name the library lacks, a saved-prompt id that no longer exists, a `/goal` skill and a skill or prompt with no text add nothing to the prompt. They stay in the chat's lists, shown as "No longer saved" or "Removed prompt", until the user removes them.
- **Sandbox.** A Sandbox chat gets neither the skills nor the saved prompts in its system prompt (it gets none of the user's own text), and the Context Inspector, which is unavailable in Sandbox, says so.
- **The Inspector's skill set.** Approach skill names are looked up in the same set the daemon uses (`workflow:skillDefs`: built-in, installed, other tools', plugin and the open folders' skills), not only the installed ones.
- **Saved prompt list.** It shows every saved prompt, not five: there is no usage to rank prompts by (inserting one into a draft is not recorded), and the list is short.
- **Saved prompts picked here** are added to the chat's system prompt by the daemon (after the global system instructions, before project tracking), in the order picked, each once. An id that no longer names a prompt adds nothing. A Sandbox chat gets none, as it gets none of the user's own instructions.
- **Existing system-prompt values.** The per-chat System prompt was never built (the row was a placeholder), so no per-chat value exists to migrate. The global free-text `systemInstructions` setting is untouched and still applies to every chat; saved prompts are added after it. No stored text is dropped or rewritten.

## Work modes retired (2026-12-04)

Better review, Design and Best output no longer exist. They add nothing to the system prompt (the daemon's work-mode text and `workModePrompts` catalog entry are gone, and the turn golden no longer holds it), and the desktop has no UI to choose, show or turn one off, and writes no `workMode` into saved modes or defaults.

- **Migration.** A chat that has a `workMode` reads it as the skills it named, merged after any `approachSkills` already there without repeats, and `workMode` is removed: Better review is `review` and `security-review`; Best output is `plan`; Design has no built-in skill, so it adds none and only has `workMode` cleared (the chat's own skills stay); `default` and any unknown id add nothing. Only built-in skills are mapped (a test keeps every name in the table built in): marketplace skills such as `review-council` and `a11y-audit` are not, and the modes' own instructions text is not carried over ([decision 0175](../../docs/decisions/0175-retired-work-modes-become-built-in-skills-in-chats-and-nothing-elsewhere.md)). The table is `crates/nekko-js/src/work_modes.json`, which only the daemon reads (the desktop never reads or writes `workMode`). It runs when a chat file is read (so the chat is rewritten migrated the next time it is saved). **A saved mode's options and the new-chat defaults only lose their `workMode`**: it is dropped when the settings file is loaded and when a chat is made from a saved mode, with no skills added, so a mode such as Default "optimized" that had Better review does not gain review skills. It is idempotent: with no `workMode` left it changes nothing. Nothing is edited on disk by hand or by a one-off script.
- **A skill name the library lacks.** Names are kept as written, because the library lives in the app and a name that does not resolve is harmless: the composer skips it on send, the picker lists it as "No longer saved" so it can be removed, and the skill works again if the user installs it. Nothing is guessed or dropped.
- **Phones.** The phone allowlist still accepts `workMode` (older apps send it) and the native apps are not changed. The daemon maps a `workMode` in a `setOptions` write through the same table: its skills are added to the chat's `approachSkills` and `workMode` is not stored; `default` is a no-op. A phone no longer sees a work mode on a chat, so it reads as the default.
- **Saved modes.** A saved mode stores `approachSkills` and no `workMode`; one without `approachSkills` (the starters) matches any chat and leaves the chat's skills as they are when applied.

## Boundary

Picking a skill or prompt adds text the user already saved. It grants no tool, approval, network or model access, and changes none of the chat's privacy or sandbox settings.

## Not yet

Saved prompts inside a saved mode; inheriting skills and prompts in forks and sub-agents; the Local Web UI and phone pickers.
