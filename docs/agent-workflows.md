# Choosing a workflow

Open **Settings → Agents → Workflow**. A workflow controls how the desktop prepares native text turns. A saved chat configuration controls the environment and how a particular chat works. Changing one does not edit the other. The workflow applies on the next send, not to a running turn. Existing queued messages keep the choice they were queued with.

## Optimized

**Nekko Optimized** is the default. Use it when the answer depends on previous work, files, or tools. It spends more tokens to give the model that information. A simple exact-output task can be slower and less accurate this way.

- Include agent instructions, conversation history and permitted tools.
- Fit older tool results to the available context and recover from transient failures by default.
- Respect the existing **Prompt caching** setting in Agent loop. Provider support varies. Disabling it does not control provider-side caching.
- Optionally limit history to four turns. This experiment is off by default: it can discard earlier decisions. It never expands a tighter limit.

~~~mermaid
flowchart TD
  A[New message] --> B[Prepare instructions and history]
  B --> C[Apply context budget]
  C --> D[Model]
  D -->|Requests a tool| E[Permission check and tool result]
  E --> C
  D -->|Answer| F[Reply]
  class A,F interface
  class B,C engine
  class D external
  class E service
~~~

### Shorter default instructions

Native Nekko Optimized uses concise built-in wording by default. It does not remove history, passing tests, tools, project guidance or your own instructions. Select **Large** explicitly for a model or provider in System prompt size to use the previous full text. Manual profile selections, an explicit automatic-sizing setting, sandbox runs, plugin recipes and external agents keep their own behavior. Older benchmark results below predate this change; the research-only one-line prompt is not the shipping prompt.

### Architecture and trade-offs

The native Rust loop assembles each request and validates tool actions. Fitting shortens eligible earlier results rather than deleting the saved conversation. Turning fitting off risks an overflow. Disabling automatic retries disables loop-level transport recovery and the empty-answer nudge, not provider behavior. These controls restrict the loop; none grants file access. Choose the full history for long investigations. Use a shorter history only when recent context is enough.

## Raw

**Raw Engine** is a repeatable control for self-contained text. Use it to see how the selected model responds without the agent around it. Put all the information needed for the answer in the message.

- Send one user message. No agent prompt, conversation history, tools or automatic loop retries.
- No agent request for prompt caching or background title generation. The provider still applies its model template, limits and privacy controls.
- Text only. It does not delete your transcript. Switching back to Optimized can make earlier messages visible to the model again.

~~~mermaid
flowchart LR
  A[Current text] --> B[One user message]
  B --> C[Selected model]
  C --> D[Reply or error]
  class A,D interface
  class B engine
  class C external
~~~

### Why a fixed control?

Raw keeps the baseline-v1 request contract even when the optimized workflow evolves. Fix the model, runtime, sampling and output budget for comparisons. A tool-enabled minimal agent is a different benchmark. Raw cannot read a file to answer a question.

## Measurements and limits

[Reproducible workflow study and raw records](https://github.com/nekko-labs/nekko-bench/blob/main/efficiency/workflows.md). Twelve fresh Qwen3 8B log prompts, Windows RTX 5090, fixed sampling. Mean local HTTP latency, not time in the desktop app. Exact means returning the error code and nothing else.

| Workflow | Exact | Mean tokens | Mean latency |
|---|---:|---:|---:|
| Raw Engine | 12/12 | 1,197 | 128 ms |
| Nekko Optimized, unmodified | 0/12 | 5,066 | 479 ms |

Seven optimized answers included the expected code. In a separate tool test, both bare and optimized loops read the log and included the code 12/12 times. The bare tool loop used 370 tokens versus 8,105 for the optimized prompt. These are small, repeated fixtures, not repository-editing results. A four-turn cap had no effect on fresh chats. No application-wide savings or independent effect for each switch is claimed.

## Plugins and sync

Installed workflow recipes appear separately. A recipe selects options, not executable code. A missing recipe is not permission to substitute another one. Explicit workflow commands override the setting for one turn. External harnesses and Fleet have their own controls. The former Compact and Failed tests presets are not Settings modes.

## Data lookup: research only

Retrieval deserves an independent choice: selecting where to search is different from deciding how much context to send. [Local retrieval study](https://github.com/nekko-labs/nekko-bench/blob/main/efficiency/hybrid.md): exact plus lexical search found 48/48 named targets, while dense search found 7/10 intent targets versus 4/10 for fusion. Next compare optional local indexes with no retrieval, test stale revisions and measure indexing cost, latency and lost answers. No automatic indexing or hosted lookup is enabled here.

## Keeping devices together

On each computer sign into the same account, join encrypted sync and keep **Saved prompts, modes and skills** on under Sync (it is by default). Keep **Chats** on for the host's current chat settings as well. The workflow and its retry, fitting and history options travel with reusable settings. Prompt caching is still a separate provider setting. A conflicting saved configuration appears with “(conflict)” in its name; compare the two before removing either. In Configurations, hover or focus a saved name to delete it. Folder access and plugin installation are separate decisions on each computer.
