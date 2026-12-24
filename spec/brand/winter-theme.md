---
title: "Winter theme and its hidden extras (2026-11-09)"
area: brand
---

# Winter theme and its hidden extras (2026-11-09)

**User intent:** Philip asked (2026-11-09) for a Winter theme, similar to Spooky, with some Easter eggs hidden in it.

**Status `[implemented 2026-11-09 on desktop and the Local Web UI; renderer unit tests, contrast tests and hidden-sandbox screenshots. Native iOS and Android snow and mascot hats are implemented in source with Android builds and unit tests passing; hosted native screenshot, interaction and motion verification are pending. The limited Winter app icon and the Christmas holly on the phone beanie are implemented in source (#2411, 2026-12-02), checked by CI builds and unit tests only]`**

## The theme

- **Where it is.** Settings → Appearance → Theme (and the onboarding theme step) lists **Winter** under **Seasonal**, next to Spooky. Its preset id is `winter` (`THEME_PRESETS` in `packages/shared/src/themes.ts`).
- **Dark: a snowy night.** Midnight-blue ground and windows (`--paper` `#0a111d`, `--win` `#0f1828`, surfaces `#111b2b` / `#1a2638`, line `#233249`), cool near-white ink, an **ice-blue** accent (`#8fd3fe`) and an **aurora-mint** partner (`#9ef0c9`). Primary buttons take midnight text on the pale accent. Every text pairing meets WCAG AA (`contrast.test.ts`).
- **Light.** Like Spooky, the core light surfaces with deeper accents that stay readable on them: ice `#0a6694` and pine `#13795b` (`LIGHT_ACCENTS` in `themeMode.ts`).
- **Phones.** The iPhone and Android catalogs are written from the shared one, so both list Winter and apply its colours and, in dark mode, its surfaces.

## What everyone sees

All decoration is `aria-hidden`, never takes input, uses theme colours so it reads in light and dark, and stops moving under reduced motion.

