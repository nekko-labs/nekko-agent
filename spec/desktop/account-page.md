---
title: "Settings: one Account page, and your account at the foot of the rail"
area: desktop
---

# Settings: one Account page, and your account at the foot of the rail

`[implemented 2026-12-25 (#5762, #5763, #5764, #5765); desktop unit tests, and layout, menu and keyboard checks of the full App in a hidden renderer, dark and light, English and German, 1180, 780 and 400 wide. Not checked: the packaged app, the Local Web UI in a browser, and the live Nekko Cloud service]`

**User intent (Philip, 2026-12-24):** everything that belongs to you sits on one page. Someone with nothing set up sees what Sync and Fleet are for and can start with Nekko Cloud or a server of their own. The plan is something to appreciate, not a row to read. Deleting is quiet and to the right; the main action looks like the main action.

Designs (navbar A, settings C): [settings and navbar](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/settings-and-navbar-design-v2.html). Fleet's own introduction is designed separately and not built.

## The foot of the rail

- Two buttons under the rail's shape: your profile's mark, and the gear for Settings. Pointing at either, or focusing one, widens them into one surface with your name and one line about your account. Settings and Send feedback are no longer rows in the rail's shape.
- Your mark opens a menu above it: every profile (when there are two or more; `1` to `9` switches while it is open), Profile, Plan, Sync, Customization, Usage and limits, Send feedback. Arrows, Home and End move; Escape closes it and gives focus back; a click outside closes it.
- Signed in, a dot on the mark is green while sync is well and amber when it needs you.
- This replaces the profile switcher window. Making and editing a profile is in Settings > Account > Profiles.
- Phones keep their bottom tabs.

## The page

Account replaces the pages Profile, Help out the Nekko Team, Nekko Cloud and Storage. From the top:

1. **Membership card.** Signed out: "Nekko on this computer, free", how long you have used it, and Sign up or sign in. Signed in: the plan, your name, how long you have been a member, chats kept safe and devices; on Enterprise, people and computers; on a trial, the days left. Pro and Enterprise have a colour each.
2. **Milestones.** Twelve firsts (first chat, first automation, 50 chats, a month in, first fleet and so on). Worked out from what is on this computer, kept in the browser's storage and never sent. One reached stays reached. No streaks, points or reminders. Hide puts the row away.
3. **Panels**, [one open at a time](settings-section-nav.md#pages-of-panels-5880), each with its state in words on its closed row:

| Panel | Holds | Anchor |
| --- | --- | --- |
| Plan and billing (signed in) | What the plan includes, then billing | `settings-plan` |
| Sync | The sync settings, or the invite | `settings-cloud` |
| Fleet | The fleet's computers and people, or the invite | `settings-fleet` |
| Server | Nekko Cloud or your own server, and what runs where | `settings-hosting` |
| Profiles | A card for each profile, then About you | `settings-profile` |
| Storage | [Storage](storage-settings.md), here and in Nekko Cloud | `settings-storage` |
| Privacy and data (signed in) | Name, email preferences, download, devices, leaving | `settings-data` |
| Help out the Nekko team | Usage reports, the GitHub star | `settings-support` |

Signed out, Sync starts open. Old links and the command palette open the panel their target moved to. Search in Settings opens every panel.

## Invites

Without an account, Sync and Fleet each show a picture, one sentence, three reasons and one primary button. Sync offers Nekko Cloud only and never implies otherwise: **a server of your own can't run Sync yet**. Fleet also offers your own server. Signed in on a plan without them, the button shows plans instead, only where billing is on.

## Buttons

Settings uses the composer's chip style. One primary for each panel. Deleting, removing, canceling and leaving are faint words at the right, red only on hover or focus, and still confirm. See [the design system](../../docs/design-system.md).

## Privacy and safety

`GET /v1/account/profile` now also returns when the account was made (`createdAt`), to its owner only; an older service leaves it out and the card does without. No setting, default, permission or confirmation changes, and nothing new is sent.
