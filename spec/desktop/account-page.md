---
title: "Settings: one Account page, and your account on the rail"
area: desktop
---

# Settings: one Account page, and your account on the rail

`[implemented 2026-12-25 (#5762, #5763, #5764, #5765); desktop unit tests, and layout, menu and keyboard checks of the full App in a hidden renderer, dark and light, English and German, 1180, 780 and 400 wide. Not checked: the packaged app, the Local Web UI in a browser, and the live Nekko Cloud service]`

**User intent (Philip, 2026-12-24):** everything that belongs to you sits on one page. Someone with nothing set up sees what Sync and Fleet are for and can start with Nekko Cloud or a server of their own. The plan is something to appreciate, not a row to read. Deleting is quiet and to the right; the main action looks like the main action.

Designs (navbar A, settings C): [settings and navbar](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/settings-and-navbar-design-v2.html). Fleet's own introduction is designed separately and not built.

## Your account on the rail

**User intent (Philip, 2026-12-25):** the account and Settings belong inside the rail that expands, not floating below it. A divider sets the account apart as the last item, and Settings shows only at its right end, never as an item of its own. This replaces the two buttons under the rail's shape.

Implemented; desktop unit tests, and rest, open, menu, keyboard and short-window (780 x 560) checks of the full App in a hidden macOS renderer, dark and light, English and German. The packaged app, touch screens and the Local Web UI in a browser are not checked.

- Your profile's mark is the last row of the rail's shape, under a divider. The rail at rest shows only the mark. Open, the row has your name, one line about your account, and the gear for Settings at its right end.
- The gear is the one way to Settings on the rail. Tab reaches it while the rail is at rest, and focusing it opens the rail. While Settings is open the gear wears the active tile; at rest the mark's row wears it. On a touch screen, tapping the mark opens the rail and the gear with it.
- The row stays in view when a short window makes the destinations scroll. It cannot be dragged or hidden.
- Your mark opens a menu beside the rail, level with the row, so it never covers the destinations. The rail stays open while the menu is. The menu holds every profile (when there are two or more; `1` to `9` switches while it is open), Profile, Plan, Sync, Customization, Usage and limits, Send feedback. Arrows, Home and End move; Escape closes it and gives focus back; a click outside closes it.
- Signed in, a dot on the mark is green while sync is well and amber when it needs you.
- This replaces the profile switcher window. Making and editing a profile is in Settings > Account > Profiles.
- Phones keep their bottom tabs.

## The page

Account replaces the pages Profile, Help out the Nekko Team, Nekko Cloud and Storage. From the top:

