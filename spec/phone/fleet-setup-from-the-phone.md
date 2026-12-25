---
title: "Fleet setup from the phone (2026-12-25)"
area: phone
---

# Fleet setup from the phone (2026-12-25)

`[the computer's side implemented 2026-12-25, #5794: the daemon, the phone gate and the desktop app are unit-tested, the daemon with a stand-in app; not yet between a phone and a computer. The phones' screens are planned]` Design: [fleet-introduction-design-v2](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-introduction-design-v2.html).

## User intent

Philip (2026-12-25): *"setup now on my computer", then it can show available computers and directly trigger opening up the setup on that machine. if no computers available (from the phone), tell them, they need to install nekko agent on a machine, then open up fleet.*

Fleet is set up on a computer, where the models and the other computers are. The phone gets the person there.

## What the user sees on the computer

- **Nobody is using it** (no key, mouse or touch for a minute): Nekko Agent's window comes forward on the Fleet page's setup, which says *Opened from your phone*. A setup already under way stays at its step.
- **Someone is using it, or it can't be told** (no input to read): a notification, *Set up Fleet on this computer?*, *Asked from your phone*. Clicking it opens the setup. Nothing takes over their screen.
- **The Fleet page is switched off there** (Settings > Developer > Experimental, until launch): the app says where to turn it on.

## How it works

- `fleet:openSetup` is a phone channel of the **agent** class: it needs the phone's Change switch and is in the activity log. It carries nothing (the phone's arguments are dropped) and changes nothing; the person sets Fleet up on the computer.
- The daemon can't see the desktop app. It publishes `fleet:setupAsked` `{ id, open }`, and the app's main process answers `fleet:setupShown` `(id, 'window' | 'notice' | 'muted')` within 5 seconds. The phone gets `{ shown }`, so it says *opened* or *sent a notification* only when that happened.
- It is an error, in words, when the app's window isn't running there, or when someone is using the computer and its notifications are off.
- `fleet:setupShown` is not a phone channel. `settings:get` tells a phone whether the computer shows Fleet (`experimental.fleet`, read only).

## Not built

- The phone following the steps as they are done on the computer.
- Waking a computer that is asleep.
