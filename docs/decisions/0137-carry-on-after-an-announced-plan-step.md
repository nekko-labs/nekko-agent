# 0137 - A reply that stops on an announced plan step is asked to carry on

**Date:** 2026-12-01
**Status:** Accepted

## Context

The agent loop ends a reply at the first model response with no tool call.
Small local models often write what they will do next ("Next, I will update
`index.js`.") and would make the call in their following response, so the
reply stopped with the work half done. In the RTX 5090 head-to-head (#3864),
Gemma 4 E4B passed 8 of 15 coding tasks in Nekko Agent; four of the seven
failures ended this way, three of them with steps still open in the plan the
model had written with `update_plan`. Qwen3.8-27B passed 15 of 15 and never
did it.

## Decision

When a response has no tool call, the loop sends one short continue message
instead of ending the reply if all of these hold:

- The chat's live plan has a step still to do (active, else pending); the
  message names it.
- The response's last sentence states a next move ("I will ...", "I'll ...",
  "Let me ...", "Next, ...", "Next step ..."), and it is not a question or a
  hand-back to the user ("let me know", "if you", "wait for" ...).
- The previous response was not itself an answer to a continue message with
  no tool call (never twice in a row), and the reply has had fewer than two.

The message is sent with the request and not kept in the transcript, like the
loop detector's nudge and the checkpoint note. The announcement stays in the
chat as written.

## Reasons

1. **Only where work is visibly unfinished.** The plan is the model's own
   record of what is left; without one, or with every step done or skipped,
   an announcement ends the reply as before.
2. **Bounded cost.** At most two extra calls per reply, none on a model that
   makes its calls directly, so a capable model is unaffected.

## Alternatives considered

- **Continue on any announcement, plan or not.** Would also catch the one
  failure without a plan, but guesses at intent from wording alone; left out
  until measured.
- **Continue whenever the plan has open steps.** A model that stops to report a
  blocker or ask a question would be pushed on against its own judgment.
