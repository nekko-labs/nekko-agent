---
title: "Streaming reply text: word-by-word fade (2026-12-11, wave dropped 2026-12-12)"
area: chat
---

# Streaming reply text

Issue: [#4676](https://github.com/nekko-labs/nekko-agent/issues/4676). Android: [#4680](https://github.com/nekko-labs/nekko-agent/issues/4680). Design: [research-sources-and-streaming-gradient-design-v4.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/research-sources-and-streaming-gradient-design-v4.html) (frames A, B, 1, 3, 4; v1 to v3 are the rounds before it).

## Intent

While Nekko writes a reply, the text it is writing should feel alive and clearly "in progress" without being noisy, and once it is written it should read like any other text.

- The text stays the regular ink colour throughout.
- New text arrives a word at a time: an unfinished word waits until it is whole, and each new word fades in quickly.
- There is no trailing dot or caret.
- Only the text still being written moves. When the turn ends the reply is plain text; finished history never animates.
- Reduced motion (the OS preference, or [Settings > Accessibility > Reduce motion](../platform/accessibility-reduce-motion.md) set to Always) turns off the fade. Words still stream whole.

Rounds of the design: v1 had a light highlight sweeping plum text with a pulsing dot; v2 a narrow darker wave and a letter-by-letter fade; v4 kept ink text with a wide, slow accent wave and streamed by words without a dot. On 2026-12-12 the wave was dropped ([#4747](https://github.com/nekko-labs/nekko-agent/issues/4747)): drawn as the letters' own clipped fill, it repainted the whole reply for every streamed word and roughly doubled keypress-to-paint while a reply streamed (local p50 5.3 to 7.2 ms, p95 7.7 to 10.3 ms), failing the speed contract on about half of all PRs. The word-by-word fade stays.

## How it behaves

- **Desktop:** the live reply (the last text block of the running turn) is cut at its last whole word before it renders. New words fade in through four quick steps using the browser's text highlights, without changing the reply's DOM; each step is an opaque mix from paper to ink. Nothing else on the reply moves or repaints while it streams.
- **iPhone:** the same cut at whole words in the computer chat and in chats run on the phone, and new words fade in as the text grows. No band.
- **Android:** [#4680](https://github.com/nekko-labs/nekko-agent/issues/4680) brings the whole-word cut and the fade, without a wave.

## Acceptance

- While a reply streams, no half-written word is shown, and the text is its usual ink.
- When the turn ends, the full text (including its last word) shows at once and nothing moves.
- Under reduced motion, from the OS or the setting, nothing moves while streaming.
- Streaming stays inside the speed contract's per-frame budgets (`stream_frame_work`, keypress-to-paint while streaming, the long-reply and concurrent probes): the fade's work grows only with the new text, not the reply's length. Its highlight styles sit on the live reply alone (`.word-fade`), so no other element of the app pays for them (#1998).

## Status

`[implemented 2026-12-11; wave dropped 2026-12-12 (#4747); desktop unit-tested (word cut, fade steps, motion on and off, CSS has no wave) and measured with the speed contract locally; iPhone builds without the band]`
