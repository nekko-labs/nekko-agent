---
title: "Completion and interruption reconciliation"
area: chat
split-from: SPEC.md (2026-10-22)
---

# Completion and interruption reconciliation

Implemented and verified with 1,124 desktop tests, typecheck, and 80 isolated renderer assertions plus matched completion screenshots: an explicit successful terminal record (`turnStats.stop: complete`) takes precedence over unmatched historical tool bookkeeping when inferring a persisted interruption. An explicit interrupted marker still wins, and unresolved tool calls without successful terminal evidence remain recoverable. A transient inferred interruption banner clears when the completed transcript arrives; provider errors and user-requested stops are not silently cleared. No transcript or private app data is rewritten. Acceptance: completed and genuinely interrupted fixture cases, delayed transcript reconciliation, and isolated light/dark wide/narrow evidence. The exact triggering transcript in the reported screenshot was not accessible in the workspace sandbox.

## A promise to act is not a finished reply (#3981) `[implemented; native-loop tests; live model recovery unverified]`

When a user clearly asks the native agent to do tool-backed work, a reply that stops after promising a concrete action without making a tool call can get **one** follow-up, even without a plan. For example, printing a file-edit call in a code block is not the same as calling the tool. A tool attempt in the current user turn counts even if it failed; older turns do not count.

- Existing continuation for an announced open plan step still takes precedence and keeps its own bounds. The new fallback does not kick in after a continuation unless the loop's existing guards allow it.
- The fallback looks for an explicit action request and a pending promise in the reply. It leaves advice, read-only requests, explicit no-action instructions, questions, completed answers, refusals and permission hand-backs alone. It does not apply to single-shot, no-retry or tool-free runs, or to resumed replies, and does not override Stop or output limits.
- The follow-up is sent to the configured model, not added as a user message to the saved transcript. It never executes printed code or widens tool permissions. Detection errs on the side of missing ambiguous promises rather than taking unsolicited action.

## Failed replies keep their recovery after a restart `[implemented; daemon and renderer tests; not tried against a real provider limit or in a packaged app]`

A reply can fail between steps, for example when the account runs out of usage right after a tool finishes. The transcript then looks finished: no `interrupted` marker, no unanswered tool call. The error only ever reached open windows as an event, so closing the app lost the failure notice along with Retry and Delete last message, and the user had no way to tell the reply never finished.

- When a turn ends on an error, the host saves `turnFailure` on the chat: the error text and the id of the transcript's last message. It is not a message, so it is never sent to a model.
- Opening the chat shows the same notice with the original error, Retry and Delete last message.
- The notice applies only while that message is still the last one, so deleting or restarting past it retires it. Starting the next turn clears the record, and Dismiss clears it for good.
- A Stop is recorded the same way, with the message `Stopped`, and reads "Reply paused" rather than as a failure. A Stop that lands between steps, during a model call that has not streamed anything, leaves no partial reply to mark, so without this record the chat just ended with nothing to say why or to continue. A stopped reply with partial output also keeps its `interrupted` marker.
- **Closing or restarting Nekko Agent is an interruption, not a failure** `[implemented 2026-12-31; tested with the real engine and a stand-in Claude Code]`. A running reply is ended with the app. The next launch shows *Reply interrupted* with **Continue** (automatic recovery still applies when it is on), never *Reply failed* with an exit status. A message with no reply yet gets the same notice. What the reply had written so far is saved before anything it needs is ended, on every engine, so the text a person was reading is still there. That holds when closing the app and a stop signal arrive together, as on logging out: a second signal only forces the exit once the replies are saved (at most a second). When Claude Code does fail, its log line about a model name newer than itself (`unrecognized_model`) is left out of the error, because Claude Code runs that model all the same.
- A transcript that ends on a tool result, with no run active and no `turnStats.stop: complete`, reads as interrupted even with no record, because a finished reply ends with the model's word. This covers chats stopped before the record existed. Dismiss saves `turnFailure: null`, so a dismissed notice of either kind stays gone after reopening, until the next turn.
- Incognito chats are never written to disk, so their failures still end with the app.

### A stopped reply offers Continue and Edit message `[implemented; daemon, unit and hidden-fixture tests; not tried against a live provider or in a packaged app]`

Stopping a reply is a choice, not a failure, so its notice offers the two things a person stops for: carrying on, or saying it differently. The same applies to a reply cut off by a restart ("Reply interrupted"). A failed reply keeps Retry.

