---
title: "Incognito chats: lifetime, where they run, and how far they reach (planned)"
area: chat
---

# Incognito chats: lifetime, where they run, and how far they reach

`[planned 2026-12-12; nothing here is built yet]` Tracking: [#4752](https://github.com/nekko-labs/nekko-agent/issues/4752) (lifetime), [#4753](https://github.com/nekko-labs/nekko-agent/issues/4753) (scenario 3), [#4754](https://github.com/nekko-labs/nekko-agent/issues/4754) (reach slider).

## User intent

Philip, 2026-12-12:

> incognito chats should close after they are no longer opened in a window. I'm also considering if we can have the chat stay only on the device but let it run from whatever machine it was sent to. (scenario 1 - cloud model: so send from desktop to claude, no syncing to other fleet/paired devices or hitting nekko cloud. scenario 2: run locally on current machine - no syncing or cloud needed. internet only if the model is allowed it. scenario 3 - run on another fleet device, but the chat only stays on the machine the user is prompting from) we should document this

> also, we need an option to allow a chat to access the internet from the agent, but it's not synced off of the machine. Basically, a local-network only, this machine only, or internet slider option.

## Today (for contrast)

- An incognito chat never syncs, reads no memory notes, writes no audit trail, keeps file-recovery originals in memory only, cannot start sub-agents, and never shows in the chat finder.
- Its transcript is still saved in the sessions folder like any chat, and it stays in the Agents panel after its window closes.
- Internet access is one switch: on, or off (Offline: local model, online tools, connectors and MCP off). A cloud model locks it on.
- Whether a chat syncs is tied to Incognito and the per-chat Sync switch, not to whether it may use the internet.

## Two separate questions

A chat answers two questions, and the controls must keep them apart:

1. **Where the chat lives**: which devices keep its transcript. Incognito answers this.
2. **How far the agent reaches**: what network its model and tools may use. The reach slider answers this.

An incognito chat may still use the internet, and a chat with internet access may still stay on one machine.

## An incognito chat looks incognito

`[implemented 2026-12-12; renderer unit test and a hidden desktop capture; phone protocol tests on iOS and Android, phone rows not yet captured]` User intent (Philip, 2026-12-12): "an incognito chat should show the incognito icon for the chat's icon."

- In the desktop and Local Web UI Agents panel, an incognito chat's row shows the incognito hat where the chat, coding or project icon would be.
- On iPhone and Android the chat list shows the hat before the title (their rows lead with the status icon, as before). Both apps draw the desktop's own icon.

## Incognito lifetime: the chat ends when its last window closes

- An incognito chat exists only while a window shows it: a desktop chat pane, a wall window, a Local Web UI tab, or a phone chat screen on the device that started it.
- Its transcript is held in memory by the engine and never written to the sessions folder. Quitting the app, a restart or a crash ends it.
- When the last window showing it closes, the chat is gone: removed from the Agents panel, its in-memory transcript, file-recovery originals and pictures dropped. Nothing is left to reopen.
- If a reply is still running, closing the last window asks first: "End this incognito chat? The reply stops and the chat is deleted." Cancel keeps the window open.
- Moving an incognito chat between windows (pane to wall window, for example) is not a close; the chat ends only when no window shows it.
- Turning Incognito on for a saved chat deletes its saved copy at once (today it only stops new writes); turning it off saves the chat from then on like any other.

## Where an incognito chat runs: three scenarios

In all three, the transcript stays on the **prompting device** (the one whose window shows the chat). No other paired device or fleet computer lists it, and nothing goes to Nekko Cloud storage.

| | Scenario | Model runs | Agent runs | What leaves the prompting device |
| --- | --- | --- | --- | --- |
| 1 | Cloud model from this desktop | The provider (for example Claude) | This desktop | The request to the provider, under the provider's own retention. Nothing to the fleet, paired devices or Nekko Cloud. |
| 2 | Everything on this machine | A local model on this machine | This machine | Nothing, unless the reach slider allows the network (below). |
| 3 | On another fleet computer | Wherever that computer runs it | The other fleet computer | Each turn travels over the existing end-to-end encrypted computer link (LAN, tailnet or Relay, which sees only ciphertext). |

Scenario 3 rules:

- The running computer holds the chat in memory only while it runs it: never saved there, never shown in its own Agents panel or to its other paired devices, never synced.
- It drops the chat when the prompting device closes the last window or the link has been gone for 5 minutes. A running reply then stops.
- Files the agent writes in that computer's workspace are ordinary workspace writes and stay there (as today, Incognito does not undo workspace writes).
- If the computer is too old to hold an incognito chat in memory, sending refuses with "Update <computer> to run incognito chats there" instead of falling back to a saved chat.

## How far the agent reaches: a three-stop slider

Replaces the Internet access switch (desktop, Local Web UI, iPhone, Android) with one control, per chat:

| Stop | Model may use | Tools, connectors and MCP may reach |
| --- | --- | --- |
| **This machine** | A model on this machine | Nothing beyond this machine (today's Offline) |
| **Local network** | A model on this machine or a Model Server on the local network | This machine and private-network addresses (LAN, link-local, tailnet); no public internet |
| **Internet** | Any model the chat allows, cloud included | Anything (today's default) |

- The slider is independent of Incognito and Sync: an incognito or unsynced chat can sit at Internet, and that never makes it sync.
- A cloud model needs Internet; with one picked, the lower stops are disabled with the reason, as the switch is today.
- The stop is saved per chat, travels with saved modes (Local only becomes **This machine**; Cloud only and Fusion stay **Internet**) and follows the existing rule that raising or lowering it from a phone or another computer needs the same proof as changing Offline.
- Existing chats map `offline: true` to This machine and `offline: false` to Internet.

## Boundaries

- The slider limits what Nekko's model calls, built-in web tools, connectors and MCP servers may reach. A shell command the agent runs outside the Sandbox is a process on the machine and is not network-filtered; the Sandbox is what enforces reach for shell work. The slider's info text says so.
- Incognito keeps the chat off other devices and out of Nekko's own storage. It does not hide anything from a cloud provider, the operating system, or files the agent writes.

## Acceptance criteria

- Closing the last window of an incognito chat removes it from every list on that device, and a restart shows no trace of it in the sessions folder.
- No incognito transcript, title or summary ever reaches another paired device, a fleet computer's own lists, or Nekko Cloud, in any scenario.
- Scenario 3 works with the running computer's sessions folder unchanged before and after the chat.
- At **Local network**, a web tool or MCP call to a public address is refused with a message naming the slider; a call to a LAN Model Server works.
- An incognito chat at **Internet** can use web tools and still never syncs.

## Open questions for Philip

1. Phone as the prompting device: should an incognito chat started on the phone against a computer (scenario 3 from the phone) be allowed, or desktop-only first?
2. Should a running reply survive closing the window for a short grace period (so a misclick is recoverable), or stop at once after the confirm?
3. Should **Local network** also keep the computer link off the Relay (LAN and tailnet only) for scenario 3?
