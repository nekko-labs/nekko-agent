---
status: accepted
date: 2026-12-10
---

# 0175. Retired work modes become built-in skills in chats, and nothing anywhere else

## Context

Work modes (Better review, Design, Best output) were a per-chat setting that added instructions to
the system prompt. They overlapped with skills, which already do the same job in a way the user can
see, pick and order, and the instructions they added were text the user could not read or edit in
the app. Work modes are retired (see [several skills per prompt, and saved skills and prompts per
chat](../../spec/chat/several-skills-and-saved-prompts-per-chat.md) and the [retired work
modes spec](../../spec/context/work-modes-a-better-chat-in-one-click.md)). Chats, saved modes, the
new-chat defaults and older phone apps still carry a `workMode`, so something has to say what it
becomes. The first table also named two skills that only exist in the marketplace
(`review-council`, `a11y-audit`), which a chat does not have unless the user installed them.

## Options considered

1. **Built-in skills only, instructions dropped (chosen).** Each mode maps to the built-in skills
   closest to it. Every chat has them, so the result is the same for every user. Design has no
   built-in skill to map to and ends up with none. Cost: a Design chat loses what the mode did.
2. **Marketplace names too, kept as written.** Better review would be `review`, `security-review`,
   `review-council`, and Design `a11y-audit`. Whether a name works depends on what that user has
   installed, so the same migration gives different chats on different computers, and the rest show
   "No longer saved" in the picker.
3. **Turn each mode's instructions into saved prompts.** Keeps the behavior, and it is visible and
   editable. More work (a prompt per mode, ids, naming, and what to do when the user already has one
   with that name) for modes that are being retired.

## Decision

Option 1. The mapping is `crates/nekko-js/src/work_modes.json`:

| Work mode | Becomes |
| --- | --- |
| Better review | `review`, `security-review` |
| Best output | `plan` |
| Design | no skills |
| `default`, any unknown id | no skills |

- **Chats and phone patches convert.** A chat that has `workMode` gets those skills added to its
  `approachSkills` after any already there, without repeats, and `workMode` is removed. A phone's
  write of `workMode` goes through the same table. A Design chat only has `workMode` cleared, and
  its own skills stay. It is idempotent.
- **Saved modes and new-chat defaults drop `workMode` and gain nothing**, so a saved mode never
  gets skills it did not list.
- **Marketplace-only skills are not mapped.** A test keeps every name in the table a built-in skill.
- **The modes' instructions text is not carried over.**

## Consequences

- The result is the same on every computer, and the skills show in the Skills picker and the Context
  Inspector like any other.
- A chat that was on Design is now a plain chat, and a Better review chat no longer runs
  `review-council`. Both are in the marketplace for the user to add.
- A new work mode would be a new skill or saved prompt, never a new table entry for a name that is
  not built in.
- Wrong if users ask for the Design behavior back: the answer is then a built-in skill, not a mode.
