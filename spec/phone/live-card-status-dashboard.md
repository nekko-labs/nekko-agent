---
title: "Live card: one headline, and Review on the card"
area: phone
---

# Live card: one headline, and Review on the card

`[implemented 2026-12-31, #6181; computer, relay and Android unit tested, the Android notification checked on an emulator; the iPhone card is not seen on a real iPhone, and the relay is not deployed]`

Design: [phone-notifications-and-live-card-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-notifications-and-live-card-design-v2.html), Part 2. It replaces the counts dashboard ([decision 0070](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0070-live-activity-dashboard-replaces-chat-chips.md), PR #2047). The notifications beside it: [one updating notification](one-updating-notification.md).

## User intent

One card that says the one thing that matters now, instead of three counts to add up. What needs a person comes first and can be decided from the card, safely.

## What the card says

The first line that applies is the headline. A tap opens that chat, or the chat list when no chat is named.

| | When | Headline (Standard) | Below | Button |
| --- | --- | --- | --- | --- |
| 1 | A chat waits for you | "Ship the release needs you", or "Docs has a question" | What kind of action it wants, or the question | **Deny** and **Review**, or **Answer** |
| 2 | An error nobody has seen, in its first 15 minutes | "Checks stopped" | "Stopped with an error" | |
| 3 | Chats work | The chat's name, or "3 chats working" | The step it is on | |
| 4 | Chats only watch | The chat's name, or "2 chats watching" | What it watches | |
| 5 | Everything ended | "All done" | "7 finished, 1 stopped with an error" | |

- A small line below says what else goes on ("2 still working").
- **The card starts** for any chat the phone's list shows, not only one the phone sent to. Sub-agents never start it.
- **It leaves** 15 minutes after the last chat ended. Swiped away, it stays away until the app is opened again.
- **An error is seen** once the app was open after it: the phone says so (`card:set { seen: true }`) when it leaves the screen unlocked.
- Finished chats are counted for two hours, as before. Counts are computed before the card's eight-chat limit.
- **iPhone (2026-11-09, [decision 0073](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0073-live-card-counts-the-whole-chat-list.md)):** while the app runs, the counts cover the same chats the chat list shows: every paired computer's and this iPhone's, with each computer's events tracked for Done. The header names that scope ("All computers", or "<computer> + iPhone"), so it is never silent; with one computer and no phone chats it shows the computer's name as before. A local whole-list card wins over the active computer's relay push while the app runs; while it is suspended, the push (that computer only, headed with its name) stands. Before this, a chat building on a non-active computer was missing from the card's Building count though the list showed it.
- A quiet finish updates the card instead of sending a notification while a card is up. Errors and "All done" still notify. If the card turns out to be gone, the finishes it hid go to the one notification.
- **Nekko plum palette** `[2026-11-08; contrast computed; native render pending in the deploy:ios batch]`: user intent: the card should match the app's new design, not the old grey and violet. On the Lock Screen and in the Settings preview the card sits on the brand plum ground `#190019` (the app icon's tile and launch screen), washed with the accent from the top (16% to 4%, as the app's coloured ground does in dark). The header carries the pixel Nekko mark instead of a dot. The main button is the Dark Nekko accent `#C084B5` with ink `#0C0C11` (6.7:1); secondary buttons are the plum of the app's message bubbles `#3A1438`. Soft text `#A3A1B0` reads 6.4:1 and the attention amber 9.4:1 on the wash's brightest part. The expanded Dynamic Island keeps iOS's black. The widget extension can't see the user's chosen theme, so the card always uses the default Dark Nekko palette.

## Review, on the iPhone

An approval shows only the kind of action ("Wants to run a command"): the command never travels through the relay in the clear or Apple's push service.

1. **Review** asks for Face ID or the passcode, reads the call from the computer over the encrypted connection, and shows it on the card for 60 seconds.
2. **Allow** then allows exactly that call. If the chat asks for something else by then, the card says so and nothing is allowed.
3. **Deny** needs no review.

The card offers **Open** instead of Allow for: high risk; more than 80 characters or more than one line; hidden or direction-changing characters; and any call with more to it than the one value the card can show. These are read in full in the app.

## Android

Android adapts it to the ongoing notification (a Live Update on Android 16): the same headline, order and words (`CardWords.kt`), one button (**Review** or **Answer**) that opens the chat, where approvals are decided behind the app lock. Kept different: a notification can't show a call after a fingerprint, so there is no Allow on it. When Android hides sensitive content on the lock screen, the words of Minimal are shown there.

## Levels

| Level | The card shows |
| --- | --- |
| None | No card (Android keeps "Staying connected") |
| Minimal | How many chats need you, work or ended. No names; **Open** only. |
| Standard | Also names and steps |
| Detailed | Also the latest reply line |

On the iPhone, names, steps and replies pass through the relay and Apple's push service at the level chosen. Android's card is built on the phone. Settings draws the same card from the same code at each level.

## Voice, no longer on the card

Neither card shows Talk to Nekko. The iPhone's capture code and Android's voice sheet are still in the apps, unreachable from the card, until the phone test in Part 5 of the [design report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/phone-notifications-and-voice-design-2026-12-27.md) decides whether they come back or go. What that code does:

### Voice grammar and boundaries

The initial command grammar and dispatcher replies are **English**, separate from composer dictation commands:

| Command | Behavior |
| --- | --- |
| `status` | Summarizes the same scoped dashboard; offline/stale and partial data are labeled. Aliases include `agent status` and `what is happening`. |
| `send to NAME saying MESSAGE` | Resolves a unique full chat name and stages a confirmation; sends nothing yet. A colon can replace `saying`. |
| `confirm send to NAME saying MESSAGE` | Requires the same computer, target id/name and exact message within 60 seconds. |
| `cancel` | Clears pending confirmation/current input, not previously queued or dispatched work. |

Missing, ambiguous, changed or expired targets/confirmations are refused with an app handoff, not guessed. Plain speech never becomes a prompt to `focusId`. No free-form assistant, tool approvals, stop-work command, destructive operation or other general action executor is implemented. Existing in-app authorization still applies.

- **iOS 18+:** `TalkToNekkoIntent` is an authenticated `LiveActivityIntent` conforming to `AudioRecordingIntent`. Authentication precedes bounded capture. Protected-data and computer-scope checks guard dispatch. Background Lock Screen recording is a source implementation, not a physical-device claim.
- **iOS microphone permission (2026-11-09):** iOS cannot show the microphone or speech-recognition prompt from the Lock Screen; it holds the prompt until the app opens, so the first tap used to appear dead (and left the runner busy, so later taps, Cancel and Finish did nothing visible). Now a Lock Screen capture never waits on a prompt: without the microphone permission, the card's main button is **Allow microphone**, a link that opens the app and asks at once (speech recognition too, while unasked), or opens Settings when the microphone was turned off there. The app publishes whether the microphone is granted to the App Group (`VoiceReadiness`) on launch and each return to the foreground and redraws the card when it changes. A tap that still finds a prompt needed (stale flag, or speech recognition unasked while the computer can't transcribe) stops with "Microphone access needed. Tap Allow microphone." The app never starts listening on its own after the permission is granted.
- **Recording reliability (#4555):** On iPhone, the card only says Listening after the microphone starts; an inherited card clears old voice state and a capturing card expires its microphone claim independently of chat updates. **Stop listening** keeps what was said; **Cancel** discards it. While transcribing, the mic is off and the card says Processing. The elapsed timer is removed. On both phones, app-wide commands accept an optional Nekko address including Neco. Common spoken punctuation is applied to message text, not chat names or command routing. Sending still requires the same target and formatted message in an explicit confirmation. No new recording permissions, transcription services or transcript display. Physical iPhone capture and ActivityKit expiration still need verification.
- **iOS listening feedback (2026-11-09):** one tap listens until the first pause, no second tap needed. While listening the card shows "Listening… speak now" with what to say (`status`, or `send to` a chat name, `saying`, the message), then "Hearing you…" once speech starts (amber mic, "Pause when you’re done. Nothing is sent until you confirm."), and Cancel and Stop listening throughout; then Processing (Cancel, Open app) and Sending (Open app). The collapsed Dynamic Island shows a microphone while listening. What was said is never drawn.
- **iOS Cancel and Stop listening (2026-11-09):** Talk to Nekko returns once the microphone is open (or the attempt ended) instead of after the whole capture and delivery, so Stop listening and Cancel, intents of their own, never wait behind it; a background task carries the capture and delivery, and the app declares the `audio` background mode for Lock Screen recording. A start that has not opened the microphone in 15 s (60 s in the app, where a prompt may be up) cancels with "Not sent. The microphone didn’t start. Open app to try again."
- **iOS 17:** Open app for voice opens the chat list, without automatic listening or an app-wide voice sheet. No no-app voice promise applies.
- **Android:** the notification opens a foreground sheet behind the app lock, then requires an explicit Listen tap. No background microphone. Capture and dispatch require the resumed, unlocked, uncovered app on the original computer; pause, cover, disposal or computer change cancels capture and invalidates late results. The existing Dictation engine is used; phone recognition may use its provider's network service, unlike iOS's on-device-only phone fallback.
- **iOS capture scope:** capture pins the intent's computer and its transcription caller before capability/permission waits. The active computer must still match and must not be explicitly denied before opening the microphone, dispatching words or uploading audio. Capability and upload calls share the pinned caller, never a fresh mutable-selection lookup. Archived chats are excluded and the confirmed id/name, archive state, card scope and authorization are checked again at persistence.
- **Delivery:** iOS distinguishes queued from confirmed delivery and explicitly says delivery is not completion. Legitimate offline delivery still queues. Processing keeps the card alive and remains cancellable throughout preparation, including the connection wait. A generation guard runs synchronously immediately before outbox persistence; once committed, Sending replaces Processing and hides Cancel; Cancel cannot recall it or claim nothing was sent. Android reports queued, not yet confirmed sent or completed. No secret, credential, raw error or full captured transcript belongs in the Lock Screen payload; dispatcher guidance/results do not echo the full target/message.

## Still to verify

- [ ] iPhone: Review with Face ID, Allow and Deny from the Lock Screen, a refused Face ID, a call that changes, the 60 seconds running out.
- [ ] iPhone: real pushes, after the relay is deployed: a card started and updated while the app is closed, swiped away, and gone after 15 minutes.
- [ ] iPhone: large text, long translations, the Dynamic Island.
- [ ] Android: a real phone's lock screen with sensitive content hidden.

## Code

- Rules, held to `packages/shared/fixtures/live-card.json`: `crates/nekko-remote/src/card.rs`, `LiveCard.swift`, `LiveCard.kt`.
- iPhone: `App/Shared/LiveCardView.swift`, `AgentRunActivity.swift`, `App/Platform/RunActivities.swift`.
- Android: `connection/CardWords.kt`, `Notices.kt`, `LiveCards.kt`.
- Relay: `apps/relay-server/src/push.ts`, `server.ts`.
