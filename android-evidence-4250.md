# Android evidence for PR #4250

Base `91fec84a592d463005e15cf1d3bf8a91f8d26ad9`; final `eee151773631e840dee1f38d659ce0637a3f9f9f`. Same light fleet fixture, Android 36.1 Google Play x86_64 build BE4B.251210.005/14574095, 1080 × 2400 at 420 dpi.

| State | Before | After |
|---|---|---|
| All computers | ![Before: All computers](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-91fec84-before-chatlist-9-all-computers.png) | ![After: All computers](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-eee1517-after-chatlist-9-all-computers.png) |
| Grouped by computer | ![Before: Grouped by computer](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-91fec84-before-chatlist-10-by-computer.png) | ![After: Grouped by computer](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-eee1517-after-chatlist-10-by-computer.png) |
| Source drawer | ![Before: Source drawer](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-91fec84-before-chatlist-11-show-chats-from.png) | ![After: Source drawer](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-eee1517-after-chatlist-11-show-chats-from.png) |
| Office only | ![Before: Office only](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-91fec84-before-chatlist-12-office-only.png) | ![After: Office only](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-eee1517-after-chatlist-12-office-only.png) |

[Final drawer and filter recording, 3.6 seconds](https://github.com/nekko-labs/nekko-agent/releases/download/pr-media-10/pr-4250-android-eee1517-drawer-filter.mp4)

Offline assembleDebug and assembleDebugAndroidTest: successful in 13 s. ChatListViewTest#oneListAcrossComputersAndThisPhone: OK (1 test), 21.788 s. Fresh headless AVD removed. All nine remote assets downloaded and SHA-256 matched. Automated pixel comparison and sampled recording-frame matching only; no human playback or visual approval. The raw baseline recording has no reliable timing; no speed comparison. Portrait only, not foldable posture coverage.
