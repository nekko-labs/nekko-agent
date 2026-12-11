---
title: "Streaming reply text: the accent wave and word-by-word fade (2026-12-11)"
area: chat
---

# Streaming reply text

Issue: [#4676](https://github.com/nekko-labs/nekko-agent/issues/4676). Android: [#4680](https://github.com/nekko-labs/nekko-agent/issues/4680). Design: [research-sources-and-streaming-gradient-design-v4.html](../../nekko-designs/research-sources-and-streaming-gradient-design-v4.html) (frames A, B, 1, 3, 4; v1 to v3 are the rounds before it).

## Intent

While Nekko writes a reply, the text it is writing should feel alive and clearly "in progress" without being noisy, and once it is written it should read like any other text.

- The text stays the regular ink colour. A wide, soft band in the theme's accent colour (plum by default) drifts left to right through it, one eased pass about every 4.5 seconds.
- New text arrives a word at a time: an unfinished word waits until it is whole, and each new word fades in quickly.
- There is no trailing dot or caret.
- Only the text still being written moves. When the turn ends the band stops and the reply is plain text; finished history never animates.
- Reduced motion (the OS preference, or [Settings > Accessibility > Reduce motion](../platform/accessibility-reduce-motion.md) set to Always) turns off both the band and the fade. Words still stream whole.

Rounds of the design: v1 had a light highlight sweeping plum text with a pulsing dot; v2 a narrow darker wave and a letter-by-letter fade; v4 (this) keeps ink text with only the wave in the accent colour, wider and slower, and streams by words without a dot.

## How it behaves

- **Desktop:** the live reply (the last text block of the running turn) is cut at its last whole word before it renders. The band is one layer moved by transform over the reply and blended into it (screen on light themes, multiply on dark), so it tints the ink it passes and leaves the paper almost unchanged; on dark themes the paper under the band darkens very slightly. New words fade in through four quick steps using the browser's text highlights, without changing the reply's DOM. Links and code keep their own colours and are tinted the same way.
- **iPhone:** the same cut at whole words in the computer chat and in chats run on the phone, the same band over the reply with the same blend per appearance, and new words fade in as the text grows.

## Acceptance

- While a reply streams, no half-written word is shown, and the accent band passes through the text; the text colour itself is unchanged.
- When the turn ends, the full text (including its last word) shows at once and nothing moves.
- Under reduced motion, from the OS or the setting, nothing moves while streaming.
- Streaming stays inside the speed contract's per-frame budgets (`stream_frame_work`, the long-reply and concurrent probes): the band costs no main-thread work per frame and the fade's work grows only with the new text, not the reply's length.

## Status

`[implemented 2026-12-11; desktop unit-tested (word cut, fade steps, band on and off, CSS) and its CSS checked rendered in Chromium in both themes; iPhone captured streaming in the simulator in dark and light (fixture -uiTestReplyVoices -uiTestStreaming); speed contract to be confirmed on the PR's run; not yet checked on a device]`
