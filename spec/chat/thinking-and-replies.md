---
title: "Thinking and replies"
area: chat
---

# Thinking and replies

User intent: in a long agent turn, tell the agent thinking apart from the agent talking to you. Reasoning, progress notes and the closing reply used to read the same, so the reply was easy to skim past, and a question or a step left for the person got lost further up the turn ([#1574](https://github.com/nekko-labs/nekko-agent/issues/1574)).

## How a block reads

- `[implemented; focused tests and hidden desktop captures at 1500px and 700px]` **Thinking is quiet.** Reasoning and progress notes between steps carry the thought icon on their left, in the transcript's gutter. Their text is in the normal ink colour, not faded: the icon alone marks them as thinking (changed 2026-11-14, [#2773](https://github.com/nekko-labs/nekko-agent/issues/2773), because the soft ink read as faded).
- `[implemented; 56 focused tests, desktop typecheck and hidden Electron computed-style/geometry comparisons passed; before/after PNGs captured, pixel inspection blocked by image-tool errors]` **The reply stands out without a card.** In desktop and the shared Local Web UI, the closing summary/reply after tool calls uses only a straight accent-colored left border, with no tinted background, surrounding border, or rounded corners. Its spacing, text alignment, topic headers and message actions stay unchanged; mid-turn attention panels keep their existing treatment. A reply with no steps before it has nothing to stand out from, so ordinary conversation stays plain prose. This is display-only: stored messages, model calls and privacy boundaries do not change. Native iOS and Android retain their existing panels.
- `[implemented; focused tests and hidden desktop captures]` **What is left for you stands out wherever it is.** A mid-turn message that names a topic, or that stops on a question, sits on an attention panel instead of reading as a note. A note that only asks itself something in passing stays quiet.
- `[implemented; focused tests and hidden desktop captures]` **A note is not the end of anything.** Notes between steps no longer say Done, and no longer repeat the reasoning their step already shows.
- `[implemented; column positions measured in the hidden captures, voice settling covered by focused tests]` **Text does not move.** While a turn runs, its newest text has no voice yet, because it may be a note or the reply. It settles when more follows it or the turn ends. The icon and the panel live in the gutter, so settling changes the look without re-wrapping the text.
- `[implemented; panel and message edges measured in hidden captures at 1500px and 700px; not yet checked in the packaged app]` **Panels stop where your messages stop.** A panel's right edge lines up with your own messages, so it keeps the same space from the swipe-left times. All agent text stops 14px short of that edge, so a panel has room for its padding and a block that settles does not re-wrap.

## Topic headers

- `[implemented; focused tests and hidden desktop captures]` A line of its own that names a topic, as a Markdown heading or a bold label, is drawn as a header with an icon: questions, next steps and actions, commands to run, decisions and assumptions, and summaries (Summary, Changes, Verified, Not verified / blocked). Words after the label become the section's first line. The icon carries the colour, and only what asks something of the reader is loud.
- `[implemented; focused tests and hidden desktop captures]` A settled message that closes on a question with no label gets a Question header. It only applies to replies and mid-turn messages, not to ordinary conversation, where ending on a question is just how people talk.
- `[implemented; golden fixtures, not checked against live models]` The system prompt asks every model to use these labels in any message of a turn, and to end a message with its question.

Topics are read from the text the model wrote, with no model call and no change to what is stored. Copy and Find in this chat keep working on the original text. Only agent text is read this way: your own messages and reasoning render as before.

## On the phones

- `[implemented; Kotlin and Swift unit tests with the desktop's cases, emulator and simulator captures of a fixture turn]` The iOS and Android transcripts draw the same three voices and topic headers ([#1580](https://github.com/nekko-labs/nekko-agent/issues/1580), TASKS VOICE-3). The thought icon and the panels' edges sit in the transcript's 16pt side padding, so a block that settles its voice does not re-wrap. A phone puts the closing question's header over the question's own paragraph rather than over the whole closing run of text.

## Limits

- Labels are recognised in English. A reply in another language gets its panels and the closing question header (`？` counts), but a translated label stays bold text.
- A model that ignores the labels still gets the panels and the closing question header, not the other headers.

## Compact iOS transcript (#2452)

- `[superseded on iPhone 2026-12-09]` Philip: "there's still an issue of showing collapsed progress notes. Let's consolidate on simple prompts where the single status line updates with the progress. If they expand it, they see all the details and progress notes are expanded too." The iPhone no longer gives each note its own Progress note row. When a chat's working steps are folded ([Smart working steps](smart-working-steps.md)), settled progress notes fold with the steps into the turn's one status line, which reads the latest note while the turn runs (plain words, first line) and *Took N steps* after. Opening the line, or a chat whose steps show, draws every note in full with the thought icon. Text still being written stays on screen until its voice settles, since it may be the reply. Unit-tested (SimpleModeTests) and captured in the simulator (AgentsListFixesEvidenceTests). Android still folds each note on its own (the gaps table).
- `[before 2026-12-09]` Settled working/progress notes start collapsed behind a 44-point Progress note disclosure in both Simple and Detailed modes. Explicit expansion shows the original text. Model reasoning keeps its existing collapsed Thought disclosure. Replies and attention messages, including questions and next steps, are not folded. Unclassified streaming text stays visible until its voice settles.
- [implemented on branch; native verification pending] A user-role continuation envelope beginning with the exact generated prefix `Summary of the earlier conversation, compacted to save context:` starts collapsed as Conversation summary. An arbitrary Task and workspace heading is not enough to hide a user message. Messages with attached images stay visible. Expansion preserves the full context; no summary-model call, storage rewrite, context deletion or network request is introduced.
- [implemented on branch; native verification pending] An active iOS chat exposes a borderless, labeled 44-point Hide keyboard control while its composer is focused. Focus drives the control rather than global keyboard-frame notifications. The plain icon label defines an explicit rectangular 44-point hit shape; hosted accessibility audits previously reported only the glyph bounds without it, and the repair still requires native verification. Hardware-keyboard users can also dismiss editing; New chat and forms retain their existing dismissal behavior.
- Android (2026-11-13, [#2453](https://github.com/nekko-labs/nekko-agent/issues/2453)): the same two folds. A reply in the working voice is a **Progress note** line, folded; a recognised continuation envelope (`ConversationContext`, the iPhone's exact opening, split at the last separator) is a **Conversation summary** line, folded, with the merged prompt kept as its own bubble. Each line is a 48 dp target that says expanded or collapsed to screen readers; opening shows the original text, unchanged, which can still be copied. Replies, things left for the reader and text not yet settled stay open. Android needs no Hide keyboard action of its own: the system's navigation bar already offers it. Verified on an API 37 emulator with matched before/after (QuietTranscriptDeviceTest) and JVM tests (ConversationContextTest). Folded/unfolded devices and hardware keyboards still require native verification.
