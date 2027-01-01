---
title: Say why before Windows or macOS asks about network access
area: platform
---

# Say why before Windows or macOS asks about network access

**Intent** `[product owner, 2026-12-27]`: whenever a permission prompt is about to appear, the person knows first that it is coming and what it is for. On a new install Windows Firewall asked twice, about "Nekko Agent" and "Nekko Agent Service", with nothing on screen to explain either `[Windows implemented 2026-12-27; macOS implemented 2026-12-27, not yet seen on a Mac]`.

**Why Windows asks:** once for each program that opens a port beyond this computer and has no firewall rule. Two programs do, and only for features that are on:

| Name in the prompt | Feature |
| --- | --- |
| Nekko Agent | **Relay on this computer** (paired phones over Tailscale or Wi-Fi) |
| Nekko Agent Service | **Visible on this network** and finding computers nearby, the **agent server** set to a network address, the **Model Server** set to the network |

A saved switch opens its port at launch, so a reinstall at a new path, or settings that came with the data folder, brings the prompts at startup.

- **Hold, explain, then open.** While Windows has no answer for a program, the features it serves do not open their port. The app shows **Windows will ask about network access**: how many times it asks, and one row for each name with what is on. **Continue** opens the ports, and Windows asks. **Not now** (also Escape) leaves them closed and is remembered until the feature is switched off and on.
- **Only when it is true.** The window opens only for a feature that is on and would make Windows ask, so most people never see it. This is what the startup card removed on 2026-12-20 got wrong: it showed to everyone, before setup, whether or not Windows was going to ask. It waits for setup and the updates pop-up to close, and the auto-update question waits for it.
- **Turning a feature on** shows the window at that moment. **Use Tailscale** waits for the answer and then finishes.
- **While held,** the feature's row says so with **Review**, which opens the window again. The agent server and the Model Server keep working on this computer only. Nothing else is affected.
- **Any answer counts.** Allowed or blocked, Windows does not ask again for that program, so nothing is held. If the rule disappears (a new install path), the window comes back before the new prompt.
- **No prompt after all.** If Windows still has no rule 30 seconds after Continue (another firewall is in charge), that program is never held again.
- **Read only.** The service reads the firewall's switches and rules from the registry, which needs no administrator. It never adds, changes or removes a rule, and Windows owns the decision.

Linux does not ask, so nothing is held there.

## macOS

macOS 15 and later ask once for the whole app ("Nekko Agent"; the service counts as the app), and only for **reaching out** to the local network. Accepting connections never asks ([Apple TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)), so the relay, the agent server and the Model Server are not held. What is held:

- **Visible on this network** and finding computers nearby.
- **CI runners** asking the router for its public address. Until Continue, no job starts, because jobs must be kept away from that address; the runner's card says so.

The same window, buttons and rules apply, as **macOS will ask about your local network**. What differs:

- **Remembered.** An app cannot read macOS's answer, so one Continue is saved and nothing is held after it. Someone who had one of these on before this version has already answered and is not asked to read it.
- **Refused.** When macOS keeps the app off the network, **Visible on this network** and the nearby search say so and name the switch: System Settings › Privacy & Security › Local Network. The announcement is tried again every 5 seconds, so allowing it later works without a restart.
- **macOS's own prompts carry a reason** for the local network, the microphone, and the Desktop, Documents and Downloads folders (`Info.plist`). This also covers what is not held: a model server on another computer in the network, or a paired computer.

The Permissions page in the [v9 setup design](../brand/first-run-setup.md) is not built. Setup asks for nothing (2026-12-21), and each permission is explained when it is first needed.

**Code:** `crates/nekko-net/src/ask.rs` (what is held), `crates/nekkod/src/network_ask.rs` (when, and the answer, in `network-ask.json`), `apps/desktop/src/renderer/networkAsk.tsx` and `components/NetworkAskDialog.tsx`.

**Verification:** unit tests cover holding, both answers, the rule reader, the relay start that waits, and what macOS holds and remembers. Not verified: the real prompts on a Windows account with no rules, since that needs a clean machine; and on a Mac, the prompt, its reason text, and the refusal message (it relies on macOS answering "no route to host", which Apple does not document).
