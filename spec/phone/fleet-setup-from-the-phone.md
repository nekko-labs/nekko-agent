---
title: "Fleet setup from the phone (2026-12-25)"
area: phone
---

# Fleet setup from the phone (2026-12-25)

`[implemented 2026-12-25 on the computer, iPhone and Android, #5794: unit-tested on each side, the daemon with a stand-in app; not yet between a real phone and a real computer]` Design: [fleet-introduction-design-v2](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-introduction-design-v2.html).

## User intent

Philip (2026-12-25): *"setup now on my computer", then it can show available computers and directly trigger opening up the setup on that machine. if no computers available (from the phone), tell them, they need to install nekko agent on a machine, then open up fleet.*

Fleet is set up on a computer, where the models and the other computers are. The phone gets the person there.

## What the user sees on the phone

The same on iPhone and Android.

- **Computers** opens with *Put every computer to work* and **Set up now on my computer**, while the connected computer shows Fleet (`experimental.fleet`). At launch it always shows (`FleetSetup.launched`, `FLEET_LAUNCHED`).
- **Set up on which computer?** lists every computer, the ones that can open it first: *Nobody is using it*, *In use. It gets a notification*, *Online* (it didn't say), *Connecting…*, *Not connected. Wake it to use it*. The last two can't be picked. One that refuses because it is too old turns to *Update Nekko Agent there first*. The list is read again every 10 seconds.
- **After picking**, what the computer said it showed: *It's open on Spare PC*, or *Spare PC got a notification*, with **Open it again** and **Pick another computer**. If it could not be shown, why, on the list.
- **No computer paired, or Use a computer that is not here**: *First, a computer*, the three steps (install Nekko Agent, sign in with the same account or pair, open Fleet there and choose **Set up**), **Share the download link** and **Pair a computer**. It turns into the list when a computer appears.
- Asking goes over that computer's own link. The computer the phone is on doesn't change.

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
