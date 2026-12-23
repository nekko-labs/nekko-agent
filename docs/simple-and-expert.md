# What shows

On the desktop and in the Local Web UI, every piece of a chat has its own switch: on or off. There are no modes to pick between. Everything still works whichever pieces you hide; a switch only decides what sits on screen.

## Choosing what shows

Open **Settings > Appearance > What shows** (or **Customize > Experience**, or search *what shows* in the command palette with Ctrl+K, Cmd+K on a Mac).

A sample chat sits beside the switches: a header, a request, the agent's working steps, its reply with a pull request, and the message box with its controls. It is a sample, not a live chat, and it has something for every piece to show.

- **Point at a switch** and its piece is ringed in the sample. A hidden piece comes back as a dashed outline where it would sit.
- **Click a part of the sample** to jump to its switch.
- **Turn a switch on or off** and the sample changes at once. The choice is saved on this computer and applies to every chat and window.
- **Reset to defaults** puts every switch back.

The switches are grouped the way a chat reads: **Header**, **Conversation** and **Message box**, then **Elsewhere in the app** for the Agents wall, Workflows, Models and Settings.

## A piece that is on still waits for something to say

Some pieces appear only when they mean something:

- **Changes** appears once the agent has changed files, and says how many: *3 files changed*. **Lines added and removed** adds the *+12 −3*.
- **Pull request status** appears once the chat has a pull request.
- **The hardware strip** under a chat's title appears while a local model is running on this computer or a connected one.
- **The Agent Monitor** appears while agents work in the background.
- **CI runners** in Workflows appears once this computer is a runner.
- **Connected computers** appear once you have connected one. To pair the first, turn on **Advanced settings**, then open **Settings > Phone and computers**.

## What is on to begin with

A new install shows the model and its effort, approvals, the usage ring, Changes, pull request status, the hardware strip, the Agent Monitor and connected computers, each when it applies. Everything else starts off: the git checkout chip, logs, reasoning, reply stats, Privacy Shield above the message box, prompt suggestions, the Mode panel, cost and limits, the Tools and MCP menus, the internet switch, the usage numbers beside the ring, the model and token line on wall window cards, the Model Server's details and Settings' advanced pages.

Some things stay on screen whatever the switches say, because they matter when they apply: the internet switch while a chat's internet is off, and Incognito while it is on.

With Privacy Shield off, Incognito and Automate are in the message box's **+** menu.

The command palette lists every hidden piece as **Show …**: pick one to turn it back on.

## How it relates to Working steps

**Settings > Appearance > Working steps** decides how much of a reply's work is open: **Smart** (the default) opens the steps when the agent works on a project and folds them in a conversation, **Always show** and **Always fold** do what they say. **Reasoning** in What shows decides whether the model's thinking appears inside those steps.

## Coming from Simple or Detailed

Simple and Detailed were the two modes before December 2026. Updating keeps your screen as it was: if you were in Detailed, every piece is on; if you were in Simple, Simple's choices carry over, including any control you had set to show or hide. The setup's detail step (**Minimal**, **Regular** or **Detailed**) now sets these switches: Regular is the defaults, Minimal also hides Changes, prompt suggestions and the usage ring, and Detailed turns every piece on.

The iPhone and Android apps still have two modes, now called Simple and Advanced (Advanced was Detailed).

## On the phones

- **Effort** is in the menu under the model's name: a bar you slide or tap to set how hard the model thinks. The fuller the bar, the higher the effort. Advanced also shows a small dial beside the name.
- **Approvals** sits beside the model in Simple, and in **More** in Advanced. On the iPhone it is in the message box after the folder, by name, in both modes.
- **Context window:** on the iPhone, a ring at the right of the row under the message box, in a new chat too (before your first message it counts what the chat starts with, plus what you type). Advanced shows the count beside it, such as *12k / 200k*; a `~` means the window is a guess. Tap the ring for what fills the window: where the numbers come from, a bar in each source's colour, a row per source, free space and the total in use.
- **Changes** is in **More** on the iPhone and an icon with a count on Android, once the agent has changed files.
- **The pill:** it shows while the hardware gauges do, on the iPhone and on Android alike. Tap the gauges and the pill opens into the agent's details (hardware, loaded models, this chat). Point at one gauge with a mouse for its reading in full. The pill slides away while you scroll on and comes back when you scroll back.
- **Moving the pill:** touch and hold it, then drag. Let go near the left or right edge to dock it there, stacked; anywhere else it lies across the screen at that height. Drag it back near the top to put it under the bar again.
- **Tucking the pill away:** swipe it into its edge (a side it is docked at, or up into the bar) and only a slim arrow tab stays. Tap the tab, or swipe it back out, to bring the pill back.
- **Search** is at the top of the side panel (the button at the top left, or swipe in from the left edge on the iPhone): **Search chats**.
- **Logs** are under **Code** in the same panel, grouped: what this phone logged, then each computer.
