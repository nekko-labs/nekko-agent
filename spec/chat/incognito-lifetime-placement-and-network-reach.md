---
title: "Incognito chats: lifetime, where they run, and how far they reach (planned)"
area: chat
---

# Incognito chats: lifetime, where they run, and how far they reach

`[planned 2026-12-12; only what is marked implemented is built (#4767, #5018)]` Tracking: [#4752](https://github.com/nekko-labs/nekko-agent/issues/4752) (lifetime), [#4753](https://github.com/nekko-labs/nekko-agent/issues/4753) (scenario 3), [#4754](https://github.com/nekko-labs/nekko-agent/issues/4754) (reach slider).

## User intent

Philip, 2026-12-12:

> incognito chats should close after they are no longer opened in a window. I'm also considering if we can have the chat stay only on the device but let it run from whatever machine it was sent to. (scenario 1 - cloud model: so send from desktop to claude, no syncing to other fleet/paired devices or hitting nekko cloud. scenario 2: run locally on current machine - no syncing or cloud needed. internet only if the model is allowed it. scenario 3 - run on another fleet device, but the chat only stays on the machine the user is prompting from) we should document this

> also, we need an option to allow a chat to access the internet from the agent, but it's not synced off of the machine. Basically, a local-network only, this machine only, or internet slider option.

## Today (for contrast)

- An incognito chat never syncs, reads no memory notes, writes no audit trail, keeps file-recovery originals in memory only, cannot start sub-agents, and never shows in the chat finder.
- Its settings (title, mode, model, queue) are a file in the sessions folder like any chat's, and it stays in the Agents panel after its window closes.
- Its transcript is held in memory by the engine and never written to that file (see below). A transcript saved before Incognito was turned on stays on disk as it was.

### The transcript is held in memory (#4767, 2026-12-12)

User report: an incognito chat on a local model lost the prompt sent while the model loaded, and none of a 25-minute turn's replies or tool calls were kept. Cause: a turn deliberately skipped every save of an incognito chat, but nothing else kept the transcript either. Every read of the chat (a window reloading it, the phone, the next turn's history) came from the file, which never had it. The pane showed the sent prompt only until that send ended, and the next turn started with no history. A queued prompt was the exception: claiming it wrote the whole transcript to disk, so the chat's file held two later prompts and nothing else.

Now, while the engine runs:

- Each turn's prompt, replies, tool calls and results are held in the engine's memory from the moment the turn saves its prompt (before the model is called or loaded), at every step, and at the end of the turn. Any read of the chat (`session:get`, the window, the Local Web UI, the phone's message pages, MCP `get_session`) returns the held transcript, and the next turn sends it to the model as history.
- Nothing in that transcript is written to the sessions folder: neither by a turn's saves, nor when a queued prompt is claimed (the claim writes the queue and the chat's settings, keeping whatever transcript the file already had), nor by an image turn, nor by any other save of the chat. A reply that was already running when Incognito was turned on keeps saving until it ends, as before; the next turn is held.
- A steering message that arrives during a turn's last model call is queued to run next, as in any chat, instead of being dropped.
- Turning Incognito off writes the held transcript into the chat's file at that moment, and the chat saves like any other from then on. Deleting the chat drops the held copy.
- A restart, a crash or quitting the engine ends the held transcript: the chat reopens with only what its file had. That is the intended incognito lifetime; the window-close lifetime below is still planned.

`[implemented 2026-12-12; nekko-store unit tests and a daemon test that sends while the model hangs (as a load does), sends a queued retry at once, and checks reads, the next model call and the file. Not yet watched in the desktop app with a real local model.]`

Still true until the planned work below lands: the held transcript is readable by any client of this engine that can read its chats (a paired phone included), and the chat's settings file stays in the sessions folder after the window closes.

### Claude Code saves nothing either (#5018, 2026-12-15)

`[implemented 2026-12-15; unit tests, a daemon test on a fake claude, and the flags tried on the real Claude Code 2.1.346. Not yet watched in the desktop app.]` ([decision 0184](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0184-incognito-claude-code-chats-run-unsaved.md))

User report: an incognito chat on Claude Agent was still saved by Claude Code in its own projects folder, and Claude Code's auto-memory was still read.