1. **Membership card.** Signed out: "Nekko on this computer, free", how long you have used it, and Sign up or sign in. Signed in: the plan, your name, how long you have been a member, chats kept safe and devices; on Enterprise, people and computers; on a trial, the days left. Pro and Enterprise have a colour each. **Edit** opens the profile panel with the display-name editor ready.
2. **Milestones.** Twelve firsts (first chat, first automation, 50 chats, a month in, first fleet and so on). Worked out from what is on this computer, kept in the browser's storage and never sent. One reached stays reached. No streaks, points or reminders. Hide puts the row away.
3. **Your cat** (2027-01-01, #6338): the twelve cats, picked here. The one you pick hops.
4. **Pages**, [each opening in place](settings-section-nav.md#pages-with-pages-inside-and-a-live-example-6338) since 2027-01-01 (they were panels). Sync, Fleet and Plan and billing are pictures under the card; the rest are rows, each with its state in words:

| Panel | Holds | Anchor |
| --- | --- | --- |
| Plan and billing (signed in) | [The plan's state, what you have, how you pay](#plan-and-billing), invoices | `settings-plan` |
| Sync | The sync settings, or the invite | `settings-cloud` |
| Fleet | The fleet's computers and people, or the invite | `settings-fleet` |
| Server | Nekko Cloud or your own server, and what runs where | `settings-hosting` |
| Your profile (Profiles when enabled) | When signed in, show the editable account display name, sign-in email, device count and Sign out for this device. Follow with profile appearance or profile cards, then About you | `settings-profile` |
| Storage | [Storage](storage-settings.md), here and in Nekko Cloud | `settings-storage` |
| Privacy and data (signed in) | Email preferences, download, session management and account closure | `settings-data` |
| Help out the Nekko team | Usage reports, the GitHub star | `settings-support` |

Signed out, Sync's invite also sits under the pictures. Old links and the command palette open the panel their target moved to. Search in Settings opens every panel.

**Sync** opens on a banner: its state, devices, chats and storage, and a cat for each device up to three, awake, waiting or asleep with the state. Under it your devices stand side by side, each joined to Nekko Cloud, with packets running both ways while it syncs.

## Banners, and pages inside (2027-01-01)

`[implemented; desktop unit tests, and each page in the full App in a hidden renderer: dark, light, 1100 and 360 wide, with recordings of the motion. Not checked: the packaged app, the Local Web UI in a browser, a real account or payment]`

**User intent (Philip, 2026-12-31):** build Storage, Fleet, Recovery key (checked group by group) and Plan and billing as designed, with a pretend billing connection, and motion chosen for each change. Design: [settings and navbar v6](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/settings-and-navbar-design-v6.html).

**Fleet.** The banner shows up to three of the fleet's computers, lit when online, with people and models counted. Sharing this computer puts it on the shelf. Opening a chat sends a parcel to that computer until it is open. An invitation has a banner of its own. A new fleet is named in place, starting from "Home". Roles are a two-way switch, Member or Admin.

**Recovery key** is a page in Sync, not a dialog. Save it (print the kit, or copy it; the page asks you to check the file, since the app is not told whether a download was kept), then type it back: each of the eleven groups turns green or red as it is filled, and a paste fills them all. That check compares with the key the page still holds in memory, which is dropped once the key is confirmed, on sign-out, and when the app closes. After that, **Check my key** can only say whether the whole key is right, because this computer keeps no copy. The engine has the last word either way.

### Plan and billing

One page for every state: Free, trial, active, payment failed, ending and ended. Each has its own banner and one next step.

- **Trial**: a cat walks along the days. Green days are the extra ones a card adds.
- **How you pay**: Monthly or Yearly, with what the switch costs today shown before you confirm; the card, drawn as a card; billing details; invoices, which load by themselves.
- **Cancel** and **Keep my plan** are on the page, and so is withdrawal where the law gives it.
- The next charge and what a switch costs are the service's own totals, tax included, worked out as the invoice is. Confirming a switch sends the total that was shown, and the service refuses it (`quote-changed`) if that is no longer what it would charge. The price beside them is the plan's.
- Every price comes from the service. None is written in the app.
- **Ended**: the service gives one trial to an account and cannot restart an ended plan yet, so the page offers nothing it cannot do. `trialAvailable` on `GET /v1/billing/account` tells an ended account from a new one after the notice expires. It is null until the email is verified, so nobody can learn whether an address that is not theirs had a trial.

**Pretend billing.** Settings > Developer > **Open a state** has a Billing entry for each state. It opens this page with a pretend account that lives in the window's memory: every button works, the amounts are made up, and nothing is sent, charged or kept. **Restore** ends it. A pretend plan never unlocks anything.

## Invites

Without an account, Sync and Fleet each show a picture, one sentence, three reasons and one primary button. Sync offers Nekko Cloud only and never implies otherwise: **a server of your own can't run Sync yet**. Fleet also offers your own server. Signed in on a plan without them, the button shows plans instead, only where billing is on.

## Buttons

Settings uses the composer's chip style. One primary for each panel. Deleting, removing, canceling and leaving are faint words at the right, red only on hover or focus, and still confirm. See [the design system](../../docs/design-system.md).

## Privacy and safety

`GET /v1/account/profile` now also returns when the account was made (`createdAt`), to its owner only; an older service leaves it out and the card does without. No setting, default, permission or confirmation changes, and nothing new is sent.

Since 2026-12-31 it also carries the profile's `look` (name, colour and icon), so they are the same on every signed-in device: [Profiles](../platform/profiles.md).
