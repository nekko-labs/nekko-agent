---
status: accepted
date: 2026-12-09
---

# 0169. Fusion is the model picker's third column and the default for new chats

## Context

0167 made Fusion the picker's third row and kept chats on **Auto · this provider** as they were, so
"Auto" still showed in the composer and on agent cards ("PC · Auto"). Philip asked (2026-12-09) to
make Fusion the easiest choice for people who do not know one model from another: a column of its
own beside Cloud and Local, no Auto anywhere, a Cloud or Local preference for the lead and for
subagents that only applies when a local model is strong enough, and a list of the models Fusion may
use for each (#4527).

## Decision

- Fusion is the picker's **third column**, first in the stack on a narrow window. Off, it recommends
  itself ("Let Nekko decide", **Use Fusion**); on, it shows the Approach, **Lead** and **Subagents**
  each with **Cloud / Local**, and **Models Fusion can use**.
- **No Auto.** A chat on Auto · this provider *is* now Fusion limited to its own provider ("Fusion ·
  ChatGPT only"), with a one-click way to every provider. Its stored flags do not change, so it gains
  no provider switching it was not given, which keeps 0167's reason for not migrating.
- **New chats start on Fusion** across providers, unless the saved chat defaults say otherwise:
  picking a model saves that as the default, so anyone who chose a model keeps it. Offline chats do
  not start on cross-provider Fusion.
- **A preference never downgrades.** A local model leads only at Medium or above and runs subagents
  only at Small or above; below that, cloud does the job and the column says which model fell short.
  The gate is the capability tier only; measured speed is planned.
- What Fusion may use is stored as exclusions (`fusion.excluded.lead`, `.subagents`), so a newly
  added model takes part without a visit to the list.
- **Local first** is folded into Balanced with a local lead. **Same model as the chat** is no longer
  offered for subagents; a saved one is still honored.

This supersedes 0167's picker layout (third row) and its Auto wording. 0167's other points stand:
Fusion off lands on a concrete model, and no chat gains provider switching silently.

## Alternatives closed off

- **Keep a Local first approach beside Cloud/Local.** Two controls would say the same thing and could
  disagree.
- **Ask every existing Auto chat to choose.** A prompt in each old chat costs more than reading it as
  Fusion on its own provider, which is what it already did.
- **Gate on speed now.** Model speed is not on the routing data yet; a guessed figure would mislead
  more than the tier alone.
- **Default existing users to Fusion too.** Someone who picked a model made a choice; overriding
  their saved defaults would undo it.