- **Snow.** Ten large, faint snowflakes drift slowly down behind the app, with a soft snowdrift along the bottom edge (`WinterBackground.tsx`). There are eight snowflake designs (classic, fern, beaded star, ladder, crystal, arrow, hexagon plate and dendrite). Each flake picks its design, column, size (22 to 40px) and speed at random, and every fall is slow (48 to 96 seconds top to bottom), turning gently one way or the other; when a flake lands, a new random one starts at the top. It pauses while the window is hidden. The flakes (and the aurora) move 12 times a second, all on the same tick and about a pixel at a time, because every move redraws the window `[2026-12-24; measured off screen in Chromium]`. Under reduced motion the flakes hang still. `[changed 2026-11-12: Philip asked for larger snowflakes in about eight designs at random slow speeds, replacing the hidden snow cat]`
- **Nekko's beanie.** The per-chat Nekko (the cat peeking over a chat's composer) wears a knitted cat-ear beanie: berry-red knit with V-stitch rows, its own knitted cat ears with pink insides (covering Nekko's real ears), a cream ribbed brim and a cream snowflake on the front. It was chosen from a design round of eight cat-ear beanies (oatmeal, ice-blue, striped, earflap, paw-patch and berry variants): the berry stands out best against Winter's midnight-blue at the 80px chat size, where the blue versions blend in. As with Spooky's wizard hat, the greeting cat, the empty-wall cat and the title-bar mark stay undressed.
- **Merged PRs.** A merged PR's banner scatters static snowflakes and snowmen.
- **The empty wall.** Snow lies along the top of the wall, icicles hang in the gaps above the frames, a few flakes are in the air and a snowman with a red scarf stands on the floor.

## Hidden extras

Not mentioned in the app or the user docs; they are for people to find. Each is local and decorative: no network, no sound, no settings change.

1. **Snowball.** On a new chat, tap the greeting Nekko three times within 1.5 seconds and he throws a snowball: it arcs up and away and bursts into a puff of flakes. Under reduced motion it just appears where it would land, then goes. The tap count restarts after each throw.
2. **Snow piles up.** The drift along the bottom starts low and slowly grows over the first hour the app is open (it starts over on relaunch). Under reduced motion it stays at a fixed middle height.
3. **Aurora.** Between 22:00 and 04:00 local time, a faint aurora in the theme's two accents shimmers along the top of the window (checked every five minutes), drifting sideways and rising slightly as it goes. Under reduced motion it is still.
4. **Christmas.** On December 24 and 25 the snowflake on Nekko's beanie becomes a holly sprig, and merged-PR confetti turns to trees, snowflakes and presents.
5. **Oshogatsu.** From January 1 to 3 the empty wall's snowman gives way to a kagami mochi (two rice cakes and a mikan on a sanbo stand), and merged-PR confetti turns to kadomatsu and snowflakes.

Dates and hours are the computer's local time. The rules live in `apps/desktop/src/renderer/seasonal.ts` (`seasonalHat`, `mergeConfetti`, `isChristmas`, `isShogatsu`, `isAuroraHour`, `snowballTap`), shared with Spooky's wizard hat and confetti.

## Acceptance

- Winter appears once, under Seasonal, after Spooky; choosing it keeps the current light/dark mode, as every palette does.
- Leaving Winter removes the snow, the hat, the confetti and the wall dressing at once.
- Only one hat at a time: the wizard hat is Spooky's, the knitted beanie Winter's, none on any other theme.
- Reduced motion: no falling, flying or shimmering; everything that remains is still.

## Native phone decorations (issue #2479)

- Both native apps resolve decorations from the same preset as the palette (on the iPhone, Match my computer too; Android dropped that choice on 2026-11-26). Winter shows ten large, faint flakes in the desktop's eight designs; each fall picks a new design, column and size, and each flake's slow speed (48 to 96 seconds per fall) and spin are random per launch. The shapes and the random rule (`WinterFlakes`) are the same on both phones. There is no cat flake (removed 2026-11-12). Positions scale to compact, unfolded and landscape windows rather than assuming a phone width.
- The chat/list toolbar mascot wears Winter's cat-ear knitted beanie or Spooky's wizard hat. The hat follows the mascot's existing working and greeting movement without changing its 44-point touch target, greeting action or accessibility Refresh action. Other themes have no hat. Greeting illustrations, launch screens and brand marks remain undressed.
- Phone hats use the native palette tokens: a muted berry crown, contrasting folded brim and snowflake for Winter; a dark crown and accent brim for Spooky. They are native adaptations, not new image dependencies.
- Snow and hats have no pointer handlers or accessible copy. Reduced motion holds snow still (a fixed composition for that launch). The snow clock stops while iOS is inactive or Android is stopped. Leaving Winter removes its snow and replaces/removes the hat immediately.
- Decoration is local only: no network requests, sounds, persistent particles, notifications or settings writes.
- **Christmas (#2411).** On December 24 and 25 (local time) the phone beanie's snowflake becomes a holly sprig (two leaves in the palette's success green and a berry in its danger red), as on the desktop. `SeasonalDecoration.isChristmas` on both phones. Spooky's hat and every other place stay as they were.
- Verification status (2026-11-10): Android app/instrumentation builds and 592 unit tests passed locally. Eight matched phone/open-fold Winter/Spooky screenshots were inspected and published in PR #2480. Open-fold means the API 34 emulator in OPENED state, not folded, tabletop or hardware coverage. Matched run 42846979879 passed all four phone/open-fold base/head jobs, including greeting, accessible Refresh, theme switching and strict reduced-motion stop/resume pixel equality. Actual phone/open-fold head video playback and baseline frames were inspected, and four movies published with hash and public-URL verification. The earlier Launcher-only interpretation was a review-server bug: unsupported range requests left video seeks at time zero. Older recordings remain unused; no claim that they contain only Launcher survives that correction. An earlier intermittent fold resume mismatch remains unexplained, with strict assertions unchanged and passing on all four latest jobs. Matched iOS run 42854268013 passes both revisions on iPhone 18 Pro / exact iOS 27.2 with harness b13a9378a. Eight matched PNGs and both seven-second native recordings were inspected and published with hash/public-URL verification in PR #2480. Actual playback shows moving snow and the cat flake; baseline is undecorated. DEBUG state history verifies exactly one Refreshing → Working transition after a real gesture at unchanged production timing. Greeting, current Working state, theme switching, reduced motion and lifecycle checks pass. Older full fixtures/pairing runs failed; the repaired combined native batch and protected gate remain pending. No shipped or physical-device-verified claim is made.

## Winter's limited app icon on the phones (#2411, 2026-12-02)

- **What.** Like Spooky's fall icon: while Winter is the theme in use, from December 1 through the end of February (local date), the iPhone switches to the alternate icon `AppIcon-Winter` and Android enables the `.LauncherWinter` activity alias. Outside the season, or on any other theme, the usual icon comes back (iPhone: the next time the app is active; Android: when the app leaves the screen). The season is the northern meteorological winter, chosen because the desktop Winter theme itself has no season.
- **The art.** A snowy night under an ice-blue and mint aurora, snowflakes in the desktop's classic design, two snowy pines and a drift, behind the white brand cat. Made in this repo from the Winter palette (`apps/ios/App/Assets.xcassets/AppIcon-Winter.appiconset/icon.svg`); Android's adaptive background is the same scene without the cat. No outside art. There is no desktop Winter icon.
- **One switch for both seasonal icons:** `SeasonalIcon.swift` and `SeasonalIcon.kt` (renamed from `SpookyIcon`).
- **Status.** `[implemented in source; JVM and XCTest date tests; builds on CI; not seen on a home screen, simulator or emulator yet]`