- An incognito chat's Claude Code runs with no saved session and no auto-memory. The user's `CLAUDE.md` files are instructions, not memory, and still load.
- Its process holds the only copy of what Claude Code knows of the chat, so it is not ended after 5 idle minutes as other chats' are. Until now an incognito chat on a Claude plan forgot everything after that pause.
- Model, permission mode and effort changes reach the running process. Turning Incognito on replaces a process that saves; what that one saved before stays on disk.
- Turning Incognito off saves the chat in Nekko and keeps the process. Claude Code's own copy of the incognito part is never written.
- Changing folders, worktree or Claude account, a crash or a new sign-in starts a new process. It gets the chat's latest turns where the Claude policy allows `context_note`, and nothing on a Claude plan.

### The provider still keeps what it receives (#5018, 2026-12-15)

`[implemented 2026-12-15 on desktop and the Local Web UI; unit test]` User intent (Philip, 2026-12-15): "I would add a recommendation to use a local model to avoid them retaining your data."

- Claude Code has no per-chat equivalent of a provider's "temporary chat", so Nekko cannot ask for one.
- On a cloud model, Incognito's explanation (its hover text, the Mode panel's info and the permissions menu's info) says: "Your model provider still receives what you send and keeps it under its own rules. To avoid that, use a local model." On a local model it says nothing about providers.
- The phones show no explanation under Incognito yet ([#5019](https://github.com/nekko-labs/nekko-agent/issues/5019)).

### Internet access and sync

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
- **Undo, not a confirm** (Philip, 2026-12-12: "short grace period, maybe an undo toast that goes away after a few seconds"). Closing the last window, or switching that window to another chat, hides the chat at once and shows a toast, "Incognito chat closed", with **Undo** for 5 seconds. Undo reopens it where it was, transcript and running reply intact. A running reply keeps going during those seconds; when the toast goes away, the reply stops and the chat is deleted.
- **A warning the first time.** The first time on a device that someone switches away from (or closes) an incognito chat, a one-time notice says first: "Incognito chats go away when you leave them. Switching to another chat will close this one." with **Switch** and **Stay**. After that, only the undo toast shows. Settings > Privacy can show the notice again.
- Moving an incognito chat between windows (pane to wall window, for example) is not a close; the chat ends only when no window shows it.
- Turning Incognito on for a saved chat deletes its saved copy at once (today it only stops new writes); turning it off saves the chat from then on like any other.

## Where an incognito chat runs: three scenarios

In all three, the transcript stays on the **prompting device** (the one whose window shows the chat). No other paired device or fleet computer lists it, and nothing goes to Nekko Cloud storage.

| | Scenario | Model runs | Agent runs | What leaves the prompting device |
| --- | --- | --- | --- | --- |
| 1 | Cloud model from this desktop | The provider (for example Claude) | This desktop | The request to the provider, under the provider's own retention. Nothing to the fleet, paired devices or Nekko Cloud. |
| 2 | Everything on this machine | A local model on this machine | This machine | Nothing, unless the reach slider allows the network (below). |
| 3 | On another fleet computer | Wherever that computer runs it | The other fleet computer | Each turn travels over the existing end-to-end encrypted computer link, on the routes the reach slider allows (below). |

Scenario 3 rules:

- **Any device can be the prompting device**, phones included (Philip, 2026-12-12: "scenario three is from any device including phones"). A desktop, the Local Web UI, an iPhone or an Android phone can start an incognito chat on any computer it reaches; the transcript then lives only in that device's memory. On a phone, the app being closed by the system counts as leaving the chat: the undo toast shows if the app comes back within its 5 seconds, otherwise the chat is gone.
- **The reach slider picks the route** (Philip: "scenario 3 can use the relay and should be determined by the connectivity selection"). At **Internet** the link may use any route, the Relay included (it sees only ciphertext). At **Local network** it uses LAN or tailnet only, never the Relay; with no such route, sending says the computer is not on the local network. At **This machine** the chat cannot run on another computer, and the computer picker says why.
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
- Undo within 5 seconds of leaving an incognito chat brings it back with its running reply; after 5 seconds it is gone. The first-time notice shows once per device.
- An incognito chat started from an iPhone or Android phone on a computer runs there and leaves no trace on that computer or the phone's storage.
- At **Local network**, scenario 3 never uses the Relay; at **This machine**, another computer cannot be picked.
