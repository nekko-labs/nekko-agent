# Monitor reads, headless catalog and streaming on merged main

[Baseline 1cfe0f9a2](https://github.com/nekko-labs/nekko-agent/commit/1cfe0f9a2e4db4ed6b54eb09228ea21823a84481) → [merged main b8ede085c](https://github.com/nekko-labs/nekko-agent/commit/b8ede085c9f1ba1c9c7f3dda9f6596703b95bc45) on 2026-12-15. Includes [monitor reads #5057](https://github.com/nekko-labs/nekko-agent/pull/5057), [streaming styles #5065](https://github.com/nekko-labs/nekko-agent/pull/5065) and [model catalog #5058](https://github.com/nekko-labs/nekko-agent/pull/5058). Other commits also landed between revisions. Earlier cleanup is already in the baseline; fewer lines are not a runtime result.

Overlapping reads fell **96.9% per monitor transport at width 32** and **98.4% for the catalog at width 64**. Commands and single-consumer read counts stayed unchanged. This measures avoided work, not a proportional speedup or GPU serving capacity.

Windows 10.0.26300, Ryzen 9 9950X3D, Node 26.14.0, Cargo 1.96.0. Values below are baseline → merged unless otherwise labeled.

## Monitor reads

40 bursts of five snapshots per consumer, using simulated desktop IPC and web HTTP. Two cancellation commands per burst. Each transport is counted separately.

| Consumers | Desktop reads | Web reads | Commands per transport |
|---:|---:|---:|---:|
| 1 | 200 → 200 | 200 → 200 | 80 → 80 |
| 8 | 1,600 → 200 | 1,600 → 200 | 80 → 80 |
| 32 | 6,400 → 200 | 6,400 → 200 | 80 → 80 |

The shared reads cover engine status, models, downloads, GPU stats and system stats. Only overlapping reads on one client share work. Results are cloned, which costs CPU for large lists. The test counts sends, not wall time, hardware probes or mobile savings.

## Headless model catalog

Authenticated loopback GET /v1/models, release build, four Tokio workers. One warm-up and 40 measured bursts per width. The policy requests a 5 ms sleep and constructs 256 rows. Each revision served 4,200 timed requests with status 200 and identical bytes within its run. Nearest-rank latency includes body transfer; throughput includes the harness checks.

| Width | Requests | Policy reads | p50 µs | p95 µs | p99 µs | Requests/s |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 40 | 40 → 40 | 15489 → 15447 | 16344 → 16498 | 16867 → 16646 | 64.0 → 64.2 |
| 8 | 320 | 320 → 40 | 15318 → 15412 | 16152 → 16569 | 16659 → 16898 | 513.3 → 514.9 |
| 32 | 1280 | 1280 → 40 | 14948 → 15092 | 16371 → 15999 | 16714 → 16231 | 2064.3 → 2069.8 |
| 64 | 2560 | 2560 → 40 | 14774 → 14859 | 16742 → 15633 | 18329 → 15853 | 4082.5 → 4123.7 |

At width 64 p99 fell 13.5%, but p50 rose at every width above one. At width 8 all three percentiles worsened; single-request p95 also rose. Throughput changed by at most about 1%. A single run per revision with timer-sensitive synthetic work does not establish a sustained throughput gain.

The router shares overlapping catalog reads per listener after authentication. It does not cache finished responses, skip authorization, or combine inference requests.

## Streaming frames

Chromium 156.0.8078.4, 1440×1000, fresh profiles, no GPU, 300 tokens/s for six seconds per run. Both web builds used the same release nekkod from 1abbde502 to isolate rendering. Nearest-rank main-thread work in ms. All runs shown in order.

| Build | Frames | p50 | p95 | p99 | Max |
|---|---:|---:|---:|---:|---:|
| Merged standalone 1 | 358 | 3.777 | 7.191 | 8.323 | 15.287 |
| Merged standalone 2 | 355 | 4.197 | 8.623 | 11.246 | 16.725 |
| Base A | 352 | 4.062 | 9.690 | 11.535 | 21.973 |
| Merged A | 359 | 3.308 | 7.140 | 9.905 | 14.605 |
| Merged B | 358 | 3.651 | 7.421 | 9.992 | 20.541 |
| Base B | 360 | 3.452 | 7.943 | 10.683 | 17.727 |

Both standalone p95s exceeded the earlier #5065 baseline (6.346 and 6.853 ms on 1abbde502). To control for session differences, the next four runs alternated the series baseline and merged build. Both pairs improved at p95 and p99, but the median and worst frame worsened in B. All six p95s passed the 14 ms gate; none met the 4 ms target. Do not attribute the full difference to one change.

## Reproduction

Use separate clean worktrees. In each, install dependencies and build the web app. For the older checkout copy only the two benchmark files from b8ede085c and change the monitor assertion to `expect(reads).toBe(200 * width)`. Do not change production code. The monitor and HTTP comparisons use the original baseline measurements and new merged runs.

```sh
npm ci --prefer-offline --no-audit --no-fund
npm run build:core
npx vitest run apps/desktop/src/renderer/monitor-bursts.test.ts
cargo test --locked --release -p nekko-infer --test catalog_bench -- --ignored --nocapture
npm run build:web
```

For streaming, build `cargo build --locked --release -p nekkod` at 1abbde502. Set `NEKKOD_PATH` to that binary and `PERF_BROWSER` to Playwright Chromium 1248. From the merged checkout repeat this command, replacing APP with each absolute checkout path in table order and OUT with a fresh output directory. Use the raw `attemptSamples[0].stream_frame_work` array in each perf-report.json, not the rounded Markdown row.

```sh
node scripts/perf/run.mjs --app APP --only frames --no-gpu --attempts 1 --app-port 45552 --mock-port 45551 --cdp-port 45553 --report-only --out OUT
```

## Serving enterprise applications: proposed tests and controls, not shipped capacity

Size for arrival rate and tokens, not registered seats. Illustrative only: one million accounts, 1% active at peak and one request per active user per minute imply about 167 generations/s. At a mean 12 seconds per generation, that is about 2,000 in flight. With 1,500 input and 300 generated tokens per request, plan for 250,000 input and 50,000 output tokens/s before headroom. Prefill, decode and memory compete; never derive GPU counts from catalog requests/s. Measure sustainable per-replica throughput at the target latency and context mix, then provision for a lost replica or zone.

1. **Bound admission first.** Put authenticated tenant quotas and explicit queue, deadline and buffered-byte limits ahead of inference. In crates/nekko-infer/src/router.rs ordinary inference buffers up to 25 MiB per request. 2,000 simultaneous maximum-size bodies alone could approach 49 GiB. Reject overload early with a documented retry signal and propagate disconnects. Avoid retrying partially streamed commands.
2. **Keep the data plane independent of the UI.** Evaluate continuous batching within latency limits. Route by model and residency to warm replicas, drain on rollout and separate read-only health from readiness to accept work. Do not share catalog results across tenant-specific policies; the current scope assumes a single catalog per listener. Never deduplicate generation prompts or mutations by text alone.
3. **Benchmark real serving separately.** With a representative model and accelerators, measure queue wait, time to first token, inter-token gap, total latency p50/p95/p99, input and output tokens/s, failures, cancellations, GPU memory and utilization. Compare cold vs warm starts, short vs long context, mixed tenants and a replica loss. Ramp offered traffic independently of completions; hold sustained load and report saturation, not just peak throughput.
4. **Instrument client fan-out.** Count actual read overlap by channel without logging payloads. For remote phones, compare the existing machine summary against individual probes where the response fields suffice. Validate battery, bytes, stale results and interaction latency on native clients before changing their polling. For writes, measure acknowledgements and round trips before designing idempotent batching with per-command outcomes.

Production serving follow-up: [#4364](https://github.com/nekko-labs/nekko-agent/issues/4364).
