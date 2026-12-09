---
status: accepted
date: 2026-12-08
---

# 0167. The model picker offers a model or Fusion, not Auto · this provider

## Context

The picker had two routing rows above the models: **Auto · this provider** (pick per turn, stay on
this account) and **Fusion** (pick per turn across providers), plus a Fusion source tab. Fusion's
strategy, the Subagents model, and an Auto profile that the strategy ignores sat in separate places.
Philip asked (2026-12-08) to remove the Auto row, make Fusion the third row, and put the subagent and
other Fusion controls under it (#4478).

## Decision

The picker offers a concrete model, or Fusion as a switch in its third row under the Cloud and Local
columns, with Strategy and Subagents under the switch. Chats already on Auto · this provider keep it
until they change. Turning Fusion off lands on a concrete model on the chat's provider.

## Alternatives closed off

- **Keep Auto · this provider as a choice.** It is a third mode between a picked model and Fusion
  that differed from Fusion's Capacity fallback only in edge cases, and needed its own profile chip.
- **Migrate Auto chats to Fusion.** Fusion grants provider switching; doing that silently would
  widen a permission the person never gave. Existing Auto chats are left as they are.
- **Fusion off returns to Auto.** That would keep the removed mode alive as hidden state.
