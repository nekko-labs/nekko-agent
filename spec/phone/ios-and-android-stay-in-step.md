---
title: "iOS and Android stay in step (2026-11-02)"
area: phone
---

# iOS and Android stay in step (2026-11-02)

Philip asked (2026-11-02) that the two phone apps do the same things, for what exists today and for everything new, and look like the same product while each feels at home on its own phone. Why this and not iOS first, Android later: [decision 0061](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0061-ios-and-android-stay-in-step.md).

## The rule

1. **Same features.** A feature on one app belongs on the other, existing or new. Someone who changes phones should lose nothing.
2. **Only a true OS exclusive stays on one app.** If the other OS has an equivalent, build that, the way Apple Pay on iPhone maps to Samsung Pay or Google Pay on Android. A feature stays one-sided only when the other OS has nothing that can do the job, and this file says so.
3. **Native manners, one look.** Each app follows its own platform's design guidance (Apple's Human Interface Guidelines, Material on Android) for navigation, controls, sheets, type and motion. The Nekko themes, mascot, wording and the order of what a screen shows stay the same, so the two read as one product. Icons follow the design system's colours and styles on both (#2451, `[implemented 2026-11-10; Android compiled and unit-tested locally, iOS checked on macOS CI]`): platform line symbols for controls in `inkSoft` at rest, the accent only for a selection, a link or the main action, our own status glyphs for agent status, and the theme's accent as the app-wide tint, so nothing shows the system blue.
4. **A gap is written down.** When one app gets a feature first, the same PR files a GitHub issue for the other app and adds a row to the gaps table below. Removing the row is part of closing the gap.

## Acceptance

- A PR that adds or changes a phone feature either changes both apps or records the gap as rule 4 says.
- A feature's spec file says what each app does, naming the counterpart where the OS feature differs.
- Shared behaviour keeps sharing its test data (the golden files under `crates/` and the fixtures both apps already read), so the apps cannot drift unnoticed.

## Counterparts in the apps today