- **Continue** picks the reply up from the saved work, with no new message. If nothing was written yet, it sends the message again, and the notice says so.
- It reads **Continue with changes** once a composer choice differs from what the turn began with: model, effort, mode, tools, skills and prompts, files and folders, memory or privacy. Its tooltip names what changed. Changing it back turns it back to Continue. A change made while the reply was still running counts. After the app restarts there is no record of what the turn began with, so only changes made from then on count. The continued reply runs with the choices as they are now.
- **Edit message** scrolls to the message the reply answered and opens its editor. Save & send replaces the message and everything after it, as Edit on the message does. It is not offered for a watch's wake-up, an imported or archived chat, or a subagent's chat.
- On Claude Code and other agent apps, Continue tells the app to carry on instead of sending the prompt again, because its own session already holds the prompt and the tools that ran. The prompt is sent again when that session is not the one that was stopped (another provider or account, or a session the app could not bring back) or when nothing followed the prompt. The saved Stop records `providerId` for this.
- Both phone apps show the notice too, with the same buttons (below).

### Lightweight recovery `[implemented in the native Rust engine; live provider verification pending]`

A caller can opt into a smaller resume request with `resume: true` and `lightweightRecovery: true`. On every model call in that run, including retries, the engine caps the saved-history portion at 32,000 bytes of UTF-8 JSON, including message fields, escaping, separators, and array brackets. It prioritizes the latest user request and favors recent work. Tool requests and their results stay together; the engine may omit or clip history without summarizing it or turning it into instructions. The saved transcript and the normal handling of newly generated work are unchanged.

Claude Code and ACP agent apps cannot use this mode and are rejected rather than silently continuing with full history. Ordinary and automatic resumes are unchanged. The budget covers prior provider-facing history, not system instructions, tool definitions, or anything produced in the resumed turn. A saved compaction summary is included as background if it fits after recent work. The model is told when the summary, whole work batches, or parts of saved work such as screenshots are omitted. If the latest request includes text, it can continue with an explicit notice when its images are left out. If the latest request is image-only and its images cannot be sent, or there is no usable saved request, lightweight recovery stops before making a model call and tells the user how to continue. This is not a token or billing cap.

#### Desktop recovery choices `[implemented; isolated renderer with a synthetic bridge; live providers and packaged app unverified]`

- **Continue** remains the default. **Lightweight continue** resumes the saved reply with `resume: true` and `lightweightRecovery: true`, without adding a user message or saving a summary.
- **Compact & Continue** calls the existing in-place compaction command, then resumes normally so the summary, rather than the archived prefix, is used for future requests. Earlier messages remain readable. Summarizing makes separate model requests and can incur provider charges. The choice requires older turns to summarize and is not available in incognito chats. If the daemon’s compaction plan would summarize any of the interrupted turn, it refuses before making summary requests and leaves the transcript intact.
- The alternatives apply to stopped or interrupted native model chats on this computer with an unchanged saved model selection; Auto/Fusion, external agents, and non-writable or busy chats keep their existing paths. The interface does not change recovery preferences or apply these modes to scheduled retries.
- Recovery setup blocks duplicate requests from the renderer. Once the continued reply starts, follow-up messages can be queued as usual. If the chat changes, a host read fails, or compaction fails or does not retain the interrupted turn in live context, no fallback resume is sent. If compaction landed before recovery was stopped, its summary can remain in the transcript. The user can review the result before choosing how to proceed.

### A reply a new message interrupts is not a failure `[implemented 2026-12-24; daemon, harness and renderer tests; not tried against a live provider or in a packaged app]`

Sending a message that interrupts the running reply (**Interrupt and send now**, or a message Claude Code or an agent app has to be ended for) is the user's own choice, so the chat shows no "Reply failed", no "Reply paused" and no error toast.

- The chat logs it where the reply was cut off: "Interrupted by a new message.", under the partial reply, or as a line of its own when the reply had written nothing yet. It replaces the "resume to carry on from here" note, since the new message is the way on. It is a transcript message, so both phone apps show it and the model reads it.
- The turn ends with an `error` event reading `Stopped` with `interruptedByMessage: true`, and the chat saves `turnFailure: null`, as a dismissed notice.
- A stopped turn always says `Stopped`, whatever it broke on. One stopped while a tool ran used to say `Aborted`, which the desktop showed as "Reply failed".
- If the running reply does not stop in time, the new message stays queued and the reply ends as a plain Stop, with Continue.

### On iPhone and Android (#5592, #5593) `[implemented 2026-12-24; package, unit, simulator and emulator tests over an in-memory computer; not tried against a real limit or on a physical phone]`

A chat opened on the phone after its reply stopped used to just end, with nothing to say whether it had finished or hit a limit. It now shows a notice under the transcript, from the same `turnFailure` record (or the `interrupted` marker):

