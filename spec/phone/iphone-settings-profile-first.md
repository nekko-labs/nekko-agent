---
title: "iPhone: Settings with your Nekko Cloud profile first, Computers second (2026-11-17)"
area: phone
---

# iPhone: Settings with your Nekko Cloud profile first, Computers second

Issue: [#2929](https://github.com/nekko-labs/nekko-agent/issues/2929). `[implemented 2026-11-17 on the iPhone, native-unverified: no Mac was available to build or screenshot it]`

## User intent

Philip (2026-11-17, from app 0.10.1005): reorganise Settings like Apple's own Settings. Your Nekko Cloud account is its own section at the very top, like the Apple Account row (iCloud inside it). Computers come second. The screen moves to the quiet design. Computers and the providers on this iPhone show as avatar rows that open for more detail, each list with a simple plus.

## Phone settings refresh (iPhone and Android, verification in progress)

The signed-in profile keeps the existing account mark. A pixel-art membership card opens the account. Free accounts can discover Pro sync and relay benefits without changing permissions or billing. An unavailable sync entitlement on a paid plan shows as unavailable, not an invitation to upgrade. The phone previews pairing and current chat progress for the active computer. The full set of permanent desktop milestones and guided automation are still planned for phones.

Hardware artwork sits directly on the surface. The live connection label comes from that computer’s online socket, not the pairing address. When an active socket becomes a background connection or vice versa, keep its route with it. If the transport is unknown, show state alone. Connect through sits under the computer name. Do not label a local-only pairing Tailscale or promote a custom internet server. Highlight an available hosted Nekko Cloud Relay in gold and explain that choosing both routes is automatic. Keep saved preferences and the last enabled route intact.

## What the user sees

- **Profile**: an avatar (your initial, or the cat when signed out), your email and one line (plan and sync state, such as "Pro · Up to date"; signed out, an invitation to sign in). A tap opens Nekko Cloud: sign-in, sync, synced chats, devices.
- **Chat-list menu account row** ([#3681](https://github.com/nekko-labs/nekko-agent/issues/3681)): Search and Settings are independent controls in a compact group at the top. The bottom row names the one active Nekko Cloud account, or invites sign-in, and expands to Profile, Customization, Usage and limits, and Connectors. `[2026-12-07]` The menu is now the [glass side panel](iphone-glass-side-panel.md): the account row sits at its foot beside Settings and expands to Profile, Customization and Usage and limits; Connectors moved to the panel's More. The middle keeps computer and app destinations. Account and computer exit actions do not return to this general menu.
- **Computers** (second): each paired computer is an avatar row (its icon, a dot for whether it can be reached, its name, "Online · Internet relay") that opens its page. **Add a computer** (plus) starts pairing. **Open at launch** shows when there is more than one computer. **Manage computers** opens the list with Nekko Cloud's computers, rename and forget.
- **Models on This iPhone**: each provider is an avatar row that opens its page; **Add a provider** (plus) opens the provider buttons ([#2931](iphone-provider-buttons-and-anthropic-choice.md)).
- Then Connectors and Connection, and the rest of Settings in its old order.
- The screen is a plain list: no grouped cards or rules, 20-point gaps between groups, groups told apart by their label.
- **Exit actions stay with what they affect** `[implemented and verified 2026-11-29 on an iOS 27.0 iPhone simulator]`: the general chat-list computer menu has no **Sign out or disconnect** submenu. A computer's connection toggle and **Sign out this phone** remain on that computer's own settings page, with the existing destructive confirmation. Nekko Cloud account **Sign out** remains under Settings → Profile and asks for confirmation before ending the account session. The separate search/settings bar and account-switcher layout remain planned in #3681.

## Status

The Settings profile-first screen remains unverified for Dynamic Type, VoiceOver and both appearances. Not moved yet: the inner pages (Computers list, Cloud, Customize) keep their older grouped style. The Computers list keeps its older rows.

The chat-list menu layout is implemented for the empty/signed-out and one-account states in #3681, with isolated iOS 27.0 simulator evidence. It reads the existing single `CloudSync.Account`; it does not change credentials, account state or engine state. **True multi-account switching is planned, not implemented.** It is blocked on [#3690](https://github.com/nekko-labs/nekko-agent/issues/3690): engine profiles must first isolate provider credentials, chats, computers, sync keys, connectors, settings and active engine state. Showing a second selectable account before that would misrepresent switching and risk cross-account data exposure.

Android parity for the menu is [#3691](https://github.com/nekko-labs/nekko-agent/issues/3691), itself dependent on Android Nekko Cloud sign-in [#2835](https://github.com/nekko-labs/nekko-agent/issues/2835). The broader Settings parity remains [#2940](https://github.com/nekko-labs/nekko-agent/issues/2940).

Android parity for keeping exit actions out of the general menu is tracked in [#3683](https://github.com/nekko-labs/nekko-agent/issues/3683); it is not implemented by the iPhone change.

## Android (#2940)

`[implemented 2026-11-26 on Android, without the profile; JVM tests and lint pass; not yet seen on an emulator or a phone]`

- **Computers** opens Settings: each paired computer as an avatar row (its icon, a dot for whether it can be reached, its name, "Online · Internet relay") opening its page, **Add a computer** (plus) for pairing, and **Manage computers** for the list. Open at launch stays under New chats, where Android already had it.
- **Models on This phone** comes second: each of the phone's providers as an avatar row with its mark (off and failing ones say so), and **Add a provider** (plus). Both open the phone's providers; Add opens the add form straight away. Android has no page per provider yet.
- The whole screen is quiet: cards become plain groups told apart by their label; a card with its own warning border stays a card.
- **The profile row** (Android 2026-11-29, [#2835](https://github.com/nekko-labs/nekko-agent/issues/2835)): *Nekko Cloud* on top, with the signed-in email or *Sign in to reach every computer on your account*; it opens the sign-in and sync page.