| Job | iPhone | Android |
| --- | --- | --- |
| What matters now, on the Lock Screen ([one headline](live-card-status-dashboard.md)) | Live Activity, with Review then Allow on the card | Live Update (Android 16); Review opens the chat |
| Counts at a glance | Home Screen and Lock Screen widgets | Home Screen widget |
| One-tap status | Control Center control | Quick Settings tile |
| Open a new chat from the icon | Home Screen quick action | Launcher shortcut |
| A seasonal theme's limited app icon (Spooky, Winter) | Alternate icon (`setAlternateIconName`) | Launcher activity alias |
| Send text from another app | Share extension | Share target |
| Find computers nearby | Bonjour (`NWBrowser`) | Network Service Discovery (`NsdManager`) |
| Device-held signing key | Secure Enclave | Android Keystore |
| Dictation fallback on the phone | Apple's speech recognizer | Android's speech recognizer |
| Stay connected in the background | Background time and grace | Keep-alive foreground service |
| Offer [a crash report](../platform/send-feedback.md#after-an-iphone-or-android-app-crash-6254) on the next open | MetricKit's crash, native ones included | The uncaught-exception handler (Kotlin and Java only) |

| Gap | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| One needs-you notification per computer, and a waiting sub-agent shown on its parent and opened by its tap ([spec](mobile-attention-notifications.md)) | Built 2027-01-01 ([#6330](https://github.com/nekko-labs/nekko-agent/issues/6330)), simulator only | One notification per waiting chat; a sub-agent's wait is not told | [#6331](https://github.com/nekko-labs/nekko-agent/issues/6331) |
| What chats another program started ask, on the Automations page ([spec](../automation/questions-from-programs-chats.md)) | Not built; desktop and Local Web UI only | Not built | [#6334](https://github.com/nekko-labs/nekko-agent/issues/6334) |
| A swipe down on the message box puts the keyboard away, and it stays away when New chat springs back ([spec](phone-composer-panel-and-create-menu.md)) | Built 2026-12-30 ([#6130](https://github.com/nekko-labs/nekko-agent/issues/6130)), simulator only | Not checked | [#6131](https://github.com/nekko-labs/nekko-agent/issues/6131) |
| The chat runs behind the message box and fades into it, no clip line ([spec](phone-composer-panel-and-create-menu.md#the-composer-floats-over-the-chat)) | Built 2026-12-26 ([#5921](https://github.com/nekko-labs/nekko-agent/issues/5921)), simulator evidence | The transcript list ends at a straight edge above the box | [#5924](https://github.com/nekko-labs/nekko-agent/issues/5924) |

## Live card voice gaps (not reachable from either card since 2026-12-31)

Both implementations use scoped counts and initial English `status`, `send to NAME saying MESSAGE`, `confirm send to NAME saying MESSAGE`, `cancel` grammar. No focused-chat fallback, free-form assistant or approvals dispatcher is implemented. Exact confirmation expires after 60 seconds. See [dashboard behavior and pending checks](live-card-status-dashboard.md).

| Capability | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Voice without foregrounding | iOS 18+: authenticated LiveActivityIntent + AudioRecordingIntent path implemented, hardware unverified | Notification opens foreground sheet behind app lock; explicit Listen required; no background microphone | No-app goal remains unmet on Android. Track under dashboard #2046; validate supported native paths before claiming parity. |
| Older OS fallback | iOS 17: Open app for voice opens list without auto-listening | Foreground sheet as above | iOS 17 is an app handoff, not equivalent background voice or an app-wide voice sheet. |
| Recognition privacy | Computer transcription or on-device-only iOS recognizer | Existing Dictation engine; phone provider may use network recognition | Do not promise identical on-device-only guarantees. |
| Native proof | No new native test/evidence pass or physical-device proof claimed | No new native test/evidence pass or physical-device proof claimed | Run native builds/tests, inspect matched evidence and verify device auth/microphone/lifecycle before closing the verification gap. |
| Two-line message box with the mode line ([spec](phone-composer-mode-line.md), `iphone-composer-mode-line-design.html`) | Built 2026-12-17 (#5138), chat screen: + · message · one round button, then mode, model and effort, and the context ring as text; formatting keys in the panel; folder under the title; Mode sheet; still smoke backdrop | Designed (v3); being built under #5135 | New chat on both phones; Android smoke not planned yet |
| Your words, commands you add by voice, live translation and the first-use sheet ([spec](voice-words-commands-translate.md), engine side since 2026-12-23) | Words, voice commands, the first-use sheet, Talk in the message box and two-way translation: built 2026-12-23, simulator only | The same set, built 2026-12-23 for chats on a computer: emulator captures with scripted words; a real microphone pending | Talking over a reply needs Android 13 and a phone that cancels its own voice; elsewhere the microphone closes while a reply is read. What is said while the agent works waits for its reply on Android and is queued at once on the iPhone. Phone-only chats have no microphone on Android. Before Android 14 a translated conversation is heard in the first language only. The computer already spells listed words right when it transcribes for a phone |
| Slim Agents bar morphs into the composer ([spec](phone-composer-panel-and-create-menu.md), design v2) | Built 2026-12-10: in-place morph, Nekko rises from the panel edge, swipe follows the finger | Built 2026-12-10 (#4641): the same panel morph, paws and edge clip, pencil, localized labels, the draft only in the slim bar; the composer's width, rows, chips and corners match the iPhone's | None. Kept on purpose: 48 dp rows, a solid panel (no blur), Material model sheet |
| Chat environment: repositories and question actions (desktop since #2404) | Built 2026-12-01: + › Add repository and the `connectRepo` option open the repository list, `addFolder` options act, on `repos:list` / `repos:clone` (decision 0136); build and unit tests only, no device run yet; `pickFolder` opens *Choose a folder on the computer* (saved folders the chat lacks, or a typed path; 2026-12-04, protocol tests and a simulator build) | Built 2026-12-01: + › Add repository and the `connectRepo` option open the Repositories sheet, `addFolder` options act; JVM-tested and compiled, not run on a device; `pickFolder` opens *Choose a folder on the computer* (saved folders the chat lacks, or a typed path; 2026-12-04, JVM-tested) | [#2415](https://github.com/nekko-labs/nekko-agent/issues/2415) |
| Run a suggested command in the chat's terminal ([spec](../chat/run-suggested-commands-in-a-terminal.md), desktop since #2595) | No Run on shell blocks | Same | [#2607](https://github.com/nekko-labs/nekko-agent/issues/2607) (iPhone), [#2608](https://github.com/nekko-labs/nekko-agent/issues/2608) (Android) |
| Nekko in the car: voice-first, active work, Results of voice commands ([spec](carplay.md)) | CarPlay app built 2026-11-14 ([#2781](https://github.com/nekko-labs/nekko-agent/issues/2781)): Linux-tested logic, not yet in CarPlay Simulator; waits on Apple's entitlement | Android Auto as a messaging app through notifications (2026-11-17): a finished reply read aloud in the car, with Reply. No Work list, Results, Allow/Deny or Stop: Android Auto has no category for a voice agent | [#2782](https://github.com/nekko-labs/nekko-agent/issues/2782) |
| The 1a mode line and Mode sheet with saved modes ([spec](../context/mode-panel-and-saved-modes.md), [design v3](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/android-density-and-shape-design-v3.html), #5135) | Built 2026-12-17 ([#5140](https://github.com/nekko-labs/nekko-agent/issues/5140)): the mode line names the mode, one list as wrapping pills, edited state, context menu, Save as new, mid-reply changes | Built 2026-12-17 (#5135): the mode line, one list of modes, edited state, touch-and-hold menu, mid-reply changes | New chat on both phones still has the old chips |
| GitHub star ask under the 10th and 50th reply ([spec](../platform/github-star-ask.md)) | Built 2026-11-09 ([#2423](https://github.com/nekko-labs/nekko-agent/issues/2423)): inline card, link to the repository only, verified in Native iOS CI, not on a device | Built 2026-11-09: inline card, link to the repository only, emulator-verified, not on a physical phone | Both: the native store rating request once on the App Store and Google Play (planned). |
| Fleet's computer drawings, map and set hours ([spec](../desktop/connected-computers.md), desktop since #5856) | Not built | Not built | [#5862](https://github.com/nekko-labs/nekko-agent/issues/5862) (both) |
| Fleet lists every organization's computers at once, with a filter ([spec](../platform/organizations.md#every-organizations-computers-at-once-6343), desktop since #6343) | Not built | Not built; needs Cloud sign-in and the organization list first ([#2835](https://github.com/nekko-labs/nekko-agent/issues/2835)) | [#6344](https://github.com/nekko-labs/nekko-agent/issues/6344) (both) |
| Open your own computer from an organization's list with no pairing ([spec](../platform/organizations.md), desktop since #2806) | Separate issue #2804 | Protocol layer only (`FleetLink`, unit-tested); no Cloud sign-in, keyring unlock or org list in the app | [#2835](https://github.com/nekko-labs/nekko-agent/issues/2835) |
| The account's computers connect without pairing: `reach` records, route merge by room, the account HELLO ([spec](iphone-account-computers-without-pairing.md), decision 0128) | Built 2026-11-28 ([#3610](https://github.com/nekko-labs/nekko-agent/issues/3610)): background sync, computers from your account, merged routes, plain refusals. NekkoKit and NekkoProtocol tested; app target and device not verified | Built 2026-11-28 (`reach` records in `CloudSync`, route merge, account HELLO, `AccountSyncLoop`; JVM tested); reachable from 2026-11-29 with Settings → Nekko Cloud sign-in and the welcome's *Connect with Nekko Cloud* | [#3611](https://github.com/nekko-labs/nekko-agent/issues/3611), [#2835](https://github.com/nekko-labs/nekko-agent/issues/2835) |
| Paid cloud clip picker with a live total ([spec](../agents/media-tools-for-chat-agents.md), desktop since #2973 step 6) | Built 2026-11-20 (`ClipPickerCard`, logic in `ClipPicker`): segmented Length, Audio and Resolution, a Total that updates, the cannot-be-stopped warning with where the prompt goes, Cancel and **Make clip · $2.40**; answers carry the total, so no second approval. Logic Linux-tested; app target not built here and no simulator evidence yet | Built 2026-11-20 (`ClipPickerCard`, logic in `ClipPicker.kt`; JVM-tested, no emulator evidence yet) | None: both phones have it ([#3038](https://github.com/nekko-labs/nekko-agent/issues/3038)); visual evidence pending on both. |
| Account passkeys: sign in with one, the one-time offer, the list with a confirmed Remove ([spec](../platform/nekko-cloud-passkeys.md), decision 0176) | Built 2026-12-10 ([#4648](https://github.com/nekko-labs/nekko-agent/issues/4648)): AuthenticationServices (`ASAuthorizationPlatformPublicKeyCredentialProvider`), Face ID or Touch ID, `webcredentials:nekkoagent.com`; NekkoKit unit-tested, app target builds, no real-device ceremony yet | Built 2026-12-10 ([#4649](https://github.com/nekko-labs/nekko-agent/issues/4649)): Credential Manager (`androidx.credentials`), your fingerprint or face, Digital Asset Links; JVM-tested and compiled, no real-device ceremony yet; no passkey autofill in the email field, the button only | Android has no email-field autofill (Compose does not expose Credential Manager's autofill hook). The association files and server origin are [#4655](https://github.com/nekko-labs/nekko-agent/issues/4655). Release blockers: the Android release certificate's SHA-256. |
| The Photo and Video stage, clip length, and results beside the chat ([spec](../chat/chat-modes-and-configurations.md#the-stage-photo-and-video), desktop since #6215) | Earlier Configurations rows | Same | [#6217](https://github.com/nekko-labs/nekko-agent/issues/6217) (iPhone), [#6218](https://github.com/nekko-labs/nekko-agent/issues/6218) (Android) |
| Incognito says the provider still keeps what you send, and recommends a local model ([spec](../chat/incognito-lifetime-placement-and-network-reach.md), desktop since #5018) | Switch only, no explanation | Same | [#5019](https://github.com/nekko-labs/nekko-agent/issues/5019) (both) |
| Agent-made pictures under the tool row, and the **Making a clip** chip ([spec](../agents/media-tools-for-chat-agents.md), desktop since #2973) | Built 2026-11-20: `generate_image` / `edit_image` pictures load on demand through `session:photo` and open in the image viewer; the clip chip shows stage and **Cancel clip** (since 2026-12-24 one of the watcher rows); clips are never a timed wake-up. Logic Linux-tested; no simulator evidence yet | Built 2026-11-20: the same pictures through `session:photo`, opened full screen on a tap; the clip chip with **Cancel clip**. JVM-tested; no emulator evidence yet | None: both phones have it; visual evidence pending on both. |
| Take back an always-allowed MCP tool or a known recipient (desktop since #2960, decisions 0054 and 0063) | Built 2026-11-17: Model panel → **Allowed without asking** (`ChatGrantsList`), each removal signed with Face ID or the passcode (`knownRecipients` joins `PHONE_GUARDED_OPTION_KEYS`); NekkoKit-tested, app target CI-built | Built 2026-11-18: Model sheet → **Allowed without asking** (`GrantsSheet`), each removal signed with the screen lock through `setRunOption`; controller JVM-tested | None: both phones have it. |

## New chat: model on device, the connect checklist, limits and picker detail (#2950)

| Feature | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Model ⟶ device on one line; the provider, then effort's word give way, then both names shorten | Built 2026-11-17 (#2952) | Built 2026-11-25: the device half opens Run on (Automatic, the computers, This phone); the Run on card is gone | Android's This phone opens the phone's own chats screen, as before: phone chats don't start from New chat |
| No "no tools" note; the open phone chat says model ⟶ This phone once | Built (#2952) | Built 2026-11-25 | None |
| Connect checklist over the first message, then the closeable note, with Undo | Built (#2952) | Built 2026-11-25 (`ConnectChecklist` ported with the same cases) | None |
| The limit line in New chat and above an open chat's message box; phone keys from the last answer's rate-limit headers | Built (#2953) | Built 2026-11-25 (`LimitLine`, `PhoneRateLimits.providerLimits`, same cases) | None |
| Holiday greetings ([spec](../brand/holiday-greetings.md)) and the sparkle smile on a tap | Built 2027-01-01 | Built 2027-01-01 | None |
| Model picker: size or context per model, dated snapshots folded, limits under each provider | Built (#2954) | Built 2026-11-25 (`ModelMeta`, `ModelSnapshots`, same cases) | None |

Both: JVM or Linux unit tests only; neither app's screens have been looked at on a device or emulator yet.

## + menu: Mode at the bottom and Files (2026-12-09)

| Feature | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Large + menu rows, Mode (or New chat) last opening into Agent / Photo / Video, and **Files** over `attachment:upload` ([spec](iphone-add-menu-mode-and-files.md)) | Built 2026-12-09, simulator-tested | Old menu order; uploads only video clips (`ClipTray`) | Android: same order and a Files row reusing `ClipTray`'s upload ([#4540](https://github.com/nekko-labs/nekko-agent/issues/4540)). |
| Videos from the photo library, in a chat and in New chat ([spec](iphone-add-menu-mode-and-files.md#videos)) | Built 2026-12-29, simulator-tested | In a chat only (`ClipTray`) | Android: videos in New chat, with the Files row ([#4540](https://github.com/nekko-labs/nekko-agent/issues/4540)). |

## Chat groups and tags (#3334)

| Feature | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Groups with colours and tags on chats ([spec](../agents/chat-groups.md), desktop since #3335): the list clusters chats by group and shows tags; the title reads group / #tags / title | Not built. `chatGroup` and `tags` already sync and are on the phone allowlist; the groups' names and colours are per-computer localStorage prefs the phone cannot read | Same | [#3478](https://github.com/nekko-labs/nekko-agent/issues/3478) (iPhone), [#3479](https://github.com/nekko-labs/nekko-agent/issues/3479) (Android) |

## Fusion in the model picker (#4478)

| Feature | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Fusion as the model picker's third row: a per-chat switch, Strategy, Subagents ([spec](../chat/fusion-routing-and-model-tiers.md#in-the-model-picker-4478), desktop since #4478) | Not built. The computer's model sheet offers neither Auto nor Fusion and cannot show the Subagents preference | Same | [#4479](https://github.com/nekko-labs/nekko-agent/issues/4479) (iPhone), [#4480](https://github.com/nekko-labs/nekko-agent/issues/4480) (Android) |

## Setup answers from the account (#4621)

| Feature | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Signing in brings back setup's answers and skips the questions (desktop, 2026-12-10) | No setup questions to skip | No setup questions to skip | Read and save the same answers when either app asks one: [#4628](https://github.com/nekko-labs/nekko-agent/issues/4628) |

## The profile's cat, name and colour (#3740)

| Feature | iPhone | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Shown from the account, the same as on the person's computers (2026-12-31, [spec](../platform/profiles.md)) | Settings row, account page, side panel | Settings row, Nekko Cloud, account page | Choosing one is on a computer only |

## Pending response messages (#2476, #2497)

Both phones keep in-chat answers and one-time Allow/Deny as pending response messages: the iPhone since #2499 (2026-11-13), Android since [#2497](https://github.com/nekko-labs/nekko-agent/issues/2497) (2026-11-16, JVM-tested and emulator-verified, not on a physical phone).

## Cloud models on the phone are a beta setting

Both phones: **Settings → Beta → Cloud models on This iPhone / This phone**, off for a new install, on for one that already used it. Same rule, same surfaces hidden, same wording. One difference, written down: with no computer paired the iPhone shows only its welcome screen (no Settings), so its welcome link says *(beta)* and turns it on; Android's Chats screen and Settings are there with no computer, so the switch is the way in. See [the beta setting](phone-cloud-models-beta-setting.md).

## Direct cloud text chats (#2414, not shipped)

[#2414](https://github.com/nekko-labs/nekko-agent/issues/2414) tracks both platform PRs and stays open until both land. Android is implemented on `feat/android-phone-cloud-2414`; the iPhone counterpart is separate [draft PR #2462](https://github.com/nekko-labs/nekko-agent/pull/2462), not shipped. Branch implementation is not release or visual approval.

| Capability | iPhone branch | Android branch | Verification / gap |
| --- | --- | --- | --- |
| No-computer entry | This iPhone in place/filter and Run on; empty model picker links to setup | This phone from Chats and first run, even without provider/computer | iPhone remains separate PR #2462; Android latest 91c5e4c1e synthetic matrix 18 pass / 2 expected skips plus 36 focused passes |
| Direct text providers | Claude API, OpenAI, OpenRouter, Mantle Messages, Foundry, Vertex, HTTPS compatible | Same seven kinds | No live paid authentication/entitlement checks; Foundry custom deployment names unsupported; Vertex tokens manually renewed |
| One-tap provider setup ([#2851](https://github.com/nekko-labs/nekko-agent/issues/2851)) | OpenRouter browser sign-in returns a key; Claude API, OpenAI, Gemini and Ollama Cloud open their key page and take the key back with one Paste; Gemini and Ollama Cloud kinds | The same, with a wrong key turned down at setup ([#2852](https://github.com/nekko-labs/nekko-agent/issues/2852), 2026-11-16; the browser opens outside the app, no Custom Tab) | OpenRouter sign-in not yet tried against a live account |
| Provider lifecycle and streaming | Setup, Test, rekey, disable/remove; Stop/Retry; stale callback fencing | Same behaviors | Android JVM regression tests plus native synthetic transport checks; not live provider proof |
| Privacy and retention | Device-held Keychain keys and local transcripts | Keystore-sealed separate credential slots and local transcripts | Direct HTTPS, no relay/computer/Nekko Cloud; provider may retain text; Forget is local only; storage is not transactional |
| Reply recovery | Persists partial text per delta with interrupted marker | Persists at attempt start/cleanup; process death can lose partial text | Durability differs; do not promise identical process-kill recovery |
| Layout and evidence | Native iPhone/iPad evidence pending | Narrow/folded, expanded, synthetic book/tabletop/unfolded captures | Parent inspected matched current-main a45e083f2 / after694cf532e first-run pairs and latest 91c5e4c1e light posture content/provider fields; 1 fps motion contact sheets inspected, not continuous playback or physical hardware; new provider/chat surfaces have no before |

Tools, attachments, local models, subscription harnesses and cross-device sync are outside direct-chat scope, not parity claims. New Android forms remain English-only. Physical folding/posture transitions and OEM keyboards remain untested. See [Android direct-chat specification](android-direct-cloud-chats.md) and [continuation disclosure](../../apps/android/docs/phone-cloud-2414-continuation.md), including the historical reset of an existing emulator AVD and the isolated continuation AVD.

## Android is behind the iPhone today

Checked on 2026-11-07 against every iOS change on `main` since 2026-10-30 ([report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/android-ios-parity-2026-11-07.md)), again on 2026-11-09, and on 2026-11-16 against every iOS change since 2026-11-13, by reading the code, not on a device.

| Feature | Android side | Tracked by |
| --- | --- | --- |
| [iPhone transcript and Simple configuration](iphone-simple-and-expert-modes.md) ([#5535](https://github.com/nekko-labs/nekko-agent/issues/5535)) | Move suggested drafts below replies, narrow outgoing prompts, simplify the configuration chip and use one caret row with a checkmark for completed work. | [#5541](https://github.com/nekko-labs/nekko-agent/issues/5541) |
| [Live composer dictation and turn background](phone-composer-mode-line.md) (iPhone [#5524](https://github.com/nekko-labs/nekko-agent/issues/5524), physical verification pending) | Match the first-use and draft-only dictation flow, on-device-only preview, and listening and turn glow across New chat, paired chat and phone-only chat. When New chat takes the glow, light the ground behind its box too (the iPhone's rounded rise under a glass box, 2026-12-24), so the gutters do not frame a dark block; Android's chat box is solid, so chats show no difference today. | [#5525](https://github.com/nekko-labs/nekko-agent/issues/5525) |
| [Agents' rows fade softly before the slim bar](phone-composer-panel-and-create-menu.md) (iPhone [#6084](https://github.com/nekko-labs/nekko-agent/issues/6084)) | The list stops at a straight edge above the bar; give it the same long, uneven fade. | [#6085](https://github.com/nekko-labs/nekko-agent/issues/6085) |
| [The chat glow is smoke](phone-composer-mode-line.md) (iPhone [#6006](https://github.com/nekko-labs/nekko-agent/issues/6006)) | Replace the curtain with the same smoke, drawn small by the graphics chip. | [#6007](https://github.com/nekko-labs/nekko-agent/issues/6007) |
| [Whose turn it is while listening, and what you can say](phone-composer-mode-line.md) (iPhone [#5596](https://github.com/nekko-labs/nekko-agent/issues/5596)) | The turn line, the two glow colours with lit edges, and the list of phrases from the message box and Settings. | [#5598](https://github.com/nekko-labs/nekko-agent/issues/5598) |
| [A chat started on this phone opens with its first message moving to the top](phone-composer-mode-line.md) (iPhone [#5186](https://github.com/nekko-labs/nekko-agent/issues/5186)) | Chats with a computer have the motion; a phone-only chat opens on a separate screen without it. | [#5186](https://github.com/nekko-labs/nekko-agent/issues/5186) |
| [First-run connection wizard](iphone-connection-wizard.md) on iPhone | Match the Cloud, Tailscale, and Direct Connect choices, route-specific setup, artwork, and motion. | [#3670](https://github.com/nekko-labs/nekko-agent/issues/3670) |
| Computer controls: Cloud fleet group | Waits with Nekko Cloud (#2122); service management, the Models filter and Connect to <computer> landed (2026-11-12/13) | [#2059](https://github.com/nekko-labs/nekko-agent/issues/2059) |
| Push notifications (chats, and CI runner alerts since #3516) | No push; the keep-alive service covers an open connection | [#2121](https://github.com/nekko-labs/nekko-agent/issues/2121) |
| "All done" once every chat has stopped ([spec](one-updating-notification.md), 2026-12-31) | One local notification that counts finished chats, without an "All done" of its own | [#2121](https://github.com/nekko-labs/nekko-agent/issues/2121) |
| Nekko Cloud machines | Deferred until proven on the iPhone | [#2122](https://github.com/nekko-labs/nekko-agent/issues/2122) |
| Apple Watch glance | No Wear OS app; needs a decision | [#2123](https://github.com/nekko-labs/nekko-agent/issues/2123) |
| Background grace period | The keep-alive service holds the socket instead | AN-28 |
| CarPlay: voice-first, active work across computers, command results (iPhone #2783, 2026-11-14) | Replies read aloud and answered by voice in Android Auto (notifications); no Work list, Results, approvals or Stop | [#2782](https://github.com/nekko-labs/nekko-agent/issues/2782) |
| Sign-in buttons only for providers switched on in Supabase ([spec](../platform/nekko-cloud-sign-in-walkthrough.md), desktop since #3938) | Both phones still draw all three buttons; each reads `providers` from `/v1/auth/config` | [#3951](https://github.com/nekko-labs/nekko-agent/issues/3951) (iPhone), [#3952](https://github.com/nekko-labs/nekko-agent/issues/3952) (Android) |
| Real brand marks on sign-in and provider headings (iPhone #2930, 2026-11-17) | Android has no Nekko Cloud sign-in yet; provider marks exist on chat rows only | [#2938](https://github.com/nekko-labs/nekko-agent/issues/2938) |
| Settings: Nekko Cloud profile on top (iPhone #2929, 2026-11-17) | Computers first, Models on This phone, avatar rows with a plus and the quiet design built 2026-11-26; the Nekko Cloud profile row on top 2026-11-29 (#2835) | [#2940](https://github.com/nekko-labs/nekko-agent/issues/2940) |
| Chat menu Search/Settings icon bar and expandable account row (iPhone #3681, 2026-11-29) | Waits for Android Nekko Cloud sign-in (#2835); true switching on both platforms also waits for isolated engine profiles (#3690) | [#3691](https://github.com/nekko-labs/nekko-agent/issues/3691) |

Android features the iPhone lacks have not been audited yet.

Nothing is recorded as a true OS exclusive yet.

## Reconnect status wording

| Capability | iPhone / iPad | Android | Gap / follow-up |
| --- | --- | --- | --- |
| Two-line New Chat reconnect status with fixed-width animated ellipsis | `NAME is reconnecting...` plus `Prompts you send wait on this iPhone.`; verified on iPhone 18 Pro / iOS 27.0 simulator ([spec](ios-streaming-and-reconnect-status.md)) | Same existing dots with `Prompts you send wait on this phone.`; verified on Pixel 5 / API 32 emulator | None |

## Secret box (desktop first, #2594)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| The chat's secret box when the agent asks for a secret (`request_secret`) | Not implemented: the chat looks busy while it waits | Not implemented: the chat looks busy while it waits | [#2603](https://github.com/nekko-labs/nekko-agent/issues/2603), [#2604](https://github.com/nekko-labs/nekko-agent/issues/2604) |

## System permission card (desktop, #6201)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| The card before macOS asks to control another app ([spec](../desktop/system-permission-card.md)) | The ordinary approval, whose sentence names the app and says macOS asks on the Mac | Same | None: macOS can only be answered on the Mac |

## Incognito and Privacy Shield in the composer (desktop first, #2599)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Incognito on reads as a warning | `[implemented 2026-12-03; unit test, not yet seen on a device]` The Incognito switch in Run settings reads in the warning colour on a warning tint while on (`RunOptionRow.warns`) | Same (`runOptionWarns`) | None |
| Incognito stays with its chat | A new chat sends only its model, mode and effort, never Incognito; the computer ignores a stale saved default | Same | None |
| Privacy Shield marks the values it will replace in the draft ([decision 0141](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0141-phones-read-privacy-shield-marks-for-their-draft.md)) | `[implemented 2026-12-03; unit tests and a simulator capture with a fake computer, not yet against a real one]` Each value tinted in the draft and listed under it with its placeholder; asked of the computer half a second after typing pauses, and only once an empty-draft check says the shield covers the chat (`ChatModel.previewPrivacy`) | Same (`ChatController.previewPrivacy`) | None |

## The computer a synced chat came from (desktop first, #3143)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| A synced chat names the computer it belongs to, and chats group by computer | Not implemented: synced chats show without their computer | Not implemented: synced chats show without their computer (Settings → Nekko Cloud, 2026-11-29) | [#3147](https://github.com/nekko-labs/nekko-agent/issues/3147) |

## Quiet transcript follow-up

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Collapsed progress notes and continuation summaries | Notes fold into the turn's status line instead (2026-12-09); summaries as before | Same folds (2026-11-13); the system bar hides the keyboard | #4506 |
| Smart working steps (Smart, Always show, Always fold) | Implemented 2026-12-09 | Implemented 2026-12-31 in Customize (#6212); the iPhone's richer folded line is not | #4506 |
| A chat's watchers above the message box with details and Cancel, and **Cancel watchers…** / **Mark as done** in the list ([spec](../agents/watch-lifecycle-and-delegation-recovery.md#watchers-on-the-phones-2026-12-24)) | Implemented 2026-12-24; the list's watchers open in a sheet | Implemented 2026-12-24; the list's watchers open in place | None in what they do; not yet used on a real phone. |
| A Done chat's sub-agents fold behind "N sub-agents" | Implemented 2026-12-09 | Not implemented: always open | #4506 |
| Saved chats and chat lists written off the main thread, unchanged chats skipped (#3386) | Implemented, unit-tested in NekkoKit | Not implemented: `OfflineFileStore.save` writes synchronously on the caller's thread | https://github.com/nekko-labs/nekko-agent/issues/3419 |


## Performance pass (iPhone first, 2026-11-26)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Relay reconnect backoff has 0 to 50% random jitter (#3385) | Implemented, unit-tested in NekkoProtocol | Not implemented: fixed 1, 2, 4 ... 30 s | https://github.com/nekko-labs/nekko-agent/issues/3392 |

## Performance pass (iPhone first, 2026-11-26)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Streamed text is folded in once per display frame (#3387) | Implemented, unit-tested in NekkoKit | Not implemented: one state update per token | https://github.com/nekko-labs/nekko-agent/issues/3432 |
| Mermaid web view released when idle, disk cache pruned to 30 days and 64 MB (#3389) | Implemented, unit-tested in NekkoKit | Not implemented: the web view lives for the process and the disk cache grows | https://github.com/nekko-labs/nekko-agent/issues/3436 |

## Performance pass (Android, 2026-11-26)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Chat re-reads skip the skills read | Implemented (#3388) | Implemented (#3415) | None |
| Paged chat open (`session:page`, tail first, older on scroll) | Implemented, device scrolling unverified | Implemented, short final page verified on Android 36.1 | Engine: done, [#3439](https://github.com/nekko-labs/nekko-agent/issues/3439); client: iPhone [#3388](https://github.com/nekko-labs/nekko-agent/issues/3388), Android [#3415](https://github.com/nekko-labs/nekko-agent/issues/3415). Both use the contract in #3439. |
| Search inside chat messages (`sessions:finderText`, a snippet of the matching line) | Implemented (2026-11-27) | Implemented (2026-11-27) | None ([#3448](https://github.com/nekko-labs/nekko-agent/issues/3448): engine #3563, Android #3594, iPhone in the same stack). See [search-inside-chat-messages.md](search-inside-chat-messages.md). |


## Agent-app chats (desktop first, 2026-12-01)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| A chat running on another agent app over ACP ([spec](../agents/agent-apps.md), journey 4, desktop since #3776): its provider kind `acp-agent`, tool calls marked `executedBy: <app id>`, strategy `tools: "acp-agent"` | Transcript, tool rows, approvals, plan sheet and Stop come through unchanged; the strategy row is missing (the protocol layer drops the unknown `tools` value) and the provider mark is the generic one. Not built | Same: the strategy row is missing and the mark is generic. Not built | iPhone [#3789](https://github.com/nekko-labs/nekko-agent/issues/3789), Android [#3790](https://github.com/nekko-labs/nekko-agent/issues/3790) |

## Navigation (iPhone first, 2026-12-07)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| [Glass side panel](iphone-glass-side-panel.md) in place of the chat list's menu, and the connect sheet that lists what a service lets Nekko do | Implemented (#4273), simulator-tested | Implemented (#4297, merged): the same panel with Android's manners (no edge swipe, predictive back) | https://github.com/nekko-labs/nekko-agent/issues/4274 |

## Nekko Cloud account screen (#4286 iOS / #4287 Android, 2026-12-07)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Account screen: profile (email, display name), plan label, Manage billing web link, email consent toggles, signed-in devices list, Download my data (GDPR export), Close account (14-day grace), Delete account (immediate; Play/App Store requirement), Reopen banner during grace period ([spec](../platform/nekko-cloud-data-rights.md)) | Built (#4286, 2026-12-07): `AccountView`, `AccountDataExportView`, `AccountProfileView`, `AccountSessionsView`, `AccountClosureView`, `AccountReopenView`; `CloudSync` extended with account management API methods; `closing: { deleteAt }` from `/v1/auth/me` parsed; NekkoKit unit-tested; app target CI-built; visual evidence pending (no Mac in CI environment) | Built (#4287, 2026-12-07): `AccountScreen`, `AccountSessionsScreen`, `AccountCloseScreen`, `AccountDeleteScreen`; new `accountProfile`, `updateProfile`, `accountSessions`, `revokeSession`, `revokeOtherSessions`, `exportDataBytes`, `closeAccount`, `cancelClosure`, `deleteAccount` methods in `CloudSync`; JVM unit tests | Visual evidence on device pending both platforms. |

## Billing pushes (planned, 2026-12-08)

Tracked privately with the Nekko Cloud launch tasks. Spec: [Billing pushes to phones](../platform/plans-and-billing.md#billing-pushes-to-phones-planned-not-built).

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| A neutral push for a failed payment, retries that ran out, and a trial ending tomorrow with no method: title "Nekko Cloud account", body "Your account needs attention. Manage your account at nekkoagent.com." No price, no buy button; outside the United States storefront no call to buy | Planned. APNs sender exists in the relay but nothing sends a billing kind; no account-level token registration | Planned. No FCM token registration at all yet, so this waits on Android push (#2121) | Server pieces: billing kind and server-to-relay route in the relay, account-level tokens. Email stays the only legal notice |

## Library: artifacts synced through Nekko Cloud (#4388, 2026-12-08)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| Library page: kind filter, search, pull to refresh, five viewers (Markdown, sandboxed HTML, Mermaid, CSV table, system open-with), FileProvider share; pdf/svg/excalidraw/drawio go to system viewer; design versions collapse to newest; TalkBack semantics; files in no-backup storage; sign-out clears them ([spec](phone-library.md)) | In progress on `phones/4388-library-ios`, landed by a parallel agent | Built (#4439, 2026-12-08, draft): synced through CloudSync, unit-tested and emulator-verified | No gap between apps once the iPhone branch lands. Shared unfinished: 500 MB cache cap and fetch-on-open (redesigned in #4434); listing from own artifact server; versions and recently deleted; sharing thumb-only files; Open chat. |
| [Library v2](phone-library.md#library-v2-cards-in-groups-the-welcome-and-the-tour-iphone-5709-android-5710): cards in groups with chips, 12 per group and Show more, card pictures decoded off the main thread at card size into a capped cache, the first-visit welcome and tour (steps 1 to 6 and 10), Watch the tour, Reduce Motion / Remove animations, VoiceOver / TalkBack | Implemented (#5709, 2026-12-24), CI simulator only | Implemented (#5710, 2026-12-24), emulator only | Both show tour steps 7 to 9 only to accounts with `library-multiplayer` |
| Library cards make their own picture from the synced file when its computer sent no thumbnail ([spec](phone-library.md#library-v2-cards-in-groups-the-welcome-and-the-tour-iphone-5709-android-5710)) | Implemented (#5926, 2026-12-26), simulator only | Not built: the card shows its kind's icon | [#5927](https://github.com/nekko-labs/nekko-agent/issues/5927) |
| [Sharing a file, and joining one](phone-library.md#sharing-a-file-and-joining-one-5711): invite people from a file's Share, who can open it, Stop sharing, sign-in that returns to the file, joining inside the app, and every failure state | Implemented (#5711, 2026-12-24), CI simulator only | Implemented (#5711, 2026-12-24), emulator only | No gap between apps. Both phones: the sharer's name, Ask for access |
| [Can edit on a shared file](phone-library.md#can-edit-5727-5733): giving it to a person, an organization or the link, changing a file, merging by line, asking when both changed the same lines, losing it, and the owner's phone taking the edits | Implemented (#5733, 2026-12-24), CI simulator only. The merge has shared test data (`scripts/fixtures/text-merge-vectors.json`) | Implemented (#5727, 2026-12-24), emulator only | No gap between apps |
| [Edit a shared text file together](../platform/library-on-nekko-cloud.md#multiplayer-2751): live words and carets, behind `library-multiplayer` (off). On the desktop since 2026-12-24 | Implemented (#5721, 2026-12-24), CI simulator only: the same | Implemented (#5722, 2026-12-24), emulator only: writing together, carets, following someone, tour steps 7 to 9. Whoever shared the file watches from the phone | Neither has been tried on the deployed service |

## Reduce motion, streaming reply text and sources (iPhone first, 2026-12-11)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| [Reduce motion](../platform/accessibility-reduce-motion.md) in a new Accessibility page (Match iPhone / Always) that every animation reads | Implemented (#4675), compiled; not yet on a device | Not built | https://github.com/nekko-labs/nekko-agent/issues/4680 |
| [Streaming reply text](../chat/streaming-reply-text.md): ink text with a wide accent band drifting through it, whole words fading in, no trailing dot | Implemented (#4676), simulator-captured in dark and light | Not built | https://github.com/nekko-labs/nekko-agent/issues/4680 |
| [Reply sources](../chat/reply-sources.md): a numbered Sources row of the pages a turn searched or fetched, under its reply | Implemented (#4677), simulator-captured in dark and light | Not built | https://github.com/nekko-labs/nekko-agent/issues/4680 |

## Voice chats on phones (Android first, #5310; iPhone and iPad #5322)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| [Voice chats](voice-chats.md): Voice in the + menu and New chat, the settings sheet with the persona row, attaching recordings, reply card with player and Save | Implemented (#5322), simulator-captured on iPhone and iPad in light and dark | Implemented, emulator-captured | https://github.com/nekko-labs/nekko-agent/issues/5310 |
| [Photo and Video panels](voice-chats.md#photo-and-video-panels-on-phones-implemented-2026-12-19): inline Configurations (task, model persona, Shape, Advanced), opens on switching mode, folds to a "model · shape" chip | Implemented, simulator-captured in light and dark | Implemented, emulator-captured in light and dark | none |
| [Saved configurations](voice-chats.md#saved-configurations-on-phones-implemented-2026-12-19): list, default star and apply for Voice, Photo and Video (read and apply only) | Implemented | Implemented | none |
| Voice language and Runs long: Language, Translate to, Video speaks and Runs long rows, and Ask me fixes on a voice over reply ([spec](../chat/chat-modes-and-configurations.md#languages-in-voice)) | Implemented (2026-12-20): the rows as menus, the language-filtered voice list with the desktop's notes, and the fixes per line and for all (signed `chat:voiceOverFit`), unit- and UI-tested on a simulator fixture | Implemented (2026-12-20): the rows, the language-filtered voice list with the desktop's notes, and Shorten, Speed up and Let it run over per line and for all (signed `chat:voiceOverFit`), JVM-tested | https://github.com/nekko-labs/nekko-agent/issues/5345 |
| [Narration and voice over redo and versions](voice-chats.md#redo-and-versions-from-a-phone-implemented-2026-12-19), reusing an earlier upload, narrating an attached text or Markdown file | Implemented | Implemented | none |
| A Voice reply kept in a chat's offline copy | Implemented (match Android) | Implemented (#5314) | none |

## Prompt cache expiry (desktop first, #5222)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| The countdown while a chat's prompt cache is warm, and the "Cache expired" line with a new-chat suggestion ([spec](../models/prompt-cache-expiry.md)) | Not implemented | Not implemented | [#5223](https://github.com/nekko-labs/nekko-agent/issues/5223) |

## Reply choices (desktop, then iPhone, #5403)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| A reply's `choices` block as checkboxes, a note and Send, locking to what was picked ([spec](../chat/reply-choices.md)) | Implemented 2026-12-23 | Not implemented: the block shows as a code block that reads as a list | [#5413](https://github.com/nekko-labs/nekko-agent/issues/5413) |
| A reply's `secure-run` block, filled in on the computer the chat runs on ([spec](../chat/secure-run-card.md)); the phone says so instead of drawing a form | Implemented 2026-12-27 ([#5931](https://github.com/nekko-labs/nekko-agent/issues/5931)) | Implemented 2026-12-27 ([#5932](https://github.com/nekko-labs/nekko-agent/issues/5932)) | None |
| The card of an automation drafted in a chat, with Turn on or Keep ([spec](../automation/automations-made-by-asking.md#drafting-in-a-chat-5804)) | Not implemented: the reply says it in words, and it is turned on at the computer | Not implemented: the same | [#5832](https://github.com/nekko-labs/nekko-agent/issues/5832) |
| Fleet and Automations as one flow map: apps shared between automations, tapping to scope, a draft drawn on its line ([spec](../automation/flow-map.md)) | Built, tested on iPhone and iPad simulators with a made-up computer, not yet on a phone or against a real computer | Built, tested on an emulator with a made-up computer, not yet on a phone or against a real one | [#5834](https://github.com/nekko-labs/nekko-agent/issues/5834), [#5836](https://github.com/nekko-labs/nekko-agent/issues/5836), [#5862](https://github.com/nekko-labs/nekko-agent/issues/5862) |
| What a stopped automation needs, by name, and turning one that paused itself back on ([spec](../automation/flow-map.md#what-a-stopped-one-needs)) | Built, tested on a simulator with a made-up computer | Built, tested on an emulator with a made-up computer | Not yet against a real computer |
| Every step of an automation and its last output in full, with Kitt only speaking about them, and Fleet's Allocation on the map ([spec](../automation/flow-map.md#allocation-on-the-same-map)) | Built; not run with a real computer | Built; not run with a real computer | [#6197](https://github.com/nekko-labs/nekko-agent/issues/6197) |
| What shows on the phone has a Message box section (model, effort, Always ask, context ring, Run settings) | Still switchable (`SimpleMode.swift`) | Still switchable (`SimpleMode.kt`) | The desktop dropped its Message box switches on 2026-12-22 ([spec](../desktop/show-or-hide-each-piece.md)); phones follow or keep on purpose: [#5493](https://github.com/nekko-labs/nekko-agent/issues/5493) |

## Unfinished

- Billing pushes to phones (planned, nothing built): see [Billing pushes to phones](../platform/plans-and-billing.md#billing-pushes-to-phones-planned-not-built). Missing: a billing kind and an authenticated Cloud API to relay route, account-level push tokens, FCM token registration on Android, the neutral Account notice and notification setting on both phones, and confirmation that the production relay holds the APNs and FCM credentials. Real delivery is unverified on both phones.

## Configurations Simple and Advanced switch (desktop first, #5484)

| Feature | iPhone | Android | Follow-up |
| --- | --- | --- | --- |
| A Simple / Advanced slider at the top left of Configurations; Simple is Incognito, Folders, Approvals and Runs on, without saved configurations ([spec](../context/mode-panel-and-saved-modes.md)) | Implemented 2026-12-23, run on a simulator; the switch is the phone's app-wide setting | Implemented 2026-12-23; device test `ModeLineDeviceTest.simpleSheet` on an emulator; the same app-wide setting | none |
| The desktop's message box: mode chip, mic beside Send, a shelf with Configurations, model and a context bar; curated model list ([spec](phone-composer-matches-the-desktop.md)) | Implemented 2026-12-22 (#5417) | Implemented 2026-12-24 (#5418), emulator only | None |
| New chat's computer and folder in Configurations, the usage bar on the model chip, the picker in the app's own look with the account's limits under the effort, a swipe down in the message that scrolls first ([spec](phone-composer-matches-the-desktop.md#where-it-runs-usage-and-the-model-picker-2026-12-23)) | Implemented 2026-12-23 (#5567 to #5574), simulator only | Implemented 2026-12-24 (#5418), emulator only; the picked configuration stays with the draft and with a chat queued offline ([#5670](https://github.com/nekko-labs/nekko-agent/issues/5670)) | none |
| The model picker's row of Claude accounts scrolls to the account in use, also after a pick in Recent ([spec](phone-composer-matches-the-desktop.md#where-it-runs-usage-and-the-model-picker-2026-12-23)) | Implemented 2026-12-27 (#5956), simulator only | Not built | [#5966](https://github.com/nekko-labs/nekko-agent/issues/5966) |
| Advanced Configurations has every row of the desktop's Advanced panel, in an open chat and in New chat (Folders, Skills, Saved prompt, Read other chats, MCP servers, Connectors, Orchestration mode, Code mode), each changeable or saying why not ([spec](phone-composer-matches-the-desktop.md#advanced-configurations-has-every-desktop-option-2026-12-24-5707)) | Implemented 2026-12-24 (#5707; New chat #5724), simulator UI test in light and dark | Implemented 2026-12-24 (#5707; New chat #5724), New chat run and captured on an emulator | none |
| A chat's folders and repositories by name in Configurations, main first, each removable; the Folders sheet opens on *In this chat*, then what could join, with stars ([spec](../context/chat-environment-folders-and-repositories.md#on-the-phones-2026-12-25-5860)) | Implemented 2026-12-25 (#5860), simulator UI test in light and dark | Implemented 2026-12-25 (#5860), device test on an emulator | none |
| New chat starts with every starred folder and repository, the first as main; a folder picked for the chat replaces them | Implemented before 2026-12-23 | Implemented 2026-12-25 (#5852), device test on an emulator | none |
| New chat starts with every starred folder and repository ([spec](../context/chat-environment-folders-and-repositories.md)); **Continue here** on another computer's chat starts from this computer's defaults (#5848, desktop and its daemon) | Starred folders implemented | Starred folders not built | [#5852](https://github.com/nekko-labs/nekko-agent/issues/5852) |
| Configurations lists a chat's folders and repositories by name, and the folder list opens on **In this chat** ([spec](../context/chat-environment-folders-and-repositories.md)), desktop first (#5849) | Not built | Not built | [#5860](https://github.com/nekko-labs/nekko-agent/issues/5860) |
| Syncing pill, last known chat states, and milestones of larger turns ([spec](phone-sync-and-last-known-state.md)) | Built 2026-12-23 (#5606): unit-tested and captured in the simulator, not on a device | Not built | [#5610](https://github.com/nekko-labs/nekko-agent/issues/5610) |
| Star, set the default, delete and download models on a connected computer ([spec](../desktop/connected-computers.md#managing-another-computers-models)), desktop first (#6152) | Not built | Not built | [#6154](https://github.com/nekko-labs/nekko-agent/issues/6154) |
| Customize with themes first, a drawing and sample reply per tone, and a working steps example ([spec](../desktop/customize-experience.md#experience-redesigned-2026-12-31)), desktop first (#6210) | Implemented 2026-12-31 (#6211), simulator only | Built 2026-12-31 (#6212), emulator only | none |
| Configurations as one column without the Simple / Advanced slider, pinned computers and Fleet under Run on, folders grouped by place, tool details, and one Apps list ([spec](../context/mode-panel-and-saved-modes.md#one-column-and-panels-that-open-beside-it-6385)), desktop first (#6385) | Not built | Not built | [#6386](https://github.com/nekko-labs/nekko-agent/issues/6386) |
| Model picker: local first, Load and Unload on rows, memory per computer, details with a fixed heading, movable groups ([spec](../desktop/model-picker-tool-categories-artifacts-tab-and-wall-polish.md#one-list-with-details-6382)), desktop first (#6382) | Not built | Not built | [#6383](https://github.com/nekko-labs/nekko-agent/issues/6383) |