- **Usage limit reached**, with the provider's message and when the limit resets: the time the message names, read from when the reply stopped, else the latest reset among the provider's spent windows (`limits:get`). Once that time has passed it says the limit has reset. Retry is quiet before the reset and the main button after it.
- **Reply failed** with the error, **Reply paused** after a stop, **Reply interrupted** after a cut-off.
- **Retry** (limit, failed) or **Continue** (paused, interrupted) sends `chat:send` with `resume`, as the desktop does: no new message. It needs the computer online and never waits in the outbox, where it could restart work long after someone asked.
- **Continue with changes** replaces Continue once the chat's model, effort, mode, tools, run settings or folders differ from what the turn began with, as on the desktop. A turn that began on the computer, or before the app started, counts from when the phone first saw it.
- **Edit message** (paused, interrupted) opens the words of the message the reply answered. **Save & send** cuts the chat back to before that message on the computer (`session:truncate`) and sends the new words in its place, with the same photos and skill. A missing model, an unreachable computer or prompts still waiting on the phone are refused before anything is cut. If the computer refuses the message after the cut, its words go back to the message box. It is not offered for a watch's wake-up.
- The computer lets a phone cut a chat under the **Change** switch, logged like deleting or forking one, and only at a message the phone names. A computer from before this refuses the cut, so the chat stays whole and the phone says to update Nekko Agent there. Nothing of the chat comes back in the answer, so a phone with Read off learns nothing.
- A chat a computer scheduled to continue at the reset says so. The phone cannot schedule or dismiss: the host accepts that only from computers.
- The phone's saved copy, a sub-agent's chat and an archived chat show why without the button. The saved copy keeps the record.
- The notice replaces the live error line when both would say the same thing.

Code: `TurnFailure.swift` (what stopped and when it resets, the twin of `limit-reset.ts`), `BegunTurns` (what the turn began with), `ChatModel.resume()` and `editPrompt()`, `StoppedReplyNotice.swift`. On Android: `TurnFailure.kt`, `ChatController.resume()` and `editPrompt()`, `StoppedReplyCard.kt`.

### Continue at reset on a connected computer (#5134)

Implemented on the host; packaged desktops and live provider resets remain unverified. A connected desktop with both Read and Change can schedule or cancel a [one-shot retry](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0103-continue-at-limit-reset-is-the-users-own-retry.md) on the owning computer, or dismiss the notice. The host accepts only a standalone failure update, checks the saved error and last message before editing the time, and returns the same limited chat view as opening the chat. A stale schedule cannot recreate a dismissed failure. Phone permissions are unchanged.

## Replies that reach the output limit `[implemented 2026-10-28; provider and loop unit-tested; Anthropic-family providers only]`

A reply can stop because it reached the model's output cap (`max_tokens`) rather than because the model finished. Thinking counts against that cap, so at a high effort on a long chat a Claude model can spend all of it thinking and write nothing. That reply used to be treated as an empty response: it was sent once more with "Please continue", which spent the whole cap again, and then it showed "the model returned an empty response". The user had no hint that a lower effort would help.

- The provider reports a stop at the output cap (Anthropic's `stop_reason: max_tokens`, also over Bedrock, Vertex and Foundry).
- An empty reply that hit the cap is **not retried**. It reads: "The model used its whole output budget thinking and stopped before answering. Try a lower effort level, or ask for something smaller."
- A text reply cut off at the cap keeps its text and ends with "Cut off: the reply reached the model's output limit."
- An empty reply that did not hit the cap is still retried once with the nudge, as before, because local models can stall mid-loop.
- `turnStats.stop` stays `complete`; the transcript text is what says the reply was cut off.

### Replies that fill the context window `[implemented 2026-12-22; provider and loop unit-tested; not seen from a live model]`

Claude can also stop because the conversation filled the model's context window (`stop_reason: model_context_window_exceeded`). It used to look like a finished answer that ended mid-sentence.

- The reply keeps its text and ends with "Cut off: this chat has filled the model's context window. Compact the chat or start a new one to continue."
- An empty one is not retried. It reads: "This chat has filled the model's context window, so there was no room to answer. Compact the chat or start a new one."
- A tool call in a reply that stopped this way is not run, because it may be incomplete. A sub-agent that stops this way is reported to its parent as partial.
- Chats a phone runs on its own, without a computer, do not show either note yet.

Planned: the OpenAI-compatible, ChatGPT and Ollama providers do not yet report their own length stops (`finish_reason: length` and equivalents).

## Late provider accounting cannot restart a reply

Implemented with regression coverage (#2253): `usage` events enrich an existing
live run but do not create one, resume a wait, or resurrect a turn after `error`
or `done`. Claude Code can emit an API error before its final usage totals and
intentionally not repeat that error. The daemon must not retain an accounting-only
replay, and the desktop must not adopt it as a new empty “Working” reply. Active
usage accumulation, the finished transcript handoff, and genuine subsequent
progress still work. This changes no provider billing or persisted usage logging.

Verification: focused daemon/desktop regressions and a hidden synthetic desktop
journey compare the unchanged base with the fix. The exact reported conversation
and real multi-device sync are unverified; this finding does not establish that
sync caused the report. Rejected-send and event-lag recovery are separate scope.
