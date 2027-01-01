---
title: "Phone composer: the desktop's panel, a create menu on +, and the suggested next message"
area: phone
---

# Phone composer: the desktop's panel, a create menu on +, and the suggested next message (2026-12-03)

**Status `[implemented 2026-12-03 on PR #3955's branch; Android compiled and JVM tests green on Windows; iPhone built and tested on macOS CI only; not yet on a physical phone]`.**

The + menu's order changed on 2026-12-09: attachments first, the kinds last behind one row. See [iPhone + menu: Mode at the bottom and Files](iphone-add-menu-mode-and-files.md).

## Phone composer corrections (#5121, #4662, #5119)

Opening New chat keeps the iPhone toolbar icons visible but inactive. Nekko rests on the panel and the greeting scales to one line. The keyboard should leave actions reachable as a draft grows. The anchored iPhone + menu opens upward with scrollable attachments and Mode. Android puts photo attachments first. Choosing an attachment still requires an explicit picker action.

The model button includes effort when the selected provider and model advertise supported choices. Never offer Normal or guess a ladder from the name. Publish available providers and folders without waiting for unrelated chat reads, and keep cached results on transient failures. Results belong only to their computer. Implemented on the branch; physical phone keyboard behavior and live computer latency remain unverified.

Philip asked (2026-12-03), reviewing [#3955](https://github.com/nekko-labs/nekko-agent/pull/3955), for the new chat and the chat on iPhone and Android:

- the composer gets a background like the desktop composer, with similar shadowing, not the old Android thin border ([#4025](https://github.com/nekko-labs/nekko-agent/issues/4025));
- attached photos always sit above the message text ([#4026](https://github.com/nekko-labs/nekko-agent/issues/4026));
- the **Do it here / In a subagent / Here uses more context** row goes; instead the message box shows a placeholder suggestion when there is one, as on the desktop ([#4027](https://github.com/nekko-labs/nekko-agent/issues/4027));
- Android gets the iPhone's hide-keyboard button ([#4028](https://github.com/nekko-labs/nekko-agent/issues/4028));
- Android's controls are as compact as the new iPhone composer, in the new chat and in a chat ([#4029](https://github.com/nekko-labs/nekko-agent/issues/4029));
- the Chat / Image toggle goes; **+** offers what the desktop's create menu does: chat, photo, video and terminal ([#4030](https://github.com/nekko-labs/nekko-agent/issues/4030)).

This supersedes the toggle in [phone composer matches the desktop's](phone-composer-matches-the-desktop.md) and the phones' half of [run here or in a subagent](../agents/run-here-or-in-a-subagent.md).

## The panel

The message box is one rounded panel (18 pt/dp corners) with a soft, diffuse shadow and no outline, like the desktop composer:

- **New chat:** the desktop's clean-start glass: a translucent surface with a faint accent-tinted glow under it and a short contact shadow. With Reduce Transparency the panel is solid. Android keeps the glow on a solid surface: without the desktop's backdrop blur, a see-through box would show the shadow and the backdrop through the text.
- **In a chat:** the solid surface with the desktop's float shadow.

Colours come from the theme tokens, so every theme and both light and dark keep their contrast.

## The composer floats over the chat

In a chat the message box is the only glass at the foot of the screen. The transcript is not cut off above it: it runs on behind the box and the quiet lines around it (usage, plan, status), and softly fades as it nears the bar's top edge, the mirror of the header's fade at the top. There is no clip line, so with the keyboard up the chat does not end in a straight edge mid-screen.

- The bar still insets the transcript, so the last message can always scroll up above the box, and the reading line keeps its place (it is measured from the bar's top edge).
- The text fades out completely by the bar's top edge (over 56 pt), so nothing shows behind the usage, plan and status lines or collides with them; the box and those lines sit on the chat's glow.
- iOS 26 and later also use the system's soft scroll edge at the foot; earlier iOS relies on the fade alone.
- **Scroll to latest** keeps floating just above the bar.
- The chat on the phone itself (PhoneViews) gets the same fade.
- **Status:** iPhone built 2026-12-26 ([#5921](https://github.com/nekko-labs/nekko-agent/issues/5921)), simulator evidence only. Android's list still ends at a straight edge above the box ([#5924](https://github.com/nekko-labs/nekko-agent/issues/5924), a row in [the gaps table](ios-and-android-stay-in-step.md)).

## Order inside the box

Top to bottom: attached photos (and "Adding photos..."), the message, the action row (+, folder, mode; mic and Send at the right), and the details row (effort and model, the computer on a new chat, the context ring at the right). Photos are above the text everywhere: new chat, chat, image chat and the chat that runs on the phone.

Android follows the iPhone's density: one action row and one details row, tight spacing, 48 dp targets with smaller glyphs, names shortened rather than wrapped.

## + is the create menu

**+** opens, first, the desktop's create rows ([`CreateMenu.tsx`](../../apps/desktop/src/renderer/components/CreateMenu.tsx)):

| Row | In a new chat | In a chat |
| --- | --- | --- |
| Agent | The draft is a chat (the default) | Opens a new chat |
| Photo | The draft becomes an image chat | Opens a new image chat |
| Video | The draft becomes a video chat (`chatType: 'video'`, which phones could already create) | Opens a new video chat |
| Terminal | Not offered yet (see below) | Opens this chat's terminals, as before |

Then the attachments: photos, paste an image, saved prompts and skills. The kind that is on shows a check. Image and video chats run on a paired computer, not on the phone, as image chats did.

**Terminal in a new chat is open.** A phone's terminals belong to a chat: the computer starts them in that chat's folder and the phone never names a path (`terminal:create`, `terminals:list` take a chat id). Before the chat exists there is nothing to open, so New chat's + has Agent, Photo and Video only. Offering it there needs a decision: start the chat first and open its terminal, or let a phone open a terminal in a saved folder with no chat (a new phone permission).

## Skills, saved prompts and greetings

[#4546](https://github.com/nekko-labs/nekko-agent/issues/4546) implements these entries on iPhone and Android. In New Chat and existing agent chats, **+** and a slash typed in the composer surface the connected computer's available skills and saved prompts. Typing a name filters the slash choices. Selecting a saved prompt inserts editable text; selecting a skill adds a removable chip. Nothing is sent until the user sends. Selecting a skill pins New Chat to its computer rather than letting Automatic move it; switching computers clears a host-specific skill. These catalogs aren't offered for phone-only, image or video starts.

The bundled New Chat greeting can use a first name from the signed-in account profile. A missing name or signed-out account uses the generic greeting. The name is only used for app copy, not added to the message or sent to a model. On a holiday the day's greeting comes first ([spec](../brand/holiday-greetings.md)).

Implemented in both apps. iPhone New Chat simulator coverage passed; Android emulator coverage passed for New Chat and existing chats. Neither phone has been verified on physical hardware for this change.

## The suggested next message

When a turn ends, the phone asks the computer for the model's likely next message (`chat:suggest`, the same side call the desktop makes). On iPhone (#5535) the suggestion appears beneath its reply, not in the message box. On Android it remains the placeholder with **Suggested** and **Use** (see below). Nothing is sent until the person sends it. The suggestion belongs to the reply it was written for: a new turn, a send, or a different last message drops it. With no suggestion the usual placeholder shows.

Not asked: offline, in an image chat, a saved chat, or a chat running on the phone. An older computer refuses the channel, and the phone then shows the usual placeholder.

A typed message just sends in this chat; someone who wants a subagent says so in the message, as on the desktop.

### iPhone: in the transcript (#5535, physical device verification pending)

**Suggested follow-up** sits below the matching reply. **Use** puts its text into the editable draft without sending; dismiss hides it for that reply. Typing, attaching a file, dictation in progress, pending questions or approvals, and new work must never be displaced by a suggestion. The composer keeps its normal placeholder. Test placement at regular and large text sizes, dismissal and an intervening draft in ComposerSuggestionTests. The read-only request and provider boundaries are unchanged.

### The Suggested line and Use (#5241, previous iPhone behavior, current Android)

**Status `[implemented 2026-12-18 on branch composer/5241-suggested-line; iPhone UI test and Android instrumented tests written; simulator and emulator runs recorded in the PR; not yet on a physical phone]`.**

On iPhone a suggestion that wrapped took a tap only on its first line, and on both phones the plum arrow that typed it in read as Send. Matthew chose option B of [phone-composer-suggestion-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-composer-suggestion-design.html) (2026-12-18), on both phones:

- While the box is empty and has a suggestion, one faint line sits above it: **Suggested** (12 pt, ink-faint), starting where the message starts, and **Use** (accent) at the panel's right edge, a 44 pt / 48 dp target. The arrow is gone, so the suggestion (ink-soft) gets the box's full width and only the mic and Send sit at the right.
- A tap anywhere on the suggestion, every line of it, or on the Suggested line opens the keyboard with the box empty. The line and the suggestion stay until a character is typed.
- **Use** types the suggestion into the box without sending. The line fades (160 ms) and the mic turns into Send with the round button's usual morph. A new suggestion fades its line in (200 ms); typing removes it without motion.
- Screen readers read the box as "Message, suggested: …" (Android: the suggestion is the box's state, so the box is still found as "Message"); Use is a button labelled "Use suggestion" (`composer.useSuggestion`). The Suggested line itself is not read.

Acceptance: with a multi-line suggestion, a tap below its first line opens the keyboard with an empty box on a small and a large iPhone and at large text sizes (`ComposerSuggestionTests`); Use fills the box without sending on both phones (`ComposerSuggestionTests`, `ComposerLayoutTest`).

### Privacy and policy

`chat:suggest` is a **read-class** phone channel: the phone may already read the whole transcript and send to the chat, and this returns text only. The phone names one chat id and nothing else; the computer passes only that id on, and sends back only `next` and up to four `options`, each cut to 600 UTF-16 units (`phoneSuggestionsView` in `phone-views.ts`, `suggestions` in the daemon's `phone_views.rs`). The side call runs on the chat's own provider, as on the desktop, so it spends that provider's tokens once per finished turn while the chat is open on the phone.

## Hide the keyboard

While the keyboard is up, both phones show a small hide-keyboard button just above it in the new chat and the chat (`composer.hideKeyboard` on Android, the existing floating button on iPhone).

## Acceptance

- Both phones, light and dark: the panel has the shadow and no outline; photos are above the text in the new chat and the chat.
- No **Do it here / In a subagent** anywhere on the phones; with an empty draft the suggestion appears below the reply on iPhone and in the box on Android, **Use** types it in, and sending clears it.
- No Chat / Image toggle; + lists Agent, Photo, Video, Terminal, then attachments, in the new chat and the chat.
- Android: one action row and one details row on a 360 dp phone at 1.3 font scale; the hide-keyboard button shows only with the keyboard up.
- The phone gate: `chat:suggest` is read-class, takes a chat id only, and returns text only (tests in `phone-suggest.test.ts` and `phone.rs`).

## The slim bar opens into the composer (#4551, design v2)

**Status `[implemented on the phones' feature branch 2026-12-10; iPhone built and driven in the simulator, Android in the emulator; haptic feel not verified on hardware; on iPhone, TestFlight 0.11.1007 and 0.11.1008 crashed opening it (pencil or slim bar) because New chat outgrew the phone's 1 MB main stack, fixed 2026-12-15 (#5051) and verified in the simulator at that stack size, not yet on a physical iPhone]`.** Philip chose this layout from [phone-anchored-composer-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-anchored-composer-design-v2.html) ("new chat looks good, let's ship it"), which settles the earlier question of centring New chat: it is anchored.

Agents offers a slim bar at the bottom (**+** and **Ask anything**). The bar is the composer and grows in place:

- **The rows dissolve before they reach the slim bar** `[implemented 2026-12-29, iPhone; simulator]`, so the bar stands out and no text reads behind or under it. The fade is long, eased and slightly uneven from side to side, with no visible line; it holds still, and the ground keeps its colour. Scrolled to the end, the last row rests clear of it.
- The text slides left, **+** drops into the row below, and the settings (model and effort with the mic and Send; then computer, folder and what it may do) fade in under it. Agents fades out behind it.
- Nekko's paws, then his head, then the greeting come up from behind the panel's top edge, which clips them.
- A tap on Nekko there makes him laugh for 1.2 seconds, with the keyboard still up, as on New chat's pushed page on iPhone. The laugh is the desktop's: ^ ^ eyes, no open mouth, five pixel sparkles twinkling around his head, and a short bounce `[changed 2027-01-01]`. With Reduce Motion he only smiles and the sparkles hold still. Behind the edge he takes no taps.
- **Nothing shows through Nekko** `[fixed 2027-01-01, iPhone]`. The notes and the quota line at the top get only the room above him. With a tall draft (photos, many lines) the quota line goes first, since the model chip still shows usage; then the notes scroll. If the next message uses Claude usage credits, the billing notice stays on the composer shelf next to Send, outside the scrolling notes. `[Credit notice placement implemented; simulator verification pending.]` A drag starting in the notes scroller scrolls in either direction without minimizing New chat. `[Gesture fix implemented; simulator verification pending.]`
- **+** is larger than the glyphs beside it (28 against 20) and in the accent, in the slim bar, New chat and a chat, on both phones. It still turns to an x while its menu is open.
- A swipe down follows the finger one to one. Past a third of the way, or on a flick, it minimizes; otherwise it springs back open. Nekko ducks as soon as the swipe starts. The swipe puts the keyboard away, and it stays away if the composer springs back; a tap in the message brings it up again. In a chat, a swipe down on the message box puts the keyboard away too. `[keyboard: implemented 2026-12-30, iPhone; simulator]`
- The mode, mic, Send, configuration and model show every time the composer opens. `[fixed 2026-12-30, iPhone: from the second opening on they stayed invisible]`
- The down arrow at the top left, Android Back and the VoiceOver escape gesture also minimize. The pencil on Agents opens it with the same motion.
- Unsent text stays in the slim bar, and no empty chat is created by minimizing. Photos, a skill or (iPhone) files with no words show there as **Draft**.
- **One unsent message for the whole phone** `[implemented 2026-12-25; unit tests on both phones; not yet on a physical phone]`: New chat's words and photos follow the active computer, so opening a chat on another computer, or Auto or **Run on** choosing one, never hides them or leaves an old copy to turn up later. The model, folder and skill stay with the computer they were picked on and return with the words. Existing chats' drafts stay with their own chat and computer.
- Text shared from another app, or a pull request's prompt, goes in front of an unsent message instead of replacing it.
- **Turning or unfolding the phone keeps the open composer** `[implemented 2026-12-25; not yet on a physical phone]`, with its words, photos and files. On a large iPhone, sideways, it becomes New chat's pane, and stays there when Auto or **Run on** changes the computer. On Android it stays open over the two panes. Files attached on iPhone also survive minimizing, until the app ends.
- One light haptic as it opens and one as it lands back. Springs are critically damped (no bounce), and closing is faster than opening.
- Reduce Motion: a 160 ms crossfade with Nekko already in place.
- Offline and limit notes sit in the empty space at the top, so the composer never jumps.
- **Open, the composer rests 12 above the keyboard** (or its *Aa* bar); closed, the slim bar keeps its 4. The space grows with the panel. `[implemented 2026-12-26 on both phones: Philip asked for a little space there; it was 4 and read as touching]`
- **The composer clears the keyboard's *Aa* bar after a photo or file picker closes** `[implemented 2026-12-27, iPhone, #5956; simulator]`. iOS can leave that bar out of the room it reports for the keyboard then, which put the row under the message box behind it. The composer follows where the bar really is.

On iPhone, returning after at least ten minutes away at the Agents list (including a cold relaunch) opens this same composer, with the keyboard ready and the down arrow to minimize. If another screen is open, New chat still opens above it so Back returns to that screen and its draft (#5185).

**The pushed page rests in the lower middle (2026-12-23, #5577).** On iPhone and iPad, New chat opened over another screen used to sit right under the title bar. Nekko, the greeting and the message box now rest in the lower middle of the page: two parts of the free space above them, one below. `[updated 2026-12-24: three parts above, four below, so the box sits just above the middle, where Philip's screenshot put it]` With the keyboard up they take the same place in what is left, so the whole box stays above it, and a draft too long for the page scrolls. Offline, connect and error notes stay at the top. The **+** menu opens above the box, as in the anchored composer. Android's pushed page already keeps its box at the bottom.

Both phones do all of the above. On Android the one panel is the slim bar and grows in place: its edges, corners and shadow, the **+**, the text and the rows all follow the same progress, Agents' own bar hides while it is up, Nekko's paws and head come up from behind the panel's edge, which clips them, and the greeting rises beside him. Android has the pencil in Agents' top bar too, and an unsent message shows only in the slim bar, never as a "Draft" row (a search can still find it). New chat reached from a share, a chat's + menu or iPad still uses the pushed page.

## Android's composer matches the iPhone's (2026-12-10)

Philip: "the android's composer needs to match the ios one. I noticed the width, layout, esthetics aren't quite the same." The iPhone is the reference, in the slim bar, the open New chat and a chat. Both phones now share:

- **Width:** the New chat panel is 16 from each screen edge (it was 28 on Android); a chat's panel is 12.
- **Rows:** the message on top (one line is 24 tall, 8 above it), then the action row (**+**, the model, then the mic and Send at the right), a one-pixel separator, and the settings row (the computer, what it may do, the folder; the context ring pinned at the right). The model leads the action row; it used to share the first row with the message.
- **Chips:** 13 medium type for the model, computer, folder and asks-first chips; the settings row starts at the left edge of the panel (on Android it was floating at the centre in a chat).
- **Mic:** a plain glyph at rest, no disc behind it.
- **Corners and glow:** 26 round as the slim bar, 20 open, the accent glow on New chat and the quiet shadow in a chat.
- **Nekko:** an 80 x 62.5 head and paws drawn from the theme's surface and ink, the greeting in 20 semibold; the open screen sits on the new-chat frost (the accent's wash and the four prism tints).

Kept on purpose: Android rows are 48 dp tall for touch (the iPhone's are 44 pt); the panel is a solid surface (no backdrop blur on Android, see the panel rules above); the model picker is a Material bottom sheet, and Android's Agents screen keeps its own top bar (no mascot, and a gear instead of the iPhone's filter menu).

## Live feedback (#4551)

Haptics mark accepted sends and successful completion. Tactile strength is not verified on hardware.

Across the native phones and desktop renderer, fade appended live reply text once (160 ms), without reanimating settled history. Animate the active activity label, not its neighboring controls. Reduced motion disables both effects. These presentation changes require no new transmission, retention or permission for message content.
