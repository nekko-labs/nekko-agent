---
title: "Phone message box: one line to type, one line of mode (2026-12-17)"
area: phone
---

# Phone message box: one line to type, one line of mode (2026-12-17, [#5138](https://github.com/nekko-labs/nekko-agent/issues/5138))

> **iPhone, 2026-12-22:** the box's layout and the Mode sheet below are superseded by [the desktop's box on the iPhone](phone-composer-matches-the-desktop.md) ([#5417](https://github.com/nekko-labs/nekko-agent/issues/5417)): the mic sits beside Send, a shelf of chips replaces the mode line, a bar replaces the ring, and saved modes are called configurations. The mic's behaviour, the glow and the smoke still apply. Android keeps this page until [#5418](https://github.com/nekko-labs/nekko-agent/issues/5418).

## Intent

Philip found the phones' message box too tall and too busy: three tiers of controls (the message, then + · model chip · voice · Send, then a rule and the folder and Approvals chips), a square formatting strip on top of the keyboard against a rounded box, and the model repeated in the title. On Android he chose option B of `nekko-designs/android-density-and-shape-design.html` with some of C: the mode, the model and the context ring go on the second line, as text built into the box instead of chips, and saved modes like the desktop's come to the phone. On v2 he picked layout 1a, one list of modes, and a line that never hides or locks while a reply runs (`android-density-and-shape-design-v3.html`, [#5135](https://github.com/nekko-labs/nekko-agent/issues/5135)). The iPhone ports the same box, drawn the iOS way: `nekko-designs/iphone-composer-mode-line-design.html`, with the Mode sheet's pills fixed in `iphone-composer-mode-line-design-v2.html` (v1 cut off the top of their rings).

## The box (both phones)

- **Row one:** + · the message · one round button. The round button is the mic while the box is empty, Send (Queue while the agent works) once there is something to send, Stop while the agent works with nothing to queue, and Stop while dictating, as Messages does. Android takes the same box from the iPhone (`nekko-designs/phone-unified-chat-design-v3.html`, [#5175](https://github.com/nekko-labs/nekko-agent/issues/5175)): its separate voice-conversation button and *Dictate* in + are gone.
- **Simple on iPhone (#5535):** keep the leading mode glyph, name and disclosure. Hide secondary configuration icons, not the accessible summary or sheet actions. Detailed keeps the option icons with the keyboard down.
- **Row two, inside the same panel, no chips:** the mode in quiet 13pt text with a small icon for each setting that sets the chat apart (a worktree or a sandbox, offline, incognito), then the model and its effort (*Opus 4.7 · High*), then the context ring at the trailing edge. Each piece keeps a 44pt (iOS) or 48dp (Android) touch target and shows a soft accent wash only while its sheet or popover is open. Settings > What shows still hides the mode, the model, the effort or the ring.
- **A long message** (past one line) takes the panel's full width, with + and the round button under it, until the box is cleared.
- **The folder** moves from the box to the chat's title line (*Studio PC · nekko-agent*); tapping it opens the chat's files. A phone still can't move a chat to another folder.
- **Typing:** the formatting keys move from the keyboard into the panel's second row. While the keyboard is up, the row starts with *Aa*: with formatting on the keys take the mode line's place; with it off the mode and model stay (without their icons). Hide keyboard sits at the row's end. *Aa* is remembered as before.

## One mic (both phones, [#5176](https://github.com/nekko-labs/nekko-agent/issues/5176))

No submenu. One tap on the empty box's mic dictates into the box, after the first-use intro when it applies. A second tap within 300 ms drops that dictation, nothing typed, and opens Talk (the voice conversation). In the #5176 chat flow, after a single tap a tip says *Dictating. Double-tap the mic to talk instead.*: it fades in over 200 ms, goes at once on any tap (the tap still lands where it was aimed), and fades after 4 seconds. It shows after each single tap until the first double tap on that phone. With VoiceOver or TalkBack on there is no tip: activating the mic dictates, and Talk is the mic's named action. In paired iPhone chats set to Hold to talk, a tap opens Talk, since dictation there is a hold. Offline, the mic still dictates and Talk stays shut (a spoken turn has nowhere to go).

The mic is Gentleface's line-round `mic` and Talk's mark is `audio-lines` (MIT, see ASSETS.md). While dictating, Android's listening line shows five plum bars that follow the voice's level, still when it is quiet.

**Motion (design v3, box motion):** + turns 45 degrees to an x while its menu is open (200 ms, 150 back). The round button's glyph shrinks to 0.6 and fades as the next grows in (200 ms in, 160 out). A press shrinks it to 0.9 (120 ms). On Android, typing swaps the mode line for the formatting keys: the line slides 8 dp left and fades (150 ms), the keys come in from the right (200 ms, 60 ms later). The menus and the Mode sheet keep the platform's own motion.

### Live preview on iPhone ([#5524](https://github.com/nekko-labs/nekko-agent/issues/5524))

In New chat and phone-only chats, the first single tap opens the voice intro. **Turn on** starts listening in the composer; **Not now** does not. After the intro, a single tap starts listening. Tap **Stop** to leave an editable draft without sending. Speech is draft text, never a voice command on these two surfaces; spoken punctuation ("comma", "new line") works on them as in a paired chat. Double-tap still opens Talk. In a paired chat, existing voice commands act on final results only.

Partial words appear in the composer only when the iPhone's on-device recognizer is available and authorized. The preview is never sent or run as a command, and it does not replace final transcription. Final words still come from the configured computer or the iPhone's on-device recognizer; phone-only chats always use the iPhone. If preview is unavailable, only the final words appear.

### Whose turn it is, and what you can say (iPhone, [#5596](https://github.com/nekko-labs/nekko-agent/issues/5596))

Philip couldn't tell that voice was on, whose turn it was, or what could be said. While the microphone is on, a line above the message box (`VoiceTurnLine`) says **Your turn** in the accent, or **Nekko is thinking** in Petrol while a reply runs, with one line of detail and **What to say**. The words always go with the colour. The person can keep talking while a reply runs: the words wait in the draft.

**What to say** opens **What you can say** (`VoicePhrases`), also at Settings > Dictation: Fix the words, Punctuation, Send and get around. New chat and phone-only chats, where nothing runs as a command, list punctuation only. The phrases stay in English, as the grammar is; what each does is translated. `testEveryListedPhraseWorks` runs every phrase through the grammar, so the list can't promise one that does nothing.

Punctuation said on its own after a pause joins the words before it (`addSpoken`, both phones, held by `voice-commands.json`).

Talk's own screen is not changed here. Android: [#5598](https://github.com/nekko-labs/nekko-agent/issues/5598).

Talk still opens as a sheet, not the strip in the panel the design draws ([#5186](https://github.com/nekko-labs/nekko-agent/issues/5186)).

## The Mode sheet

Tapping the mode opens a sheet (iPhone: half height, pulls up to full). It holds this chat's Approvals (a segmented control; No restrictions shows the usual warning first), the model and its effort, where it runs (read only on a phone), the run settings, the tools and what is allowed without asking. A change that raises Approvals or touches a guarded setting asks for Face ID as any phone change does. The line and the sheet stay enabled while a reply runs: a change saves to the chat at once, the running reply keeps the settings it started with, and the next message uses the new ones. While a reply runs the sheet says so in one line, with Stop reply beside it.

**Saved modes (built on both phones, 2026-12-17: Android #5135, iPhone #5140).** The desktop's saved modes sit at the top of this sheet as one list with no Built-in group (the starters are ordinary entries): pills that wrap onto more lines with their rings drawn inside them, the star for the mode new chats start in, *New mode* last, *Phil's (edited)* with *Changed from "Phil's": effort* and Revert over the pills and Update and Save as new pinned at the bottom, and touch and hold (the iOS context menu) to star, rename, duplicate or delete. The computer applies and edits modes itself (`savedModes:apply`, `savedModes:edit`), so a phone never builds a mode's settings; applying is signed only when it raises what the chat may do, and every list edit takes a Change proof. The mode piece names the chat's mode (*Custom* when none fits) with up to four option icons. A computer that sends no saved modes yet leaves the piece naming the Approvals level and the sheet saying *This computer has no saved modes yet. Update Nekko Agent on it to use them.* See [the saved modes spec](../context/mode-panel-and-saved-modes.md).

## The chat glows at both ends (both phones, [#5177](https://github.com/nekko-labs/nekko-agent/issues/5177))

Less colour on the chat screen (`nekko-designs/phone-unified-chat-design-v3.html`, Glow, Smoke style): the ground is the theme's paper, glowing with the accent at both ends. The top glows while the agent works, the bottom when it is your turn. The end whose turn it is is fully bright with slow smoke drifting in it; the other rests at half, still. Changing turns dims one end (220 ms), brightens the other 80 ms later (300 ms), then fades its smoke in. A chat that opens while the agent works shows your turn for its first frame and hands the glow to the top, so starting a chat moves the glow up.

Original #5177 glow: plain gradient fills, no blur. The smoke is three soft puffs on 11, 14 and 17 s cycles, redrawn at most 30 times a second and only on the end whose turn it is: the top while the agent works, the bottom for 12 s after a reply lands, then still. It stops in Low Power Mode, Battery Saver and Reduce Motion (Android: animations off), and nothing hidden moves. The glow and two overlapping puffs never pass the old wash's top share, so text keeps the contrast the palette tests check (`testChatGlowStaysWithinTheWashsContrast`, `ChatGlowTest`). The chat's title bar and the message box sit on the glow (Android's box lost its own ground and the line over it). The rest of the app keeps its wash.

Why the original #5177 glow is fainter than the design: v3 drew the glow at 15% (Light) and 26% (Dusk) of the accent. On those grounds the faintest text colour (`inkFaint`) falls well below 4.5:1, so the built glow stays within the old wash's share. Measured on the default palettes: at the edge alone `inkFaint` keeps 4.57:1 (Light) and 5.16:1 (Dusk). Where the edge and two smoke puffs overlap it dips to 4.05:1 in Light, the same as under the old wash's top, and 4.65:1 in Dusk; `inkSoft` and stronger stay above 5.8:1 everywhere.

**iPhone turn background (#5524):** New chat, paired chats and phone-only chats all use the top and bottom glow. Since [#5596](https://github.com/nekko-labs/nekko-agent/issues/5596) the two ends differ: the foot, the person's turn, is the theme's accent and the top, Nekko's turn, is Petrol. Either tone is capped under text at 14%, where `inkFaint` on the Petrol end in Dusk keeps 4.5:1; only the outer edges can be stronger. While the microphone is on, the end whose turn it is also lights the screen's edges beside it (`TurnEdge`), clear of text. A moving accent ring outlines the listening composer. The bottom animates throughout recording and, outside recording, for 12 s after a reply; the top animates while the agent works. Low Power Mode and Reduce Motion keep the motion off, as before.

**The header blurs and fades, with no line (both phones, 2026-12-24).** A chat's header has no bar of its own (`nekko-designs/phone-chat-header-fade-design.html`, B): text scrolled up under the title blurs more the higher it goes, and the effect is gone 34 pt under the header, so there is no edge or separator. The first message rests below the fade when the chat is scrolled all the way up. On iPhone it covers paired and phone-only chats, and the text itself fades since 2026-12-26 (before iOS 26, over a thin tint of the theme's paper); with Reduce Transparency the tint alone fades. On Android it covers paired chats and the chat now runs up behind the header; before Android 12, which cannot blur, the text only fades out. Android adds no tint: the glow already thins out from the top.

**As tall as the message box (both phones, [#5614](https://github.com/nekko-labs/nekko-agent/issues/5614), 2026-12-24):** Philip: the glow for who is talking should be "a little bigger (not brighter) so it's alongside the composer". The foot now reaches up both sides of the box and fades out 40 past its top (pt on iPhone, dp on Android). It follows the box as a draft grows and as the keyboard lifts it. On iPhone the colour in the 14 pt gutters beside the box is the edge colour that was already there, and the top reaches as far past the title. On Android the foot is an even gradient across the width instead of an ellipse, which was gone before it reached the box's sides. No share of colour went up on either phone, so the contrast measurements above still hold. Implemented; unit-tested on Android (`ChatGlowTest`), checked in simulator screenshots on iPhone, not on a physical phone.

**The glow breathed: Tide, replaced the same day (both phones, [#5695](https://github.com/nekko-labs/nekko-agent/issues/5695), 2026-12-24):** Philip chose the design's Tide style over Smoke (`nekko-designs/phone-unified-chat-design-v5.html`, section 1). The three smoke puffs are gone from the chat. Instead the glow of the end whose turn it is breathes: 4.8 s out and 4.8 s in, between 0.86 and 1.1 of its height and 0.55 and 1 of its strength. On iPhone the edge colour beside the message box breathes with it. It starts from its highest and settles back there when it stops, so a resting glow always looks the same. The most colour behind text is what glow and smoke had together, so the contrast measurements above still hold (`testChatGlowStaysWithinTheWashsContrast`, `ChatGlowTest`). When it moves, for how long, and what stops it did not change. The still smoke in the backdrop outside the chat stays.

**The glow moves like quiet northern lights (both phones, [#5756](https://github.com/nekko-labs/nekko-agent/issues/5756), 2026-12-24):** Philip asked for "subtle northern lights", then for Curtain to be "longer with more variety", and chose B2 (`nekko-designs/phone-chat-northern-lights-glow-design-v2.html`). The end whose turn it is is a curtain of light that melts through five scenes: Drift (wide folds wander), Rays (upright beams), Sweep (one bright fold crosses), Ripple (it bends like cloth) and Arc (a calm bow). A scene lasts 16 s, all five come before any repeats, every turn has its own order, and the movement never loops. The turn's tone leads with a hint of a second one: Petrol with green at the top, the accent with Petrol at the foot. Android's top is therefore Petrol now, as on iPhone; it was the accent. The foot moves for 45 s after a reply (12 s before) and slows to a stop over 3 s where it is. With Reduce Motion or Remove animations it is one still curtain. What starts and stops it otherwise did not change. The curtain takes the resting glow's place on that end's turn and is never stronger behind text than the glow it replaced: `inkFaint` keeps 4.5:1 on iPhone and in Android's Dark, and 4.06:1 at the brightest spot in Android's Light, as before. Both phones run the same maths (`Curtain.swift`, `Curtain.kt`) on a 53 by 17 grid, stretched, at most 30 times a second, and both are tested against values from the design's own code. Implemented; checked on a simulator and an emulator, battery use and a physical phone not checked.

**Softer chat scenes (iPhone, #5981):** Light varies both across and down the active end, so broad patches of colour drift like smoke instead of forming vertical lines. The five scenes and their timing stay the same. Android retains the original curtain.

**One light across the width (iPhone, 2026-12-26):** Philip: the fades "don't match our scenes design", as if "there's some box that is a higher index than the colors". There was no box: the iPhone still drew stronger colour over the curtain, in a 14 pt strip up each side and a 24 pt band at the very edge, plus a rounded rise behind the message box, and together they framed the middle as a dark rectangle. All three are gone from both ends, so the iPhone draws only the resting glow and the curtain, as Android does. The header's fade also lost its paper tint on iOS 26 and later: it lay over the glow, so the top was darkest behind the title. The scrolled text itself now fades there by as much, under the blur ([#5902](https://github.com/nekko-labs/nekko-agent/issues/5902)). The glow keeps its height and its share of colour. This replaces what is said above about colour in the iPhone's gutters. The edges light up only while the microphone is on (`TurnEdge`), as before.

## Starting a chat: the message goes to the top (both phones, [#5186](https://github.com/nekko-labs/nekko-agent/issues/5186), 2026-12-24)

User intent (Philip, 2026-12-23): after the first message is sent, a fluid animation moves the person's bubble up to the top, and the response fades in next. Before, the first message sat at the bottom.

- When New chat's first message opens its chat, the chat replaces New chat in place (no screen slides over). The message leaves the text field as the person's bubble and moves to its place under the title in 340 ms. The message box settles from New chat's place to its own (280 ms on iPhone).
- What comes after the message, first the waiting line and then the reply, fades in (250 ms) only once the bubble has landed, even when the reply is already there.
- The motion starts when the computer has created the chat, not at the tap: until then New chat shows it is starting, as before.
- Reduce Motion (Android: animations off), and a message too tall to fit above the reading line, skip the flight: the message fades in at its place, then the rest.
- A chat that fails to start, loses its connection or is left before the message lands shows the plain chat at once. A refused message goes back to the box as before.
- Not animated: a skill or a Photo or Video chat started from New chat, and Android's phone-only chats, whose New chat is a separate screen.
- Android reads the chat again as soon as the computer has the first message. Before, the message and the reply could be missing until the turn ended.

Status: implemented on both phones. iPhone: recorded in the simulator, with UI tests for the ending with and without Reduce Motion, and a unit test that the reply waits. Android: a device test on an emulator steps through the motion and checks that it only goes up and ends at the top (`ChatStartDeviceTest`). Not checked on a physical phone.

Not built ([#5186](https://github.com/nekko-labs/nekko-agent/issues/5186)): the Talk strip in the panel (Talk still opens as a sheet), and the device frame-timing gates.

## Smoke in the backdrop (iPhone)

Outside the chat, the app's coloured ground (`AppBackdrop`) gains still smoke: three soft clouds of the theme's accent, low on the screen. Philip asked for it only if it doesn't cost battery, so it is plain gradient fills with no blur filter and no motion: drawn once, shown like the wash. Wash and smoke together never pass the wash's top share, so text keeps the contrast the palette tests check (`testSmokeStaysWithinTheWashsContrast`). Reduce Transparency leaves only the wash. Smoke that drifts while the agent works is designed (5b) but not built; it would need a measured power cost first.

## Status

| Part | iPhone | Android |
| --- | --- | --- |
| Two-row box, round button, long-message layout | Built 2026-12-17 (chat screen); simulator build, unit and UI tests updated | Built 2026-12-17 (chat screen, #5175); New chat keeps its own panel |
| Formatting keys in the panel, no keyboard strip | Built 2026-12-17 (chat screen) | Built 2026-12-17 (chat screen, #5175); *Aa* stays in + |
| One mic: tap dictates, double tap talks, the tip | Paired chat (#5176); New chat and phone-only dictation and on-device live preview (#5524), physical verification pending | Chat screen and New chat dictation (#5176); live preview parity [#5525](https://github.com/nekko-labs/nekko-agent/issues/5525) |
| Whose turn it is while listening, and What you can say | Built 2026-12-23 ([#5596](https://github.com/nekko-labs/nekko-agent/issues/5596)), simulator only | [#5598](https://github.com/nekko-labs/nekko-agent/issues/5598) |
| Folder under the title | Built 2026-12-17 | Designed, not built |
| Mode sheet (this chat's settings) | Built 2026-12-17 | Designed, not built |
| New chat's box with the mode line | Designed, not built | Designed, not built |
| Saved modes in the sheet (one list) | Designed; waits for the phone gate (#5135) | In progress under #5135 |
| Still smoke backdrop | Built 2026-12-17 | Not planned yet (iPhone first) |
| Chat glows at both ends, the turn's end moves like quiet northern lights (smoke, then Tide, until 2026-12-24) | Paired chat (#5177); all three surfaces and listening motion (#5524), physical verification pending | Paired chat (#5177); follow-up #5525 |

Not verified: a physical iPhone, VoiceOver order on the new line, Dynamic Type at the largest sizes, and the iPad's split views.
