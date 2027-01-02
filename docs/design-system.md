# Design system: Agent theme

How Nekko Agent looks and moves, and the rules every screen follows. Every UI change reads this first. The tokens live in `apps/desktop/src/renderer/styles.css` (listed in [TASKS.md](../TASKS.md#design-system--uiux)); this page is how a screen is put together from them. Why: [decision 0071](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0071-quiet-surfaces.md) and [decision 0075](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0075-quiet-design-system.md).

The public version, to share and to try in both colourways, is [nekkoagent.com/design-system](https://nekkoagent.com/design-system), with this page as [Markdown](https://nekkoagent.com/design-system.md) and the tokens as [JSON](https://nekkoagent.com/design-system.json) for agents. `scripts/build-design-system.mjs` builds all three at deploy time from this page, the tokens in `styles.css` and the template in `scripts/design-system/page.html`, so the principles, checklist and values follow on their own; a change to the page's other copy goes into the template in the same PR.

## Principles

1. **Space before lines.** Gaps and type separate things. A border is the last resort.
2. **Say it once.** One short line of help, at most. Detail waits behind a tap, a disclosure or a tooltip. Cut words before adding them.
3. **Only what matters now.** Show what applies to this model, this chat, this state. What does not apply is gone, not greyed out.
4. **Colour means something.** Plum for intent, state colours for state, Petrol for information. Neutrals do the structure.
5. **Every action moves.** Each change animates, briefly and quietly. Nothing bounces.
6. **One surface per layer.** No card in a card. A popover is the only thing that floats.

## Separating things

Reach for these in order and stop at the first that works:

1. **Whitespace**: a bigger gap above a group than between its rows.
2. **Size and weight**: a heading one step up the type ladder.
3. **Ink tier**: `--ink` to scan for, `--ink-soft` to support, `--ink-faint` for metadata.
4. **A hairline**: one 1px `--line` rule between sections of a different kind. Never a rule plus a box.

## Surfaces

- A page is one surface (`--paper`). A popover or menu is one floating surface (`--surface`, `--shadow-float`). Nothing inside either gets a card, a border or a tinted tile.
- A tooltip is a small popover: the same surface, shadow and faint edge, 10px corners. Use `HoverTip` (with `content` for something richer, like `PrTip`) or a plain `title`, which `TitleTips` draws in the same style. Never style a tooltip of your own.
- Allowed objects, because they are things rather than grouping: text fields, the composer, code blocks, a dragged item (`--shadow-lift`), workbench panels, a destructive confirmation, and a fold panel.
- A **fold panel** (`fold-panel`) is a page part that opens, such as Engines, System models and the Model server on the Models page: `--surface` with `--shadow-md`, 16px corners, no border. Its header row (`fold-panel-head`) is the toggle, with the title and a chevron after it that turns down when open (`fold-panel-chevron`) and a faint summary at the right. A folded panel lifts to `--shadow-float` on hover, and what it opens to fades in (`fold-panel-body`). Panels in a stack sit `--q-group` apart. Nothing inside gets a card of its own.

## Spacing: 8 and 20

8px steps inside components, 20px steps for layout. 4px only for things that belong together.

| Value | Token | Use |
| --- | --- | --- |
| 4 | `--q-tight` | Tightly coupled pairs: a title and its subtext, an icon and its label, a value and its unit |
| 8 | `--q-inline`, `--q-heading` | Row padding, name to meta, group label to its rows |
| 16 | | Between controls in a bar, inside a field |
| 24 | | Inside large components |
| 20 | `--q-pad`, `--q-group` | Panel padding, page gutter, group to group |
| 40 | `--q-section` | Section to section |

Sizes: rows 40 tall on a page (`--q-row`), 32 in a popover or menu (`--q-row-dense`); buttons 28 with a mouse or trackpad and 44 under a finger (`.btn` does both: [decision 0079](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0079-buttons-are-slim-for-a-pointer-and-44px-for-a-finger.md)), fields 32; popovers 400 wide; the content column about 720. In Tailwind: `gap-1` 4, `gap-2` 8, `gap-4` 16, `gap-5` 20, `gap-6` 24, `gap-10` 40.

## Type

Geist for the interface, Geist Mono for code, paths and numbers in tables (Settings > Style can override both). One size per job, sentence case, never tracked caps, never a third line on a row. A label is never smaller than what it labels.

| Role | Size / weight | Colour |
| --- | --- | --- |
| Page title | 20 / 600 | ink |
| Section heading | 16 / 600 | ink |
| Row title, page | 14 / 500 | ink |
| Row title, popover | 12 / 500 | ink |
| Group label, page | 14 / 600 | ink |
| Group label, popover | 12 / 600 | ink-soft |
| Detail, meta | 12 or 11 / 400 | ink-faint |

### Update moments

The update screens ([spec](../spec/desktop/update-prompts.md)) are the one place with display type: a version or a percentage up to 440, a headline up to 68/700, highlights at 20/600 and buttons 44 tall with a mouse too. They are rare, open only as the app starts or when asked for, and have one job. Colours are still tokens (`--cta` as the large area, its text checked for contrast) and motion still follows the table below, apart from the download's rise and the scenes that take turns. Nothing else borrows these sizes.

## Colour

A component reads a token, never a hex value, `rgb()`, a Tailwind palette class (`text-red-400`) or `white`/`black`, and never `var(--token, #fallback)`: the token always exists. The one exception is third-party marks (provider and connector logos) in the `*Icons.tsx` files.

- **Neutrals** build the screen: `--paper`, `--surface`, `--surface-2`, `--line`, and the three ink tiers. Light is Light Nekko; dark is Dusk (`#0B0C14` page, `#1D1F2C` raised, `#252735` line).
- **Plum** marks intent: the one primary button (`.btn-primary`: the accent fill, deep plum `#190019` with a `#854F6C` edge in dark in the Nekko themes), focus (`--ring`), what is selected (title in `--accent` plus a check, or `--accent-soft` behind a row), links, the on state of a toggle, chart series one. Never headings, icons at rest, decorative borders, badges that only inform, secondary buttons or hover. One exception: the composer's bar items (attach, Run on, folders, permissions, Mode, model, effort, context), on the bar and the row under it, light up in `--accent` on an `--accent-soft` wash with a soft accent glow on hover and while their menu is open.
- **Desktop composer controls** sit on one grid across the bar and the row under it: every control 28px tall with a mouse or trackpad and 44px under a finger, a full pill or a circle, 8px apart; the bar has 4px above and 8px below its controls, the row under it 8px below, both 8px from the sides, with no rule between them. The bar holds +, Run on (once a computer is connected), the chat's mode (Chat, Photo, Video, Voice), the microphone and one last slot: Talk while the box is empty, Send once something is typed or attached, Stop while the agent works; the row under it holds the folder, Configurations and the model, so switching modes changes values, never the layout or its height ([chat modes](../spec/chat/chat-modes-and-configurations.md)). In Voice, Photo and Video Configurations unfolds as a panel inside the message box above the draft, one fixed height (`--config-panel-height`, 224px) for every mode and task, scrolling inside with a soft bottom fade; the persona (voice or model) is its first row and the chip under the bar only folds it. Pickers (the mode, Run on, folder, Configurations, model, Asks first) are composer chips with 12px of padding; actions (+, microphone, Talk, Send) are bare circles in `--ink-soft`; the context meter is the token count (*42k / 200k*) above a thin bar, always both, as tall as the chips and ends on the same edge as Send.
- **Maps** (Fleet, Automations, Allocation) share one drawing: `MapStage` (dotted ground, pan, zoom, lines) and `MapDetails` (what is picked, in full, beside or under the map). Names, marks and lines sit on the page itself, not in boxes; the one exception is Automations, where each computer and what runs on it share one panel (`flow-panel`: `--surface`, `--shadow-md`, 16px corners) with a hairline between automations, and nothing on it gets a surface of its own. Flows run left to right. The details are the page's content. Kitt's bubble only speaks about them and names what it means. A new map uses these two rather than a stage of its own ([spec](../spec/automation/flow-map.md)).
- **Composer chips** (`.lifted-chip` on the desktop, `liftedChip` on both phones) are every picker in a composer, on the desktop and the phones: the chat's mode, the model, Run on, the folder, Configurations (the desktop's Mode until 2026-12) and Asks first, and the desktop's follow-up choices. A chip is a full pill (32pt on a phone, 28px in the desktop grid) with a down caret when it opens something, a tonal fill of `--surface-2` at 60% and one soft contact shadow, 1px down with 2px of blur: the shadow ink at 8% in light, 45% in dark (`chipContact`, black at 40% on the phones). No outline and no top highlight. The chip sits in a 44pt (iOS) or 48dp (Android) touch target. While its menu or sheet is open, or when it is the chosen one in a set of filters (the pull request roles on the phones), it shows a 1px `--accent` ring on an `--accent-soft` wash instead. Both phones take the fill from their palette's `surface2`, so a theme preset carries over, and the shadow from `chipContact` (`Palette` in `Theme.swift` and `Theme.kt`); never a raw colour in a view. The design is option 13 of `nekko-designs/phone-composer-affordance-design-v3.html`; it replaced the stronger lifted chip of v2's option 7 (two shadows and a top highlight), which read as raised and outlined. On both phones the model chip carries two thin bars (1.5pt, 1.5dp) under its name: the stepped effort bar, then a continuous usage bar for the tightest limit, in `--success`, `--warning` from 75% and `--danger` at the limit.
- **The composer's mode line** (`composerLineText` on the iPhone; `nekko-designs/iphone-composer-mode-line-design.html`) is the exception to chips inside a chat's message box: the mode and the model sit on the box's second row as 13pt text with a small caret, no fill and no shadow, each in a 44pt (iOS) or 48dp (Android) touch target. While its sheet or popover is open a piece shows an `--accent-soft` wash and accent text, never a ring.
- **Petrol** (`--info`: `#1F6680` light, `#6BB8D4` dark) is information: notices, "New", tips, chart series three. In voice on the iPhone it also marks Nekko's turn, against the accent for the person's (`VoiceTurn`), always with the words beside it. `--accent-2` is chart series two.
- **State**: `--success`, `--warning`, `--danger`, `--attention` (an agent waiting on you), `--neutral`. Each has a base value for glyphs, dots and meter fills, a `-text` value for words (`--danger-text`; it passes 4.5:1 where the base value does not), and a `-soft` tint used only when the user must act.

## Agent status

Agents show their status with our glyphs, never a generic dot:

| State | In a list (`StatusIcon`) | On a window (`WallMascot`) |
| --- | --- | --- |
| Working | the line rocket, animated, `--success` | Nekko hopping, rocket badge |
| Needs you | question ring, `--attention` | question badge |
| Stopped on an error | warning triangle, `--danger` | cross badge |
| Watching | Zz, `--ink-faint` | Nekko asleep, Zz badge, `--neutral` |
| Done, reply needs review | dashed check-circle, `--warning`, and bold title in the Agents panel | no change |
| Done | check-circle in the Agents panel, plain check elsewhere, `--ink-faint` | Nekko smiling, check badge |

Inside a chat, the live reply row under the transcript (the thought bubble or terminal before "Thinking", "Running 1 tool") is tinted `--accent`, the theme's primary colour, not `--success`: it is the chat's own activity, the same plum as the live activity group above it.

A computer in Fleet is drawn as what it is (`ComputerArt`: laptop, desktop, server, or a VM in a dashed frame), with a word beside it in lists. A lit screen is working, a green light free, amber busy, faded asleep or not taking work. `fleetArt.ts` holds the parts for the page; under 34px it uses simpler ones.

Everything else (connected, expiring, offline) is a dot and a word: `StatusDot` and the word in `--ink-soft`, or in the state's `-text` colour when it needs attention.

## Icons

- Control icons are **Gentleface** (MIT, bundled in `gentleface-icons.tsx`), line at 16px. New ones go in [ASSETS.md](../ASSETS.md).
- Each plays its motion **once** on the control's hover, focus or press, then rests. Never loop. Decorative and disabled icons stay still. Reduced motion stops playback.
- `--ink-soft` at rest, `--ink` on hover, `--accent` only when the control is on (the composer's bar items are the one exception, see Colour).
- **No shape behind an icon.** An icon stands on the surface by itself: no filled circle, rounded square, tinted disc or badge plate behind it, at any size, including the large icon on an empty state, a sign-in step or a success screen. Size, colour and space carry the emphasis. A control's own hover or pressed wash is not a backdrop and stays.
- Status glyphs and the Nekko mascot are ours; provider logos keep their own marks.
- **Phones** keep their platform's symbol set for controls (SF Symbols on iOS, Material Symbols Outlined on Android, line weight; the Gentleface PR and permission marks where both apps bundle them), coloured by the same rule: `inkSoft` at rest, the accent only for a selected check, a link or the screen's main action. Agent status is always our glyphs (`ChatStatusIcon`, `LiveStatusGlyph` on iOS, `StatusGlyph` on Android). The theme's accent is also UIKit's window tint on iOS, so popovers, menus and alerts never fall back to system blue.

## Motion

Every action answers with motion: short, decelerating, never bouncing. One curve, `--ease-out` (`EASE_OUT` in `easing.ts`).

| Action | Motion | Time |
| --- | --- | --- |
| Hover, press | Wash fades in; press scales to 0.97; the icon plays once | `--dur-fast` 120ms |
| Toggle, select, tab | Knob slides; fill fades; the tab pill slides | `--dur-med` 200ms |
| Expand, add a row | Height opens, content fades in | 200ms |
| Remove a row | Fades, then the gap closes | 160ms |
| Popover, menu | Fades in, rises 4px, scales from 0.98 at its anchor | 200ms in, 150ms out |
| Tooltip | Fades in, moves 4px out from its anchor, scales from 0.98; none when sliding between tips | 200ms in, gone at once |
| Status change | Word crossfades, glyph changes | 200ms |
| Fleet's opening | Twelve computers hold 1.3s, then shrink into the whole fleet as the rest fade in from the middle out. Beside it Nekko hands a task to a second computer, whose progress bar fills. Once per visit. Reduced motion shows the end | About 3s |
| Step being worked (phone plan) | The step's line breathes in opacity over its track, in the accent, while the turn runs; it rests when the agent waits on you. Reduced motion holds it still | 1.6s a breath |
| Meter | Width eases to the new value | `--dur-slow` 260ms |
| Light or dark | The new one opens as a circle from the switch you pressed (`changeLook`) | 380ms |
| Another theme | The new one fades in over the old | 240ms |
| A page opening inside a Settings page | Comes in 8px from the right; going back, 8px from the left | `--dur-med` 200ms |
| A choice shown in an example | The part moves as the app's own would: density folds each model line and the chats close up, tabs widen the main window as the others fold into the row of tabs, a panel settles on the bottom edge, text grows | `--dur-slow` 260ms |
| Example notifications | Slide 24px from the screen's edge, 50ms apart, as the system's do; out the same way, together | 260ms in, 150ms out |
| Sync | Packets run along the lines both ways while it works; the cats blink to the new state's eyes, asleep while paused | Packets loop; blink 320ms |
| Picking a cat | It hops 6px once | 260ms |
| Toast | Rises 8px and fades in; fades out after 4s | 200ms |
| Ambient glow (phone chat) | The end whose turn it is brightens from half; the other dims first. That end moves like quiet northern lights (`Curtain`): five scenes (Drift, Rays, Sweep, Ripple, Arc) that melt into each other in a new order every turn and never loop, at most 30fps: top during work, bottom for 45s after a reply, then it slows to a stop. Its tone leads, with a hint of a second: `--info` with green at the top, the accent with `--info` at the foot. Never more than 13.6% of colour behind text; on iPhone the bottom also animates throughout recording. On both phones the foot is as tall as the message box and fades out past its top. Each end is one light across the whole width: no stronger strips at the sides, band at the edge or patch behind the box, which frame the middle so it reads as a dark box. The panel's own shadow is never clipped to a straight edge. Motion stops in Low Power Mode, Battery Saver and reduced motion. | Dim 220ms, brighten 300ms after 80ms, 16s a scene of which 6s melts into the next, 3s to slow to a stop |
| Chat start (phones) | The first message leaves New chat's text field as the person's bubble and moves to the top; what follows it waits until it has landed, then fades in. Reduced motion fades the bubble in at its place. | Flight 340ms, fade 250ms |
| Pull a chat up to refresh (phones) | The page lifts off the message box with the scroll, giving less the further it goes. Nekko pops up under it at 100, waits with the page 76 up, then pulls it shut. Reduced motion only fades him in and out. | Pop 180ms, close 1.12s |
| Pull a chat up to refresh (desktop) | The page lifts behind the Nekko on the message box, as high as it is pulled. The spinner pops up beside him at 84 and startles him, and the page waits 68 up: from above 140 he reaches after it and hauls it down there. Its speed carries over from the pull (one spring, no overshoot). The spinner becomes a tick, and he pulls the page shut behind him with one paw. Reduced motion only fades the spinner in and out. | Pop 220ms, haul 360 to 750ms, close 1s |
| iPhone turn background and listening ring | New chat, paired chat and phone-only chat share the top and bottom glow: the accent at the foot for the person's turn, `--info` at the top for Nekko's. Cap either tone under text at 14%; only the outer edges can be stronger, and only while the microphone is on. While the microphone is on, the end whose turn it is also lights the screen's edges beside it (a 22pt band and 11pt side strips, in the gutters), and a 3pt ring in the turn's tone moves around the composer when motion is enabled. In Talk the microphone is on in both turns, so the ring stays, changes tone with the turn, and three faint strokes behind the box add light around it (no blur). | While the microphone is on; tones cross-fade in 300ms |
| Desktop composer's last slot | Talk or Send grows in from 0.6 and fades in as it takes the other's place | 200ms |
| Composer round button | The old glyph shrinks to 0.6 and fades as the next grows in; + turns 45 degrees to an x while its menu is open | 200ms in, 160ms out; + 200ms open, 150ms close |
| A step arriving (sign-in, a code, onboarding) | Its heading, lines, fields and buttons rise 8px and fade in one after another, 35ms apart | 260ms each |
| Submit that waits on the network | The pressed button's label goes and it folds to a circle around a spinner (Gentleface `loader-circle`; a `clip-path`, so nothing reflows) and unfolds if it fails; other choices dim to 40% | 240ms |
| Refused (wrong code, a field the browser rejects, a failed send) | What was refused shakes side to side from 6px, each swing smaller; the reason fades in below in `--danger-text`; a refused code tints its digits until the next edit | 280ms |
| A picture changing place (desktop Photo) | On Send the stage's frame moves and scales to where the picture will appear; Edit and Animate bring the picture back to the stage. Reduced motion skips it. The one move longer than 8px on the desktop | 280ms |
| Settings banner changing state | The cat's eyes change and the banner's colour crosses to the new one; its figures count to their new value | 420ms |
| A computer joining or leaving a fleet | It comes up onto the banner's shelf, or goes down behind it | 420ms |
| A chat opening on another computer | A parcel goes from this computer to that one, again until the chat is open | 1.1s a trip |
| Disk bar | Segments grow from the left, 40ms apart; pointing at a row dims the others. The cat sinks into its box as room is freed | 420ms, 500ms the cat |
| A worktree removed | Its words fade, then the gap closes | 520ms |
| Recovery key | Groups arrive one after another; copying runs a wash along them; a wrong group shakes, and the key on the banner lights when all match | 260, 320, 280 and 300ms |
| Switching monthly and yearly | The price rolls like a counter, and what the switch means opens under it | 360ms, 260ms |
| Configurations opening and closing (desktop) | It folds out of its button and back into it, as a Mac window goes into the Dock: the edge by the button narrows first. A panel opening beside it steps in 8px as the width grows. Reduced motion only fades. One of the few moves longer than 8px | 240ms, 190ms back; width 220ms |
| Dragging a computer (Configurations) | It follows the pointer and the others step into their new places | 160ms |
| Expand a video in a chat | It grows from its place in the chat to fill the window, still playing, as the chat fades behind it; back the same way. Reduced motion only fades | 260ms, 200ms back |
| A new card on file | Dealt over the old one; a declined one shakes | 340ms, 280ms |

Move 8px at most (the example notifications, which copy the system's, move 24; pictures inside a settings banner move as far as their scene needs). Animate `opacity` and `transform`, never blur, bounce or overshoot; a refusal's shake is the one side-to-side motion. Nothing over 300ms for anything used often; nothing on key repeat or while typing. Exits are about 25% faster than entrances. An entrance that starts at opacity 0 must be exempt from the hold on loops in an unfocused window (`data-app-inactive`, styles.css), or it stays blank behind another app. Reduced motion keeps only the fades.

## Rows, groups and controls

- **Row**: no border, no resting background. Leading glyph, title, one line of detail, metadata pushed right, trailing actions. Hover is a neutral wash (`--q-wash`) under `@media (hover: hover)`. Row actions are faint until hover or focus, always visible on touch.
- **Disabled or blocked**: title in `--ink-faint` and the reason as the detail, in words.
- **Group**: a 12/500 `--ink-soft` label and its rows, `--q-group` above it. No divider between groups of the same kind.
- **Settings page with pages inside** (`SettingsHub`, `SettingsHubHome`, decision 0210): Account and Look and layout. Its overview comes first: a banner with a cat (`BannerCat`, 200 tall, 20px corners), then an example or the choices drawn as what they are, then **More**, a list of rows 48 tall with the state in words and a chevron. A row or tile opens its page in place: a way back named after the page, the title, and the content, never another fold. Pick between looks with something drawn (a font in itself, a theme's icon, `LookPreview`), not a menu.
- **Settings banner** (`SettingsBanner`, `components/banner/`): Plan and billing, Fleet, Storage and Recovery key open on one. Its tone says the state (`--banner-*`), its title says it in words, and its picture is `aria-hidden` and never the only place a fact is. Under 520px the picture fades back behind the words.
- **Sub page** (`SettingsSubPage`): one level inside a page (Storage > Idle worktrees, Sync > Recovery key), for what would have been a dialog or a fold. Its way back is named after the page, and going back gives the focus to the button that opened it.
- **Settings panel** (`SettingsPanel`, `.settings-fold`): every other Settings page is a column of these, 20 apart. `--surface`, 16px corners, no border or shadow. The closed row is 48 tall: a 16px icon in `--ink-soft`, a 14/600 name, its state in 12px `--ink-faint` (`--warning-text` when it needs you) and a chevron. Say a state only when it is always true. The first panel of a page starts open, and opening one closes the other (`keepInPlace` holds the pressed row still). Sections inside get a 14/600 heading, except one named like its panel, which gets none.
- **Buttons in Settings and Fleet** (`.settings-panel .btn`, `.fleet-page .btn`, from 2026-12-24) are the composer's chips: a full pill, 28 tall (44 under a finger), 14 of padding, 12px label, the `--surface-2` wash and its one contact shadow; pointing at one lights it `--accent` on `--accent-soft`. The one primary in a panel is `--cta` with `--cta-ink`, 12/600, with no gradient, glow or edge. A small action beside a heading is `.btn-quiet`. **Deleting, removing, canceling a plan and leaving** is `.btn-quiet-danger`: faint words at the right end of its row, danger colour only on hover and focus; its confirming button is `.btn-confirm-danger`, also at the right, after the way out.
- **Buttons elsewhere**: slim. 28 tall, 12 of padding each side, 14/500 label, 8 radius. Never pad a `.btn` taller. One primary per view. Secondary is a neutral wash (`.btn` / `.btn-ghost`), not an outline. Destructive is words in `--danger-text` until the confirmation.
- **Tabs** (`QuietTabs`): the label in `--ink-soft`, the selected one in `--ink` on a wash pill that slides.
- **Fields** (`quiet-field`): no border at rest, a faint wash, the `--ring` halo and an accent edge on focus.
- **Switches** (`Toggle`, `quiet-switch`): one size everywhere, a 36x20 track and a 16px knob, faint off and accent on. Never draw a switch of your own: render `Toggle`, or put `quiet-switch` on a checkbox input or an `aria-hidden` span with `data-on`.
- **Empty list**: one faint line that says what is missing and where to add it. No illustration or dashed card inside a panel.
- **Removal**: anything that removes or reverts offers Undo in a toast instead of a confirm dialog, unless it cannot be undone.

## Copy

- One line per group, at most, in `--ink-faint`. Caveats go in a tooltip or the docs.
- Name things by what the user knows them as ("Acme · Team"), not an internal id.
- Never put a secret, key or token on screen.

## Building blocks

Use these instead of re-declaring markup (`components/primitives/`): `Group`, `Row`, `QuietTabs`, `Rule`, `StatusDot`, `Toggle`, `StatusIcon`, `WallMascot`, and the Gentleface icons. CSS utilities: `quiet-row`, `quiet-tab`, `quiet-field`, `quiet-rule`, `quiet-group-label` (`quiet-group-label-dense` in a popover), `quiet-switch`.

## Checklist for a screen

- [ ] No card, border or tile inside a view or popover, except the allowed objects.
- [ ] Spacing is 8 or 20 (4 only for coupled pairs); groups separated by `--q-group` and a label.
- [ ] At most one hairline, between sections of a different kind.
- [ ] Every size on the type ladder; no tracked caps; no third line on a row.
- [ ] One line of help at most; detail behind a tap or tooltip.
- [ ] Only controls that apply to the current context are shown.
- [ ] One primary button; plum only for intent; information in Petrol.
- [ ] Agent status uses `StatusIcon` or `WallMascot`; other status is a dot and a word with `-text` words.
- [ ] No hex, `rgb()`, Tailwind palette colour, `white`/`black` or token fallback in components.
- [ ] Control icons are Gentleface and play once on hover, focus or press.
- [ ] No circle, square or tinted plate behind any icon.
- [ ] Every action has a motion from the table; removals offer Undo.
- [ ] Checked in Light Nekko and Dusk, at 360px and desktop width.

## Migrating older screens

Older screens still use `card` tiles, bordered rows and filled pills. Move a screen over when you touch it: the card becomes a `Group`, bordered rows become `Row`, a pill becomes a dot and a word, an icon loses the circle or plate behind it. Reference screens already moved: the model picker, the Models page and its add-provider setup (`KeyFlow` for key-only providers), all of Settings (`SettingsSection`, `SettingRow` and `ChoiceList` in `components/SettingsSection.tsx`), the model library and change review.
