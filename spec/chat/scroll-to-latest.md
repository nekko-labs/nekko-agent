---
title: Scroll to latest
area: chat
---

# Scroll to latest

Implemented in the shared desktop and Local Web UI transcript. Focused geometry tests, desktop typecheck and 18 isolated Electron interaction checks pass; visual inspection of the final evidence remains pending.

Readers browsing earlier messages need a way back to the newest message even when the conversation is idle or completed.

- A floating **↓ Scroll to latest** pill sits at the bottom center of the transcript, above the composer, whenever the transcript is unpinned from the bottom.
- It appears on scrolling up without waiting for new output. Existing bottom proximity tolerance remains unchanged.
- Clicking it returns to the latest message and resumes following new output. Returning manually also hides it.
- It stays hidden at the bottom and in an empty chat, and is contained at narrow widths.
- This reuses the existing transcript navigation and does not change stored messages, make requests, or collect data.
- On iPhone and Android, the same label and down arrow appear in a centered pill above the message box in both computer and phone-only chats. Scrolling back pauses following even during a reply. Tapping the pill or scrolling to the end resumes it. The pill overlays the transcript without moving the messages and keeps a full touch target (44 pt or 48 dp). Implemented; physical-device verification pending.
- `[fixed 2026-12-24, #5653]` On iPhone the pill stayed up after the reader scrolled back to the end by hand: the distance to the end counted the title and message bars twice. It is now measured from what is on screen, and the two jumps to the end that use it count from under the title bar and wait for the content or the bar to change size, never for a drag. `ChatRefreshTests` checks the pill is gone at the end.

Regression command (from the repo root): set `NEKKO_LAYOUT_FIXTURE=transcript-scroll-fixture.tsx`, `NEKKO_LAYOUT_SANDBOX=scroll-latest-sandbox.cjs`, and `NEKKO_TEST_LABEL=after`, then run `node apps/desktop/scripts/layout-evidence-integration.cjs`. The fixture uses synthetic records, blocked network access and an isolated, non-focusable off-screen Electron window.

## iPhone: a chat opens on its latest message (2026-11-08)

User intent: opening a chat shows its newest messages straight away, without having to touch the screen.

- Bug: opening a chat on the iPhone could show an empty transcript (the composer and plan card drawn, no messages) until the reader scrolled even slightly, then the messages appeared. The transcript is a lazy stack in a bottom-anchored scroll view. When it arrived in one go after the empty chat was laid out (or a re-read replaced it), the jump to the end happened in the same update as the new rows, before the stack had built the rows at the end.
- Fix: whenever rows are added or replaced (not a streamed token) while the reader is at the end, and when a chat opens with its saved copy already there, the transcript scrolls to its end again after layout (about 30 ms, then 150 ms, never animated). Scrolling to the end marker makes the stack build the rows there. Streamed tokens follow as before; a reader in the history is not moved.
- Acceptance: a long chat whose transcript arrives a second after it opens shows its last message and the one above it on screen with no touch. The keyboard, approval and question cards keep the latest message above them as before.
- Regression: `ChatRefreshTests.testALateTranscriptShowsItsEndWithoutScrolling` (fixture flag `-refreshSlowFirstRead`), run by the Native iOS workflow. Status: implemented. Whether the new UI test fails on the old code has not been checked yet, and the fix has not been seen on a device. Android's chat list is not known to have the problem and is unchanged.

## Desktop: pull a chat up to refresh it (2026-12-24, [#5693](https://github.com/nekko-labs/nekko-agent/issues/5693), [#5752](https://github.com/nekko-labs/nekko-agent/issues/5752), [#5775](https://github.com/nekko-labs/nekko-agent/issues/5775))

User intent (Philip, 2026-12-24): the phones' pull-up refresh on the desktop too. Later that day: Nekko is already on the message box here, so he stays where he is instead of moving down and coming up in the middle. The spinner pops up next to him, he is startled, watches it, and closes the page behind him. The swipe it takes is a little shorter than it was. On 2026-12-25: the pull has no upper limit, and Nekko brings the page back down in the end; a scroll that reaches the end carries on into the pull; and the motion should be as fluid as the design. The phones keep their own act, in [Native iOS app](../phone/native-ios-app.md) under "Refresh an open chat from the end".

