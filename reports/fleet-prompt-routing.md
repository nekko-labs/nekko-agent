# Placing a prompt on a Nekko computer

[Issue 5098](https://github.com/nekko-labs/nekko-agent/issues/5098) · Proposal for the chat part of [pooled compute](pooled-fleet-compute-options-2026-11-14.md)

## Evidence and limits

- [Claude Code web](https://code.claude.com/docs/en/claude-code-on-the-web) creates independent cloud sessions for parallel tasks. [Devin](https://docs.devin.ai/essential-guidelines/when-to-use-devin) recommends focused parallel sessions for decomposable work. Neither document tells us how physical hosts are scored. Keep a chat together; don't reschedule each turn or pretend a personal desktop is a disposable VM.
- [OpenRouter](https://openrouter.ai/docs/guides/routing/provider-selection) routes inference using price, throughput, latency and reliability. Use live signals, but never replay an agent turn like a stateless model request: tools may already have run.
- [Kubernetes](https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/) filters for feasibility before scoring and binding. Borrow that split. Unlike a cluster, a person can reclaim a laptop without warning.

## Proposed path

Desktop Fleet → size text locally → probe opted-in hosts over existing computer links in parallel → reject unsafe or busy hosts → score → create one session → send once → open that chat. No cloud broker, broadcast, model download or project copy. Follow decision 0052's local inference boundary. Do not bypass desktop-only federation or account permissions.

A user picks a loaded Model Server model per host. Rate the host/model pair Quick, Standard or Heavy: RAM alone cannot tell us coding ability. The local classifier uses task words and length, with manual effort override. Hard constraints: connected and writable, model still resident, no active chat or strain. Protect people on other computers; local light work is allowed because the sender is using this device. Unknown remote activity fails closed. Prefer exact fit; allow spare larger machines rather than starve small jobs. Preference is a soft bonus, not a dedicated-only queue. Spread ties. If none qualify, retain the prompt. This is best-effort placement, not atomic admission.

## Follow-up

A host-issued short reservation before session creation would prevent independent senders racing. Measure queue delay, time to first token, throughput by model, interruptions and overrides locally before replacing declared tiers with predictions. Add workspace identity checks before moving repository-bound tasks. Keep native phone Automatic unchanged until parity work: one column folded, list and composer side by side unfolded, controls below the hinge in tabletop posture. Do not move existing conversations or split weights.
