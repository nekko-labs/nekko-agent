---
title: "Question pages and comfortable action targets"
area: chat
---

# Question pages and comfortable action targets

Tracked by #2079 (CTA sizing) and #2082 (questions and visible replies).

## Slim buttons for a pointer (2026-11-10)

`[implemented in source; unit-tested; before/after screenshots in the PR]` Philip asked for slimmer buttons across the app. `.btn` is now 28px tall with a mouse or trackpad and keeps the 44 × 44 target only under a coarse pointer (a finger), so the Local Web UI on a phone or a touch laptop is unchanged ([decision 0079](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0079-buttons-are-slim-for-a-pointer-and-44px-for-a-finger.md)). This supersedes the first point below for `.btn` on pointer devices. Composer attachment, dictation and send/stop, and question options and Back, use the 44px target directly and are unchanged. The native iOS and Android apps keep their platforms' own target sizes.

## Composer bar icon buttons match the model chip (2026-11-23)

`[implemented in source; unit-tested]` The composer bar's attach, dictation and send/stop buttons now follow `.btn`: 28 × 28 with a mouse or trackpad and 44 × 44 under a coarse pointer, so they match the 28px model chip beside them ([decision 0117](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0117-composer-bar-icon-buttons-are-slim-for-a-pointer.md), amending 0079). Closed, the dictation island is as wide as its button. This supersedes the previous section's "unchanged" for these three controls on pointer devices; question options and Back keep the 44px target on every device.

## Implemented in this change

- Shared desktop (macOS, Windows, Linux) and Local Web UI `.btn` controls reserve a real 44 × 44 CSS-pixel minimum layout target. Composer attachment, dictation, send/stop, and question option/navigation controls use the same minimum without enlarging their glyphs. Expanded dictation still collapses to a 44px target.
- On narrow composers, the folder summary may truncate down to a 44px minimum before pushing attachment, dictation, or send/stop targets outside the viewport. Target and glyph sizes stay unchanged.
- The native desktop caption/titlebar strip remains a compact chrome exception; these are not primary CTAs. This does not claim every bespoke icon in the app has been audited.
- Desktop/web, iOS, and Android show one question per page. A compact Back icon is at the top left, the page count in the middle, and Skip at the top right. Back is disabled on the first page. The bottom action is Next, then Send answers on the final page.
- Back retains picks and free text. Skip clears only the current page and advances; on the last page it submits answers from all other pages. Skipped questions are omitted from the answer payload and the host formats them as `(not answered)`. Skipping every page resolves the request with an empty answer list.
- Existing single-select, multi-select, free-text, and desktop keyboard entry remain supported. There is no jump-to-page dot row exposing later questions.
- A sending card disables submission and preserves its data if the host rejects the answer. A failure presents a retryable error instead of dismissing the card. Resolved calls do not clear a newer question.
- iOS Back/Skip retain 44pt hit targets; Android uses 48dp navigation targets.

## Optional photo on the first page (#3923)

Desktop and Local Web UI display a reason and **Attach photo** only for an explicit photo request. The picker opens only on click. One PNG or JPEG can be staged with a preview and removed before submitting. There is no upload on selection. Answer without a photo, or use Skip to clear both the first page and its staged photo. Back preserves a staged photo; the final button says when a photo will be sent. Blank photo reasons do not change the card, and the engine does not forward unsolicited photos or external photo URLs. Native phone cards still accept their existing no-photo answers.

## Optional folder requests (#4244)

Ordinary questions never need folder access. The host accepts environment actions only on a question that explicitly explains why a missing folder or repository is needed. Otherwise, option labels and descriptions remain ordinary answers, even if a model filled in action fields. The ChatGPT subscription request keeps optional tool arguments optional.

On desktop and Local Web UI, an offered folder is identified in the card. Selecting an option or pressing Enter on the card does not open the picker. Activate **Choose folder…** (or **Add folder** for a known location) to grant access, or choose another answer or **Skip** to continue without adding anything. Cancelling keeps the question open and adds nothing. The agent only gets an addition note on success. The shared host validation also applies to native phone clients, which retain their existing folder sheet.

## Answer visibility

See [Clarification answers remain visible](clarification-answers-remain-visible-in-chat.md). Desktop live turns now project the same literal answer row as saved messages, so live-tail replacement cannot hide it. Projection is deduplicated by tool call and survives replay, retry, and settlement; it adds no model-facing message.

Native phone transcript outputs are projected after saved/live reconciliation, not fed back into the prompt-merge reducer. Successful `ask_user` outputs with the expected complete wrapper become literal user-style answer rows; failed, unrelated, orphaned, and incomplete results do not. Projected rows cannot be fork/edit anchors. Valid long answer output is not clipped by the ordinary 4,000-character tool-detail cap before projection. The existing relay transport cap still applies.

## Verification status

- Windows hidden Electron fixture: live answer visibility, one mounted question, Back preservation, per-question Skip, final payload, 44px bounds, padded-edge input, and no question-panel horizontal overflow at 1100/390 CSS-pixel widths in dark/light themes. Matched before/after PNGs are captured from real components with synthetic state and a network-blocked bridge.
- Shared TypeScript unit/type checks cover live/saved answer behavior and card markup. Native protocol/form regressions cover literal output, merge/reopen behavior, long notes, and skip state.
- **Pending:** visual inspection of captured images (image tools failed in the implementation session), native iOS/Android builds and page-navigation/device evidence, and an actual macOS runtime reproduction/confirmation. Shared-code test success is not a macOS or native-device visual sign-off.
