---
title: "Loading skeletons on the phone (iPhone and Android, 2026-12-04)"
area: phone
---

# Loading skeletons on the phone (iPhone and Android, 2026-12-04)

**User intent:** Philip asked (2026-12-04) for the desktop's new loading skeletons (hairline outlines that type in, lighting up in the accent as they start; see [loading skeletons](../desktop/full-pane-dot-wave-and-pixel-view-reveal.md#loading-skeletons)) to be used in the phone apps too, while chats load and while a live chat loads.

**Status `[implemented on iPhone and Android 2026-12-04; the iPhone chat checked on the simulator (iPhone 17 Pro, `-uiTestChatRefresh -refreshHoldFirstRead`); both Android skeletons checked on an API 36 emulator by `LoadingSkeletonTest`; the iPhone chat list skeleton, and the Android skeletons inside the real chat and list screens, checked by build only]`.**

- **A chat with nothing to show yet** (first open, no saved copy, or a live chat still syncing from the computer) shows the shape of a chat instead of a spinner: two exchanges, each a question bubble on the right and a three-line reply. A chat that already shows its saved messages while it catches up keeps the small spinner on the iPhone (Android swaps the whole transcript for the loading state, so it shows the skeleton there too).
- **The chat list before its first read** shows six skeleton rows (a glyph and a title) instead of a spinner on the iPhone and the "Loading chats…" line on Android. Offline and empty lists keep their own messages.
- The motion matches the desktop exactly: each outline types in left to right, flashes the accent, settles to a faint ink hairline, holds and clears on a 3.2s cycle, the pieces 120ms apart in reading order. The timing lives once per platform in `SkeletonTiming` (NekkoProtocol on the iPhone, `com.nekko.protocol` on Android) with matching tests.
- A skeleton waits 120ms before fading in, so a quick load never flashes one. Reduce Motion (iPhone) or Remove animations (Android) shows the outlines standing still; on the iPhone they also stand still while the app is not in front.
- Screen readers hear one label per skeleton: "Loading this chat" or "Loading chats…", translated in every app language.

Acceptance: opening a chat that has not loaded shows typing outlines, not a spinner, and the real messages replace them; the chat list's first load shows skeleton rows; with reduced motion the outlines are still. No settings, permissions, network access or stored data change.
