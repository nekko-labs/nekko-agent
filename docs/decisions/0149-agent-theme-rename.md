---
status: accepted
date: 2026-12-06
---

# 0149. Rename the design system to the Agent theme

## Context

The design system was introduced as "quiet surfaces" ([decision 0071](0071-quiet-surfaces.md)) and later expanded under "the quiet design system" ([decision 0075](0075-quiet-design-system.md)). The name served as an internal description of the approach (structure from space and type, not boxes), but it is not the name people use when talking about the product's look. Philip asked to rename it to the **Agent theme** to give it a clearer, product-facing identity.

## Decision

The design system is now called the **Agent theme**. `docs/design-system.md`, the public page at `nekkoagent.com/design-system`, and prose references in docs, specs and runbooks use "Agent theme" in place of "quiet surfaces" or "quiet design system".

Code identifiers keep their existing names (`quiet-row`, `quiet-tab`, `quiet-field`, `quiet-rule`, `quiet-group-label`, `quiet-switch`, `QuietTabs`, and the `Quiet.tsx` primitives). Many `agent-*` names already exist in the renderer, so renaming the identifiers would collide. A codemod to align them is a possible follow-up.

## Consequences

- Agents and contributors reading the docs see "Agent theme" as the design system's name from now on.
- The public page title at `nekkoagent.com/design-system` changes from "Quiet surfaces" to "Agent theme".
- Code identifiers are unchanged; no component or class name rename is required by this decision.
- A follow-up identifier codemod may rename `quiet-*` CSS utilities and `Quiet.tsx` primitives, once the rename is settled and the parallel worktrees that build on them have landed.