- Scroll down again from the end of a chat and the page lifts off the message box behind Nekko, who looks up at it. The top of the spinner shows from 42 px, and at 84 px (about 245 px of scrolling; it was 100 and 300) it pops up beside him. He jumps ("!"), puts his paws on the box and watches it go round. Let go: the page waits 68 px up while the chat is read again.
- **The page goes as high as it is pulled.** Past 84 px each 100 px of scrolling lifts it about 30 more, until it is out of sight behind the title. Let go above 140 px and he reaches up with one paw, grips the edge and hauls the page down to the 68 px where it waits; lower than that it settles by itself. If the reader never lets go he does the same after 1.5 seconds, or once the page is 85% of the way up, and the rest of that scroll does nothing.
- However quick the read is, the page comes to rest and he watches the spinner for 0.8 seconds before the tick. The page moves on one spring that never overshoots, so its speed carries over from the pull to the wait. `[fixed 2026-12-25]` A quick read after a long pull used to skip about 30 px in one frame.
- When it is read, the spinner becomes a tick. He reaches back with his right paw, over the page's edge, and pulls it shut behind him in two heaves, his end first. Then he smiles. The closing takes one second (`pagePose.ts`).
- It works with a trackpad, a mouse wheel and a finger on a touch screen, in a chat's own window and in the Agents board, for long and short chats.
- **A scroll that reaches the end and is still being pushed goes straight on into the pull.** No pause is needed (it used to be 170 ms), with a trackpad, a wheel or a finger.
- **A fling never refreshes.** A wheel does not say when a finger lifts, so a trackpad gliding to a stop counts as letting go, before the end as well as past it, as does 170 ms of quiet. A glide is steps that only shrink, for 90 ms and to 80% of their size. A push that is firmer, or that has stopped shrinking, is a hand again, so slowing for a moment does not drop the page for good. Reaching 84 px takes about a fifth of a second of steady scrolling, and steps that look like the start of a glide do not pop the spinner. Something under the pointer that can still scroll keeps the wheel.
- There is only one Nekko, the one on the message box, and he never leaves it. Where he is not up (the **Mascot** is off, an approval has sent him down, the panel message box), the spinner stands in the same place and the page shuts itself.
- A failed read has no tick, no paw and no smile: the spinner sinks and the page shuts itself. Scrolling back up, clicking the page or Page Up takes the page back at once; the read still finishes.
- **Refresh this chat** in the command palette does the same without the gesture.
- Reduced motion fades the spinner in and out, with no jump, paw or bounce.
- No taps: Electron has no way to ask a trackpad for one.
- While the page moves, nothing in the chat is rendered again but Nekko himself, when his face, eyes or paws change; the transcript is moved with a transform and a clip.

Regression: `pagePull.test.ts` (poses, the wheel's rules, the act), and `NEKKO_LAYOUT_FIXTURE=pull-up-refresh-fixture.tsx NEKKO_LAYOUT_SANDBOX=pull-up-refresh-sandbox.cjs NEKKO_TEST_LABEL=pull node apps/desktop/scripts/layout-evidence-integration.cjs`, which drives the real chat in a hidden Electron window (add `NEKKO_PULL_FILM=dark` to film one act). Status: implemented; checked there on macOS with sent wheel events. Not checked: how it feels on a real trackpad and mouse, a touch screen, Windows and Linux.

## Phones: the newest line rests just past the middle (2026-12-24, [#5613](https://github.com/nekko-labs/nekko-agent/issues/5613))

User intent (Philip, 2026-12-23): chat text should not reach lower than a little past the middle of the screen, so there is empty space under it and room for controls that come and go, such as questions.

- A chat at its end rests with its newest line 60% of the way down the chat's area (between the title and the bottom of the screen, measured without the keyboard). Below it is empty ground, then the message box.
- The first message has 10 more points of room under the header than before (22 pt with the header's fade on iPhone, 10 dp on Android; [#5695](https://github.com/nekko-labs/nekko-agent/issues/5695)).
- A chat shorter than that starts at the top and grows down to the line. It no longer hangs from the message box.
- Following a reply, opening a chat, sending and **Scroll to latest** all come to rest on the same line. Older messages scroll through the whole height as before; only the resting place moved.
- `[fixed 2026-12-24, #5653]` On iPhone, **Scroll to latest**, sending and a refresh stopped lower than that, with the newest line at the message box: the end they scroll to was above the empty space, not under it. It is under it now, in paired and phone-only chats. `ChatRefreshTests` and `StreamingStabilityTests` check that the newest line comes back to where it was.
- What opens above the message box (the keyboard, a question, an approval, a tall draft, the plan) uses the empty space first. The text moves up only when that thing is taller than the space.
- A phone folded on the tabletop measures the half above the hinge.
- Paired chats and phone-only chats on both phones. The line is one number in each app: `ReadingLine.share` (iPhone) and `ReadingLine.SHARE` (Android).

Status: implemented on both phones. The arithmetic is unit-tested on both; the resting place was checked in iPhone simulator screenshots for a short chat, a long one and a streaming one. Not checked: a physical phone, a foldable, an iPad's split view.
