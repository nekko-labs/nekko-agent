# Simulators in use

When an agent builds or tests a phone app it boots an iOS simulator or an Android
emulator. A booted simulator keeps using CPU and memory after the agent's command ends,
and it is easy to lose track of. Nekko Agent shows every booted simulator, which chat
is using it and what it costs, and lets you stop it.

## Testing an app

Nekko's agents and Claude Code are told to try a change to a phone app on a simulator or
emulator you have installed, when it affects how the app looks, behaves or performs. They
ask before installing one. Other agent apps don't get this instruction.

If a reply changed a phone screen and used no simulator or emulator afterwards, it ends with
**Screen changed, not tested on a device**. **Test it** asks the agent to. Nekko Agent
notices this itself, for every kind of agent, on a computer that has a simulator or
emulator for that app. It doesn't see files changed by a shell command.

For a full test, type **/test-app** in the message box and say what to test. The agent uses
the app as a person would, on iPhone, Android or the web, and reports what passed, what
failed and what it could not check. It doesn't fix anything unless you ask.

A simulator runs on your computer's processor. It shows freezes and whether a change
helped, but not how fast the app will be on a phone, or how it affects the battery. Check
those on a real one.

## Where you see them

Open **Running** in the Agent board's monitor dock or click the monitor chip elsewhere.

- **Agents**: expand a chat to see the booted devices it last used alongside its
  processes. Last use doesn't mean the device belongs exclusively to that chat.
  **Test harnesses** lists recognized runners across chats. Click a chat name to
  open it. Runners without a known chat still appear here. **Nekko** keeps its
  own processes separate: expand Git manager or Connections to see the details.
- **Simulators**: every booted device, its
  CPU, the chat that last used it ("used by iPad tests, 2 min ago", which opens that
  chat) or "idle 9 days" when nothing has touched it, and how long it has been up.
  Click the group's name to fold it to one line (the count and total CPU); it stays
  folded until you unfold it.
- **In the chat**: when the chat's agent starts on a simulator, a **Simulator** panel
  opens at the top of the chat's Agent Monitor with a live view of the screen. It opens
  once per simulator; close it and it stays closed until the agent moves to another one.
  A line above the message box ("iPhone is running · 40% CPU · Show") brings it back.

## One device per chat

Nekko's own agents can reserve a simulator, and so can Claude Code where Nekko's tools are
allowed for its sign-in. No other chat's commands can reach a reserved device.

- The row says **reserved by** and the chat. **Take back** ends the reservation and shuts
  the device down; the agent is told if it tries to use it again.
- The agent can look at its device's screen, in dark mode or with the largest text. The
  picture goes to the chat's model, like any picture you attach.
- When the computer already runs as many as it allows, chats wait in line under the list.
- A reservation ends when the agent gives the device back, or after 15 minutes without use
  (or your Auto shutdown time). Nekko Agent then removes the apps the agent installed,
  resets the device's settings and shuts it down.
- iOS devices are ones Nekko Agent makes and keeps for this, named `Nekko-Pool-...`. Your
  own simulators are never given out. An Android reservation runs a throwaway copy of one of
  your virtual devices, so nothing the agent does there is kept.
- Commands inside a script file aren't checked.

## Stopping one

- **Shut down** stops a simulator. For an iOS simulator, **Undo** boots it again for a
  few seconds afterwards.
- **Open** opens the chat that is using the simulator and, for an iOS simulator, its
  window in Xcode's device app (DeviceHub from Xcode 27, Simulator before it). For an
  emulator with no window it opens the chat only.
- **Auto shutdown** (under the list) stops simulators an agent used once no agent has
  touched them for 5, 15 or 30 minutes, 1 hour or 4 hours and they are nearly idle. It
  is off by default, and it never stops a simulator you booted yourself.
- **Most at once** (under the list) is how many simulators may be booted before an agent is
  refused another: automatic (the default), 1, 2, 3, 4 or no limit. Automatic follows your
  computer: one for every 4 processor cores and 16 GB of memory (8 GB on Windows and Linux), whichever allows fewer, and
  always at least one. The agent is told what is booted and to wait; nothing already booted is shut down. Ones you booted count too, and you can always
  boot more yourself.
- **Quitting Nekko Agent** shuts down every simulator and emulator an agent used, so
  none are left running once the agents that booted them have stopped. A simulator you
  booted yourself stays running. Quitting waits a few seconds at most for this.

## Turning the panel off

Set `simulatorPanelAutoOpen` to `false` in settings to keep the Simulator panel from
opening by itself. The status line and the Hardware monitor still show.

## Privacy and limits

- Everything stays on this computer. Screenshots for the live view are taken while the
  panel is on screen and are not saved. A paired phone cannot see or stop simulators.
- iOS simulators need Xcode on a Mac. Android emulators are shown on macOS and Linux.
- Which chat is using a simulator is worked out from the commands its agent ran. A
  simulator started outside Nekko Agent shows with no chat.
