# Token Efficiency: technique ledger

Snapshot edbce9a5f. [Experiments and submission protocol](https://github.com/nekko-labs/nekko-bench/tree/main/efficiency). Track work with the **Token Efficiency** label on issues and PRs. No production defaults change here. Inventory is open, not a claim of full coverage. A source anchor identifies behavior or design, not evidence of benefit. Unless noted, impact is unknown.

## Controls in Agent

|Control and scope|Source under this repo|Compare and measure|
|---|---|---|
|Native old observation elision|crates/nekko-loop/src/fit.rs|fixed safe window vs earlier masking; retrieval misses and input|
|Context accounting|crates/nekko-loop/src/budget.rs|estimate vs provider counts; overflow frequency|
|Compaction|crates/nekkod/src/compaction.rs|phase vs pressure; decision retention and cache rebuild|
|Rules and recall|crates/nekko-context/src/{rules,recall}.rs|vary optional matches only; hit rate, input|
|Model-sized prompts|spec/context/model-sized-system-prompts.md|same model with different optional guidance; compliance|
|Tool discovery and code execution|spec/context/code-mode-tools-as-code.md|direct vs filtered; calls, payload, latency|
|Subscription resume and accounting|crates/nekko-harness/src/{session,map}.rs|matched warm/cold starts; reads, writes, time to first token|
|Fusion vs pinned, model tiers, subscription pressure|spec/chat/fusion-routing-and-model-tiers.md|eligible route choice vs fixed model; quality, quota, fallbacks|
|Delegation|same Fusion spec, Subagents|single vs isolated; aggregate worker cost, critical path|
|Hardware recommendations|spec/models/hardware-aware-model-recommendations.md|chosen model vs feasible alternatives; completion and memory|
|Image dimension guard|spec/models/anthropic-image-dimension-rejection-prevention-and-continuation.md|resize strategies; rejection and visual defect recall|
|Loop retries|crates/nekko-loop/tests/retry.rs|inject fixed transient faults; recovery time, duplicate effects|
|DFlash2 drafter|crates/nekko-engine/src/drafters.rs|historical RTX 5090 Qwen3.8-27B website run: 184 to 244 tok/s, 257 to 169 seconds, 109 to 69 kJ per source comment; replicate before generalizing|
|GPU selection and KV layout|crates/nekko-engine/src/gpu_adapters.rs and tests/kv_layout.rs|fixed device, workload and quantization; VRAM, prefill, decode and correctness|

## Experiment queue

IDs are stable across both repositories. Each row is a hypothesis, not a shipped switch. Run alone first, then pair with the indicated partner. For repeated stacks include the reverse order where transforms do not commute. Compare an alternative framework with the same model, tools, task, sandbox and permissions. Never switch a pinned provider or disable mandatory checks to produce a baseline.

|ID|Treatment vs control|Measure and guard against|Pair|
|---|---|---|---|
|01|Command filters vs raw shell|characters, missing diagnostics|06|
|02|Local handles vs inline output|retrieval cost, stale references|10|
|03|Age masking vs pressure only|replayed input, forgotten requirements|12|
|04|Symbol spans vs whole files|tokens, missed dependencies|09|
|05|Batch independent probes vs serial|calls, task time, stale reads|15|
|06|Bounded preview vs unlimited|payload, follow-up calls|01|
|07|Optional rules on demand vs upfront|input, compliance|11|
|08|Crops and hashes vs full screenshots|vision usage, missed defects|16|
|09|Delta reads vs complete refresh|payload, missed external edits|04|
|10|Lexical index vs linear search|recall at k, lookup latency|02|
|11|Stable prefixes vs changing optional suffix layout|cache writes, cold latency|03|
|12|Phase checkpoints vs window pressure|lost decisions, rebuilds|03|
|13|Local preprocessing vs direct cloud|total time, local joules, cloud tokens|14|
|14|Projected connector fields vs full records|bytes, missing fields|13|
|15|Lazy schemas vs eager tools|tool selection accuracy and retries|05|
|16|Exact references vs repeats|duplicate bytes, invalid reuse|06|
|17|Loop intervention vs fixed retry cap|recovery, false positives|03|
|18|Patch output vs full regeneration|output tokens, review readability, tests|09|
|19|Scoped workers vs one agent|total consumption and wall time|05|
|20|Profiler enabled vs disabled|observer overhead, reconciliation error|all|
|21|New framework vs native loop|pass rate, step count, tail latency|05|
|22|Routing policy vs pinned control|model selection regret and reliability|13|
|23|Drafter vs direct decoding|decode rate, energy, correctness|22|
|24|Cloud cache policy vs provider default|separate cache counters, price, retries|11|

SkyDive: unverified lead. Require an authoritative publication, attribution, license and reproducible treatment before assigning an ID. Do not substitute a similarly named repository.

For each trial link its Bench record here with revision, task classes, baseline, measured standalone and conditional effects, regressions and adopt/reject/retest decision. A smaller payload alone never justifies adoption.
