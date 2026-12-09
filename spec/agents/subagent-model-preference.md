---
title: "Subagent model preference (Auto by default)"
area: agents
---

# Subagent model preference (Auto by default)

`[implemented 2026-11-10, #2487; daemon unit tests for the pick and the Claude Code launch, renderer unit tests for the control; not yet seen with a live model delegating, nor captured in the packaged app]`

## Why

Every `spawn_agent` call that named no model ran its child on the parent's model, and Claude Code ran its sub-agents on whatever the chat ran. A chat on Opus that fanned out four workers paid for five Opus contexts at once, which used up a plan's allowance quickly. The requester asked for a Subagents preference in the model selector, listing cloud and local models with a search, Auto by default, with Auto variants "default, prefer same provider, prefer local".

## What the user sees

- The model selector's **Fusion** column (#4527) offers **Subagents: Prefer Cloud / Local** when the chat is on Fusion and local models are present, with one line saying what that means on this computer (which local models are strong enough, or that subagents run on cloud). Local saves **Prefer local**, Cloud saves **Prefer cloud**; either clears a saved exact model. When a saved exact model or Claude Code decides instead, the column says so in place of the choice. Which models subagents may use is the Subagents column of **Models Fusion can use** (`fusion.excluded.subagents`, honored by the daemon in Fusion chats). See [Fusion routing and model tiers](../chat/fusion-routing-and-model-tiers.md#is-a-local-model-strong-enough-4527).
- Settings › Agents keeps the full control under **Subagent model**: a search field and a list of **Lighter model** (marked Default), **Prefer cloud**, **Prefer local**, then every chat model of every enabled provider under **Cloud** and **Local**, with the loaded dot on local models. **Same model as the chat** is no longer offered; a chat that saved it keeps it, and it still shows while saved.
- The choice applies to every chat. It is hidden on **Solo** and in a sub-agent's own chat.

## What each choice does

When a `spawn_agent` call names no `provider_id`/`model_id`:

- **Lighter model** (`auto`; default, also when unset): a lighter model than the chat's on the same provider, one step down from a top-tier model (Opus or Fable to Sonnet, `gpt-5` to `gpt-5-mini`), the closest relative by name and then the newest. Only a Fusion chat (both `autoModel` and `autoProviderSwitch` true) may first use an already-loaded local model. Plain Auto stays on this configured provider/account.
- **Prefer cloud** (`auto-same-provider`): the lighter model, never leaving the chat's provider; a chat on Fusion keeps its child on Fusion.
- **Prefer local** (`auto-local`): in Fusion, a local chat model at the requested capability tier, then nearest smaller (loaded breaks ties), else the same-provider pick. Outside Fusion it stays on the chat provider. The preference never grants provider permission; cloud-only still wins.
- **Same model as the chat** (`inherit`): the old behaviour. No longer offered (#4527), still honored when saved.
- **A specific model**: saved as the delegation route (`orchestration.delegationRoute`). It is checked against the provider's model list before each delegation and never falls back, as before.

An auto pick never names a stronger model than the parent's. When the parent is not top tier, nothing lighter is listed, or the list cannot be read, the child inherits the parent's model: no error, and never a move to another cloud provider. A model the agent names explicitly wins only within the chat's permitted provider scope; exact cross-provider routes require Fusion and are refused rather than substituted. The agent is told the preference in the routing prompt ("Omit provider_id and model_id to use the user's sub-agent model preference: …").

**Claude Code chats** run their own sub-agents, so the preference reaches them as `CLAUDE_CODE_SUBAGENT_MODEL` at launch: `sonnet` under an Auto choice when the chat runs Opus or Fable, the saved model when the route is on a Claude Code provider, nothing otherwise (Claude Code's own default). A changed preference starts a new Claude Code child at the next message, as a model change does. Whether the installed Claude Code honours the variable for every sub-agent type is not verified here. In a Claude Code chat the Subagents picker greys out every other provider's models with the tooltip "Claude Code chats run sub-agents on Claude models only" and says so in a note at the top of the list; when the saved model is on another provider, a warning under the Subagents row says it isn't used in this chat because Claude Code runs its sub-agents on its own default model; and Settings › Agents carries one informational line that Claude Code chats only use Claude models for sub-agents.

**Fewer delegates.** The advisory parallel cap (`orchestration.maxParallel`, in the prompt as "keep concurrent sub-agents to about N") now defaults to 2 instead of 4 for settings that never saved one.

## Capability targets and current routing

[#2731](https://github.com/nekko-labs/nekko-agent/issues/2731) adds `orchestration.subagentTier`: Small, Medium, Large, Frontier, or Smaller than parent (default). Automatic tier picks choose the target, then nearest smaller, never exceeding the parent. Editable provider-scoped classifications, strategies, permissions, limitations and verification are defined in [Fusion routing and model tiers](../chat/fusion-routing-and-model-tiers.md). Claude Code maps explicit tier targets to Haiku/Sonnet/Opus without inventing a Frontier CLI alias.

## Per-assignment capability in Orchestrate chats

[#3175](https://github.com/nekko-labs/nekko-agent/issues/3175) lets a coordinator call `spawn_agent` with optional `capability: "small" | "medium" | "large"`. Only chats with Orchestrate enabled offer or accept the field. It cannot be combined with `provider_id` or `model_id`. Calls without the field keep existing behavior.

A saved exact route wins and is verified as specified. Next, **Same model as the chat** keeps the parent's concrete model. Otherwise the assignment target is capped by the parent's known tier and any saved tier target (including an explicitly saved **Smaller than parent**). The existing provider preference applies, and the router picks the resulting tier or the nearest smaller eligible tier. Provider-scoped user classifications take precedence over suggested tiers. Orchestrate does not enable Fusion or change cloud-only, offline, incognito, or tool approval rules.

If discovery fails, the catalog is only a fallback, the parent tier is unknown for an automatic pick, or no eligible model fits, the assignment fails without substituting another route or creating a child. A successful catalog with no eligible local match still permits the same-provider step of an automatic local preference. This is daemon routing, not a new option for Claude Code's own sub-agents. Live provider and packaged-app behavior are unverified.

The worker's resolved, comparable effort is capped by the active coordinator turn's effective effort, even when a saved exact model wins. If the worker advertises no comparable supported level at or below that cap, admission refuses the turn. A provider-default effort that the daemon cannot observe is not a compute or billing guarantee. Neither discovery nor delegation may leave the saved provider scope; changing scope or approvals during lookup stops preparation rather than using the old selection.

## Data

`orchestration.subagentModel`: `auto` | `auto-same-provider` | `auto-local` | `inherit` (unset is `auto`). `orchestration.delegationRoute` wins when set. Code: `crates/nekkod/src/subagent_model.rs` (the pick and the Claude Code variable), `spawn.rs` (`auto_target`), `nekko-turn` `plan.rs` (the prompt line), `apps/desktop/src/renderer/components/SubagentModelControl.tsx`.

## Not verified

- A live delegation picking the lighter model, and Claude Code honouring the variable.
- Visual capture of the control in the selector and in Settings.
- The phones do not show or change the preference yet.
