# Performance history

A running log of every change that measurably moved Nekko Agent's performance,
for better or worse. It exists so we can see the trend over time, learn from the
dead ends, and later write about it. Run folders referenced below as `bench/runs/...`
now live in [nekko-labs/nekko-bench](https://github.com/nekko-labs/nekko-bench) under `runs/`.

Regressions, null results and measurement fixes belong here as much as wins: a
change that made one number worse to make another better is the most useful kind
of entry.

## Adding an entry

Any PR that measures a performance change adds an entry here in the same PR (see
AGENTS.md). Newest first, under the month. Keep to this shape:

```
### #1998 Chat switches stop waiting on reads and a closed model menu (2027-01-01)
Area: renderer, chat switch
Result: improvement; a little over half of what was still lost since November
Conditions: Apple M1 Max, macOS 27.2, headless Chrome 159.0.8154.6, production renderer on the Local Web UI, one release nekkod for every run. `node scripts/perf/run.mjs --only latency --attempts 1 --no-gpu --report-only`, base `a5e640b70`, and the build of 2026-11-21 (`4c6569ff7`) for reference. Order base/change/Nov/Nov/change/base three times, so six runs each of 33 cold and 40 warm switches. Not the Linux CI gate.

| p50 / p95, mean of six runs | Before | After | 2026-11-21 |
|---|---:|---:|---:|
| Switch to a cold chat, frame painted | 15.1 / 19.0 ms | 13.7 / 17.1 ms | 12.6 / 15.2 ms |
| Switch to a warm chat, to paint | 8.8 / 10.0 ms | 8.1 / 9.6 ms | 7.6 / 8.7 ms |
| Keypress to paint while a reply streams | 4.4 / 6.2 ms | 4.6 / 6.6 ms | 3.2 / 4.6 ms |

Why: opening a chat sent six requests before its frame (the host's draft, the next wake time, the chat's watches, whether the engine is running, Claude Code's background tasks, the sync state), none of which that frame shows. They now go out just after it (`afterPaint`). The closed model menu built its whole list on every render; it is built when it opens. A chat's context estimate has its own small store, as each change ran every subscriber of the app store. The transcript no longer measures its height twice in a row.

The keypress difference is inside the spread of the runs, and an earlier batch without the estimate store showed none; typing has its own slowdown since November, not addressed here. Tried and dropped: removing all 72 `:has()` rules from the built CSS gained at most about half a millisecond cold, with the runs overlapping.

### #1998 Chat switches stop styling every element for highlights nobody sees (2027-01-01)
Area: renderer, chat switch
Result: improvement; part of what was lost since November, not all of it
Conditions: Apple M1 Max, macOS 27.2, headless Chrome 159.0.8154.6, production renderer on the Local Web UI, one release nekkod for every run. `node scripts/perf/run.mjs --only latency --attempts 1 --no-gpu --report-only`, base `9c82894d3`, order base/fix/fix/base three times, so six runs each of 33 cold and 40 warm switches. The Mac was also doing other work. Not the Linux CI gate.

| p50 / p95, mean of six runs | Before | After |
|---|---:|---:|
| Switch to a cold chat, frame painted | 17.1 / 23.2 ms | 15.4 / 20.2 ms |
| Switch to a warm chat, to paint | 10.1 / 11.8 ms | 9.4 / 10.9 ms |
| Keypress to paint while a reply streams | 4.5 / 6.1 ms | 4.5 / 6.3 ms |

Why: a bare `::highlight()` rule matches every element, so each restyle matched and styled eight of them for the whole app. The four of the reply fade (#4686, 2026-12-11) now sit on the live reply; the four of chat and Settings search apply only while a search box is open. With the fade alone scoped, a traced run made 30% fewer selector checks per cold switch (483,000 to 336,000) and 44% fewer per warm one. Playing a parked pane's animations again (#3486) and the reads a shown pane owes (`useVisibleInterval`) ran inside the switch too; both now wait for its frame. The fade and the parked animations alone gave 17.6 to 16.6 ms cold p50 over four runs each.

The slowdown itself is real, not runner noise. Over 263 CI `perf` reports from 2026-11-05 to 2026-12-31, set against the median of the same CPU model up to 2026-11-22, cold p50 is up about a third, warm p50 about half and streaming frame work about 45%. Locally the build of 2026-11-21 opened a cold chat in 12.4-13.4 ms p50 and that of 2026-12-31 in 16.1-17.8 ms, and the same gap showed on Chrome 153 and 159, so it is the app and not the browser. The rest is spread over many small additions: the rules tried on nearly every element went from 59 to 121, though dropping the 73 newest beyond the fade gained little.

### #6036 Agents stays ready behind every page (2026-12-29)
Area: renderer, Agents
Result: mixed: faster return, a little more memory and CPU while away
Conditions: Windows 11 Pro desktop, headless Chromium at 1440x1000 and 60 Hz, production renderer on the Local Web UI, the same debug nekkod for both. Six chats on the board, 60 chats of 400 messages. Measured on Library 14 s after leaving Agents, so past the ten seconds the earlier build kept it. Two runs per build, order before, after, after, before. `node scripts/perf/library-switch.mjs --away`.

| Metric | Before | After |
|---|---:|---:|
| Return to Agents, click to chats on screen | 232 / 200 ms | 140 / 143 ms |
| Page heap, away | 18.0 / 18.0 MB | 21.6 / 21.6 MB |
| Browser private memory, away and idle | 589 / 618 MB | 633 / 644 MB |
| Browser private memory, away with six chats working | 548 / 552 MB | 560 / 561 MB |
| Page main thread, away and idle | 0.5 / 0.6 % | 2.7 / 2.7 % |
| Page main thread, away with six chats working | 0.5 / 0.8 % | 2.5 / 2.5 % |

Why: the board stays mounted under React Activity with its effects disconnected, so working chats add nothing. The page draws about 13 frames a second for its own decorations with or without the board, and a trace shows the hidden board adding about 1 ms of layout bookkeeping to each; almost none of it is script. More or longer chats on the board will cost more. Not measured in the packaged app.

### #6192 Repeated trips from Agents to Automations (2026-12-31)
Area: renderer, Automations
Result: fewer reads in flight, no consistent latency improvement in isolation
Conditions: Windows, hidden Electron, `NEKKO_LAYOUT_SANDBOX=revisit-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs`, 20 synthetic workflows, one connected computer answering after 5 seconds. Ten round trips each on List then Map, 85 ms pauses. GC at trips 1, 5 and 10. Same fixture on d11ff06a4 without the final assertions. No real network or engine load.

| Metric | Before | After |
|---|---:|---:|
| Pending remote reads on Map trips 1 / 5 / 10 | 2 / 10 / 20 | 2 / 2 / 2 |
| Local workflow / runner reads in ten Map trips | 20 / 20 | 10 / 10 |
| Local workflow / runner reads in ten List trips | 10 / 10 | 10 / 10 |
| Map / back to Agents, trip 10, ms | 26 / 19 | 25 / 30 |
| List / back to Agents, trip 10, ms | 26 / 19 | 27 / 30 |

Why: the editor and map no longer each read a snapshot. A return shares outstanding reads until they settle. No accumulating DOM nodes or progressive frame slowdown reproduced. An additional after run during tests also peaked at two remote reads (last Map round trip 31 / 29 ms). The real multi-device latency remains unverified.

### #6170 Winter's snow bank grows once a minute, not on every frame (2026-12-31)
Area: renderer, GPU/energy
Result: improvement
Conditions: Apple M1 Max, macOS 27.2, Playwright Chromium (new headless, Metal, 60 Hz), 1728x1080 at 2x, the built app in the Local Web UI with seeded chats, theme Winter, dark. "Before" is the old drift and its smooth hour-long animation put back into the same page, with the new snow hidden. GPU process share of the GPU from the driver's `accumulatedGPUTime` over 8 s, alternating after and before, three rounds, on a Mac busy with other builds.

| GPU process, share of the GPU | Before | After |
|---|---|---|
| New chat | 17.7%, 20.4%, 17.3% | 5.3%, 5.1%, 4.8% |
| Open chat | 0.15%, 0.15%, 0.14% | 0.13%, 0.33%, 0.30% |

Why: the drift's pile-up was a linear transform over an hour, so it moved on every display frame and the new chat's glass blurred it again each time; #6143 stepped the flakes but missed it. It now takes 60 steps. The new, larger bank and the ledge on the message box are still, and cost about 0.1 points in an open chat. The desktop app itself has not been measured.

### #6143 Working status, its icons and the new-chat tint stop redrawing every frame (2026-12-30)
Area: renderer, GPU/energy
Result: improvement
Conditions: Apple M1 Max, macOS 27.2, Playwright Chromium (new headless, Metal, 60 Hz), 2056x1290 at 2x, a page of the real components and styles with three plain panels, theme Winter. GPU process share of the GPU from the driver's `accumulatedGPUTime` (`ioreg -c IOAccelerator`) over 6 s. Run order after, before, after, two rounds each, on a Mac in normal use. The page is not committed.

| GPU process, share of the GPU | Before | After |
|---|---|---|
| New chat, nothing else moving | 9.5%, 9.9% | 0.2%, 0.2%, 0.2%, 0.2% |
| New chat, Winter's snow | 10.9%, 11.2% | 1.9%, 1.2%, 1.4%, 1.5% |
| Shimmering status in two chats | 5.6%, 5.0% | 1.1%, 1.4%, 1.5%, 1.5% |
| Thinking icon in two chats | 5.2%, 4.7% | 1.3%, 1.4%, 1.4%, 1.3% |
| Status rocket in two chats | 3.1%, 2.7% | 1.7%, 1.8%, 1.7%, 1.7% |
| All of a working chat's decorations, two chats | 8.7%, 9.1% | 2.9%, 2.7%, 2.9%, 2.5% |

Why: the shimmer, the thinking and terminal icons and the new-chat tint had no steps and were not on the decoration clock, so each redrew the window on every display frame, and the new chat's glass blurred it again each time. The first three are now on the clock, which ticks 15 times a second instead of 30 (nothing left on it needs more), and the tint moves once a second. In the running app before the change the GPU process used 3.5 to 19% on a ProMotion display; the app itself has not been measured after.

### #6089 iPhone: dragging New chat up and down (2026-12-29)
Area: iPhone app, main thread
Result: improvement
Conditions: Apple Silicon Mac, iPhone 18 Pro simulator, iOS 27.2, 60 Hz, Release build with the debug fixtures, three synthetic computers with 1,500 chats each. A temporary probe in the app moved the open composer up to 240 pt down and back for 6 s, three times; the range is over the three. Main thread time is from each wake of the run loop to its next sleep. Not measured on an iPhone, nor at 120 Hz, where a frame has 8.3 ms.

| While dragging | Before | After |
|---|---:|---:|
| Main thread per frame | 20.3 to 23.6 ms | 7.2 ms |
| Gap between frames, median | 25.4 to 28.5 ms | 16.7 ms |
| Gap between frames, 95th percentile | 43.4 to 46.7 ms | 16.7 ms |
| Smoke pictures drawn in 6 s | 441 to 511 | 184 to 188 |
| Waiting for a smoke picture in 6 s | 973 to 1,172 ms | 24 to 29 ms |

Why: the smoke behind New chat is as tall as what sits on it, so each step of a drag gave it a new size, new pictures and two or three drawings a frame, and past the third picture the main thread waits for the screen. It now keeps its picture and stretches it, and draws only on its own 30 a second. With the smoke off the old build still took 11.0 to 11.6 ms a frame, because each step built the whole New chat screen again; only the parts that move read the drag now (8.3 to 8.5 ms with both). Moving Agents behind it only where it is drawn, not in layout, gave the rest: its rows were laid out again on every frame. Scrolling an open chat with the smoke moving was already smooth (16.7 ms at the 95th percentile, 1.6 to 2.0 ms a frame).

### #6021 Going back and forth between Agents and Library (2026-12-29)
Area: renderer, Library, Agents
Result: improvement
Conditions: Windows 11 Pro desktop, headless Chromium at 1440x1000 and 60 Hz, no CPU slowdown, production renderer on the Local Web UI, the same debug nekkod for both. Synthetic data: 60 chats of 400 messages that each wrote four files, one project, six chats on the board. One run of five laps per build, 1.5 s on each page; medians of laps 2 to 5. `node scripts/perf/library-switch.mjs --laps 5`, with `--renderer` for the earlier build.

| Each return | Before | After |
|---|---:|---:|
| Agents, click to chats on screen | 335 ms | 101 ms |
| Agents, longest gap between frames | 91 ms | 67 ms |
| Library, click to files on screen | 51 ms | 44 ms |
| Library, longest gap between frames | 47 ms | 38 ms |
| Library, full transcripts read | 54 | 0 |
| Library, folders listed | 182 | 0 |

Why: Library read every chat's transcript again on each visit, through the session cache, which holds eight chats, so the ones open on Agents were pushed out. It now remembers each chat's files and reads only chats that changed, outside that cache. Agents is also kept ready behind Library for 10 seconds, as it already was behind Settings and Models. The first Library visit after launch still reads every chat (590 ms before, 647 ms after, one sample each). Past 10 seconds in Library, Agents is built again. Not measured in the packaged app or on real chats, which are longer.

### #5987 Help for small local models in code mode: faster, but no clear gain in tasks passed (2026-12-28)
Area: engine, code mode, local models
Result: improvement in time with code mode; none without it, so it is off there
Conditions: M1 Max laptop, macOS 27.2, release builds, Gemma 4 E4B QAT on the built-in llama.cpp server, one model loaded, memory off, approvals off (No restrictions), no connected tools. Three sets of five tasks, 2 repetitions each. "Unseen" tasks were written after the design; the "tuned" tasks were looked at while building. "Before" on the unseen tasks is the build with #5977, run the same evening. The nekko-bench "before" is from the #5977 entry (30 runs, chats in Guardrails), so it is not like for like. The refusal of breaking edits was on in every "after" run.

| Tasks | Approach | Before: passed | After: passed | Before: median | After: median |
|---|---|---:|---:|---:|---:|
| Unseen | Code mode | 7 of 10 | 8 of 10 | 99 s | 70 s |
| Unseen | Tool list | 7 of 10 | 5 of 10 | 71 s | 88 s |
| nekko-bench | Code mode | 18 of 30 | 7 of 10 | 61 s | 42 s |
| nekko-bench | Tool list | 21 of 30 | 8 of 10 | 71 s | 50 s |
| Tuned | Code mode | not run | 6 of 10 | not run | 40 s |
| Tuned | Tool list | 8 of 10 | 7 of 10 | 53 s | 52 s |

Why: most of a turn was the model thinking aloud, so it now gets the named files up front, acts before it thinks, has its thinking capped and has the named check run for it ([spec](../spec/context/small-local-models.md)). Ten runs a cell is too few to call a pass rate. The tool list lost on the unseen tasks, so the help is limited to code mode, a choice made after seeing these numbers. The goal was every run passing at three times the speed; this is far from it. The model still misreads requests and approves its own mistakes when asked to check them.

### #5977 Code mode on a small local model: as many tasks passed, in half the time with many connectors (2026-12-28)
Area: engine, code mode, local models
Result: improvement
Conditions: M1 Max laptop, macOS 27.2, release build, Gemma 4 E4B QAT on the built-in llama.cpp server, one model loaded, memory off. The five nekko-bench agent tasks (`agent_bench.py`), 3 repetitions a round, two rounds per setup except the tool list with 220 tools (one round). The connected tools are a stand-in MCP server whose tools no task needs. A task stops at 600 s.

| Connected tools | Code mode passed | Tool list passed | Code mode, median task | Tool list, median task |
|---|---:|---:|---:|---:|
| None | 18 of 30 | 21 of 30 | 61 s | 71 s |
| 100 | 20 of 30 | 22 of 30 | 73 s | 136 s |
| 220 | 22 of 30 | 10 of 15 | 90 s | 208 s |

Why: the model wrote its calls in ways the sandbox refused or lost (#5977), and a benchmark run on 2026-12-25 passed 0 of 15 in code mode; that run used an older build and is not a like-for-like "before". Code mode now accepts those calls and, for small local models, offers the file, search and shell tools directly too. The pass rates are too close to call at this sample size, so this is not evidence that code mode solves more tasks. The time comes from the prompt: the tool list sends every connected tool's definition, code mode does not. The model used `run_code` once in the 90 code-mode runs (two that hit the time limit left no transcript) and called the everyday tools directly otherwise, so this measures leaving out the definitions, not writing scripts or using a connected tool. With none connected the mean favoured the tool list (131 s against 112 s), because two code-mode runs hit the time limit. The `implement` task failed in every setup.

### #5974 Nekko Cloud sync: a pulled page saves the state once (2026-12-27)
Area: engine, sync
Result: improvement
Conditions: Windows 11 desktop (32 threads), release build, 3 pages of 200 chats (10 KB of text each) from a stub Nekko Cloud on loopback, into a computer that already knew 21,000 records (`state.json` 7.2 MB). After: two runs; before: one run of the same build with the hold switched off. `cargo test -p nekko-cloud --release --lib pull_speed -- --ignored --nocapture`.

| Metric | Before | After |
|---|---:|---:|
| Time per page | 4,947 ms | 249 and 266 ms |
| Saves of `state.json`, 3 pages | 1,206 | 3 |

Why: the state is one file for the whole account, and it was written after each record and again as the cursor moved. A page's records are now applied with the saves held, then saved once. In the case that led here (0.12.1018, first launch after an update, an 8.8 MB state), 72 pages took 267 s with a median 482 ms of that per page spent waiting for the server; the fix has not been timed on that account.

### #5956 iPhone: Agents and New chat over 4,500 chats (2026-12-27)
Area: iPhone app, main thread
Result: improvement
Conditions: Apple Silicon Mac under heavy other load, Release build of the Swift package, three synthetic computers with 1,500 chats each, medians. Not measured on an iPhone, where each number is larger. `NEKKO_COST=1 swift test -c release -Xswiftc -enable-testing -Xswiftc -DDEBUG --filter NewChatCostTests` in `apps/ios/Protocol`.

| Work, each time it is asked for | Before | After |
|---|---:|---:|
| Finding the chats that need you (once per redraw of Agents; this part landed first in #5961) | 3,600 ms | 0.8 ms |
| Every chat's computer (each grouping by computer) | 1,174 ms | 0.4 ms |
| Grouping by computer | 1,245 ms | 3.6 ms |
| Every computer's chats as one list | 3.3 ms | under 0.001 ms |
| Every computer's activity | 0.76 ms | under 0.001 ms |

Why: Agents stays under the open composer and redraws when any chat on any computer changes. For each chat it rebuilt the state of every chat, so the time grew with the square of the list and typing waited for it. #5961 stopped that for the chats that need you; looking up each chat's computer did the same and is fixed here. "Before" is the app without either change. The combined list, activity and each chat's computer are now worked out once per change. The groups (3 to 13 ms) and a provider's model list (29 ms for 400 models, on each effort step) are also kept until something in them changes. Saving a draft with two photos (9 ms) moved off the main thread.

### #5856 Fleet's map with 2,401 computers (2026-12-25)
Area: renderer
Result: new surface, first measurement
Conditions: Apple Silicon Mac, hidden Electron window with software rendering, 1300x900 at 2x, synthetic computers; script time of one redraw over 60 scroll steps. Compositing and GPU time are not in these numbers.

| View | Computers drawn | Median | Worst |
|---|---:|---:|---:|
| As it opens | 700 | 0.9 ms | 1.3 ms |
| Fit, all in view | 2,401 | 2.3 ms | 2.5 ms |

Why: each kind, state and size is drawn once and stamped, and only what is in view is drawn. Answers from computers are collected for 50 ms, so a large fleet's arrival doesn't redraw the page once per computer.

### #5789 follow-up. Speed contract: press the app rail's buttons without the pointer (2026-12-25)
Area: perf harness
Result: measurement fix (no app performance change)
Conditions: Linux x64, headless Chromium, `--quick --only memory`, the browser's GPU process paused for 700 ms as Settings is pressed.

| Metric | Before | After |
|---|---|---|
| Runs that timed out waiting for the Fixed grid setting | 2 of 19 | 0 of 10 |

Why: the rail opens under the pointer and moves Settings 44 px down, away from it, so the rail closes again. A button measured while the rail is closed looks still, and the press can still land on the page. Waiting for the pointer to be over the button did not fix it either (1 failure in 26 runs). The harness now calls the button's own click. These presses are setup, never timed.

### #5789 Speed contract: click a button of the app rail once it is still (2026-12-25)
Area: perf harness
Result: measurement fix (no app performance change)
Conditions: Apple M5 Max, macOS, headless Google Chrome, 1440x960, production web build of main; the pointer in the middle of the page, then a click on Settings in the rail.

| Metric | Before | After |
|---|---|---|
| Clicks that opened Settings | 1 of 6 | 6 of 6 |

Why: the rail opens when the pointer reaches it and moves its buttons, Settings by 44 px. The press landed on the button and the release beside it. The harness now moves the pointer there and clicks once the button has stayed in place for 150 ms. These clicks are setup, never timed.

### #4880 Opt-in Cargo target slots (2026-12-14)
Area: dev build
Result: mixed (Cargo artifact reuse, no demonstrated wall-clock improvement)
Conditions: Apple M1 Max, macOS 27.2.1, Cargo 1.96.0, one dependency-free offline
library, alternating fresh targets with one pooled cold run and two warm runs.

| Metric | Before | After |
|---|---|---|
| Wall-clock elapsed (ms) | 217, 262, 218 | 391 (cold), 239, 229 (warm) |
| Cargo result | Compiling, Compiling, Compiling | Compiling, Fresh, Fresh |

Why: the pool reuses compiled output, but process startup, compatibility probes
and cache accounting matter at this scale. This is a fixture measurement, not a
Nekko Agent workspace speedup claim. Source: `node --test scripts/storage-pool.test.mjs`.

### #123 Short title (YYYY-MM-DD)
Area: dev build | packaging | renderer | GPU/memory | local inference | engine daemon | perf harness
Result: improvement | regression | mixed | no effect | measurement fix
Conditions: machine, OS, browser, warm/cold, sample size

| Metric | Before | After |
|---|---|---|
| ... | ... | ... |

Why: one sentence on what changed. Source: the PR, a report, or a commit.
```

Only record numbers that were actually measured, quoted exactly from their
source. If a PR was performance-motivated but measured nothing, list it under
[Unmeasured](#unmeasured) instead of guessing.

This is the canonical, cumulative Markdown source for future performance articles;
update an entry when final CI results arrive, not just when a PR is opened. Include
PR/commit links, hardware and workload, exact samples, what changed, what did not
improve, and the remaining question. Keep microbenchmarks, CPU-profile samples,
profiled diagnostics and full product gates separate. Do not infer causality from
single sequential runs or compare different machines as a time-series speedup.
Link durable reports where possible: CI artifacts can expire, so retain the key
numbers and conditions here even when raw traces are linked elsewhere.

### #6230 Cold, warm and damaged Library preview reads (2026-12-31)
Area: engine and Cloud, local HTTP bodies
Result: cache measurement, not billed traffic
Conditions: Windows, one `cargo test -p nekko-cloud --test library_live -- --nocapture` with two isolated clients, fake auth and fresh in-memory PGlite. Use the environment in `crates/nekko-cloud/tests/library_live.rs` including `DEV_PREVIEW_METRICS=1` on the dev API. The synthetic 11,831-byte data URL exercises sealing and storage, not pixel decoding.

| Metric | Cold then warm | Corrupt then warm |
|---|---:|---:|
| Successful reads | 2 | 2 |
| Network batches | 1 | 1 |
| Batch request / response body bytes | 61 / 16,594 | 61 / 16,594 |

Four successful reads and two single-item batches imply two hits and two misses. The late preview push had 16,603 request bytes and 99 response bytes, no original upload and no original history. Each client's marker pull was 178 response bytes. The dev-only meter records whole JSON bodies, including any other records on mixed pages, not HTTP headers, TLS, transit compression or production savings. Source: [#6230](https://github.com/nekko-labs/nekko-agent/issues/6230).
### #6231 Share pending chat photos even during eviction (2026-12-31)
Area: desktop renderer, chat
Result: fewer duplicate host calls, with a lower retention ceiling for large photos
Conditions: Windows, one Vitest run per version of `remoteImages.test.ts` against the original and updated fetch cache. Synthetic fetcher, no real network.

| Metric | Before | After |
|---|---:|---:|
| Host calls for 65 distinct URLs plus two concurrent repeats | 67 | 65 |
| Host calls for nine sequential 4 MiB entries, then newest and oldest again | 9 | 10 |

Why: active reads no longer compete with completed pictures for cache space. The oldest large picture now needs reloading after the 32 MiB source-byte limit. No claim about latency or billed bytes. Source: [#6231](https://github.com/nekko-labs/nekko-agent/issues/6231).

### #6204 Library reads two visible previews together (2026-12-31)
Area: desktop renderer, Library
Result: fewer original reads in a fixture, not a network or timing measurement
Conditions: hidden Windows Electron, one run each of `apps/desktop/scripts/library-copies-sandbox.cjs` at `779537b7f` and `dfc9e4e7b`. Only the second fixture offers separate previews for Forest and Lake.

| Metric | Before | After |
|---|---:|---:|
| Original reads for Forest and Lake | 2 | 0 |
| Preview batches for those images | 0 | 1 |
| Pictures displayed across the Library | 6 | 6 |

Why: on a host with separate previews, the two visible cards can ask for their stills together instead of reading both local copies. The fixture uses a mock bridge. Production egress, time to display and chat cache hit rates remain unmeasured. Source: [#6208](https://github.com/nekko-labs/nekko-agent/pull/6208).

### #5822 Return to 200 automations (2026-12-31)
Area: desktop renderer, Agents and Automations
Result: stress measurement, not a product speedup
Conditions: Windows hidden Electron at 1440 x 900, `npm run perf:automations`, ten visits per mode. Synthetic 200 workflows, one 50-step workflow, 365 daily results across the set. One slow remote computer. One run, including the first visit. All durations are two-frame UI probes, not physical-device results.

| Metric | Trip 1 | Trip 10 |
|---|---:|---:|
| List / return to Agents, ms | 354 / 36 | 26 / 34 |
| Map / return to Agents, ms | 45 / 29 | 32 / 36 |
| Outstanding map reads | 2 | 2 |

List and Map p90 visit times were 35 and 38 ms respectively, and both returns 34 ms. Filtering to the failing 50-step flow and opening it took 88 ms, typing a draft 34 ms. No listeners remained after return. The short hidden interval checks new reads, not GPU redraws. Block dragging and the future list and editor (#5814, #5815) are not covered. Source: [#5822](https://github.com/nekko-labs/nekko-agent/issues/5822).

### [#5957](https://github.com/nekko-labs/nekko-agent/issues/5957) Returning to Agents on iPhone (2026-12-27)
Area: iOS, Agents list
Result: improvement in one list calculation, not a tap-to-screen measurement
Conditions: Apple M1 Max, macOS 27.2.1, optimized Swift tests (-enable-testing -DDEBUG for test fixtures). Temporary FleetTests probe against ac909d605: three fake online computers with 500 distinct chats each, one running and one needing attention. Same preloaded summaries, project grouping, no search. ContinuousClock on the main actor, old then new per pair, one warm-up then five pairs; identical results asserted.

| Needs you filter | Before (seconds) | After (seconds) |
|---|---:|---:|
| Median | 0.372149625 | 0.000415333 |
| Worst | 0.440226083 | 0.0004155 |

Why: the old filter called `activity(on: nil)` once per chat. The new list snapshot reads it once, then filters by ID. This excludes SwiftUI, the rest of navigation and the composer. Check Back then New chat on a busy physical phone separately.

### #5857 One organization of 5,000 people and computers (2026-12-25)
Area: Nekko Cloud API, renderer
Result: improvement (heartbeats after a restart), and first numbers at the new limit
Conditions: Apple M1 Max, macOS, Node 26.8.1, `npm run probe:orgs`: the real API on loopback over in-memory Postgres (PGlite) in the same process, 5,000 members with one computer each, every computer beating once per 30 s, the whole Computers list read every 5 s. Before: 2 runs; after: 3 runs. Not production Postgres: no network round trips, one statement at a time.

| Metric | Before | After |
|---|---|---|
| First beat of each computer, median | 12.0, 7.3 ms | 6.3, 6.1, 6.0 ms |
| First beat of each computer, p99 | 1,638, 558 ms | 125, 148, 100 ms |
| First beat of each computer, worst | 4,138, 927 ms | 423, 422, 389 ms |
| Later beats, p99 | 95, 84 ms | 72, 70, 142 ms |
| Whole list (5 pages, 1.24 MB) during first beats, median | 725, 605 ms | 483, 468, 461 ms |

Why: a beat with the full checks took the organization's exclusive lock and about eight round trips, so computers coming back after a restart went through one at a time. It now shares the lock and checks everything in one statement. Later beats don't touch the database, before or after; their numbers vary with the list reads. Settings (hidden window, 1200 and 390 px wide): finding one computer among 5,000 took 15 and 5 ms, showing 100 more rows 35 and 34 ms (one sample each).

### #5906 Cold chat paint with dependency controls (2026-12-26)
Area: renderer, cold chat switch
Result: the original run missed the 48 ms gate. Both matched head samples passed and fell within the base range.
Conditions: Linux, AMD EPYC 7763 (4 threads), Chrome/159.0.8154.58. The original p95 attempts at `3711edd20` were 48.7, 51.3 and 54.1 ms. The same runner then alternated unprofiled attempts in the order below.

| Cold frame paint (ms) | Base 1 | Head 1 | Head 2 | Base 2 |
|---|---:|---:|---:|---:|
| p50 | 35.7 | 35.7 | 36.7 | 36.7 |
| p95 | 49.7 | 47.5 | 46.8 | 46.2 |

The unchanged base also missed once. The two pairs do not establish a consistent regression or a speedup. Keep the gate unchanged and track the variation in [#712](https://github.com/nekko-labs/nekko-agent/issues/712). [CI report and matched comparison](https://github.com/nekko-labs/nekko-agent/actions/runs/51830084349/job/160237026717).

### #5906 Confirmed dependency pilots through the local daemon (2026-12-26)
Area: worktree dependency preparation
Result: npm seed/restore correctness repaired; no performance benefit established
Conditions: Apple M1 Max, macOS 27.2.1, local APFS, debug daemon, installed
Homebrew Node 26.8.1/npm 11.19.0 and an empty scoped cache. Node fixture: one
local workspace and no public tarballs. Rust fixture: two local crates,
Rust/Cargo 1.96.0, Xcode 27.3, and previously tested sccache 0.23.0. Times are
request samples after checkout creation (two npm samples and one per Rust
condition), not a matched benchmark.

| Confirmed request | Outcome / wall time |
|---|---|
| npm seed at `2e92035cf` | HTTP 400 at sandboxed Node startup; no successful sample |
| npm seed after fix | `seeded`, 1.769937833 s / 1.767785875 s |
| npm restore after seed | `restored`, 979.952417 ms / 935.399334 ms |
| Rust warm, cold | `compiled`, 5.463312000 s |
| Rust warm, repeat | `compiled`, 5.434021500 s |

The npm fix lets the loader open the system root directory itself and uses
an empty OpenSSL config rather than a host config. A second reproduced failure
came from npm renaming a temp entry while the daemon counted the stage; the
live check now tolerates that race and rechecks strictly after the process exits.
Restore resolved the local workspace without running lifecycle scripts or
advancing saved setup readiness.
The Rust repeat retained a second compiler cache artifact and the route did not
report a hit count. These are smoke timings, not a comparison with scoped warm
npm or Rust without a wrapper. No public tarball or native npm package, actual
project workload, cross-checkout reuse, or time-to-first-passing-test benefit
was verified. Both pilots remain off by default.

### Verified Node snapshot adapter versus scoped warm npm (2026-12-26)
Area: worktree dependency preparation
Result: regression on the measured fixture; leave the experimental adapter off
Conditions: Apple M1 Max, macOS 27.2.1, same local APFS volume, Rust release
optimization, Node 26.8.1 (ABI 147), npm 11.19.0. One synthetic fixture with 128
locally generated cached tarballs, one literal workspace and one incompatible
optional package. Nine fresh destinations per method, sequentially alternating
which method went first. No host cache or network. The warm comparison was
`npm ci --offline --ignore-scripts` with the same npm flags and scoped cache.
Restore time includes eligibility, both integrity walks, clone and activation;
first probe adds a fresh Node process resolving the installed package and the
local workspace. The lifecycle and native build canaries did not run.

| Metric, ms | Scoped warm npm | Verified APFS restore |
|---|---:|---:|
| Dependency files, median | 1,113.64 | 2,778.15 |
| Dependency files, slowest (nearest-rank p95, n=9) | 1,292.98 | 2,899.43 |
| First passing probe, median | 1,163.35 | 2,824.19 |
| First passing probe, slowest (nearest-rank p95, n=9) | 1,339.47 | 2,946.93 |
| Failures | 0 of 9 | 0 of 9 |

Dependency-file samples (ms): warm npm `1159.62, 1125.37, 1109.87, 1113.64,
1078.22, 1121.53, 1292.98, 1108.85, 1094.38`; verified restore `2795.75, 2899.43,
2737.20, 2784.07, 2778.15, 2733.29, 2831.64, 2751.15, 2725.15`. Seed publication
cost 4,720.51 ms once and recorded 76,473,968 logical bytes with metadata
allowance; it is not included in hit timing or a measurement of disk allocation.
The whole restore copies less by using APFS clones, but verifies every file
before and after cloning. This fixture shows no latency benefit from that trade.
Checkout creation, contention, physical storage, and actual project builds were
not measured. Reproduce with the `verified_restore_vs_warm_npm` test described
in the [integration contract](build-storage.md#verified-node-snapshot-adapter).
### Local Rust compiler warming fixture (2026-12-26)
Area: daemon build setup
Result: cache hit, but slower on the fixture; leave disabled
Conditions: arm64 macOS 27.2.1, APFS, Rust/Cargo 1.96.0, Xcode 27.3, sccache 0.23.0. One matched two-crate fixture with non-incremental compilation for the dependency only. One sequential sample per condition via the exact new module in a focused test harness, while a separate local daemon test binary was compiling. Includes approval, metadata, temporary target setup and teardown, and optional server startup and stats. Compiles tests without running them.

| Condition | Wall time | Rust cache hits |
|---|---:|---:|
| No wrapper | 980.965542 ms | n/a |
| Cold prewarm | 1.554995167 s | 0 |
| Foreground compile after prewarm | 1.499688167 s | 1 |

An otherwise identical compile under another trust scope missed. Cache startup and the continuing need to compile/link the main test mean this small run did not demonstrate a speedup, even before charging for the warm job. This is not a first-passing-test, repeat-edit, or four-chat load benchmark; cross-checkout hits, toolchain/target/feature variations, aggregate disk pressure and crash recovery are unverified. Reproduce with the `optional_sccache_reuses_only_eligible_artifacts_and_not_another_scope` daemon test and a trusted `NEKKO_RUST_WARM_SCCACHE` path.

### #5844 Run twelve iPhone capture recipes only on demand (2026-12-25)
Area: CI runner
Result: less scheduled work, not a measured wall-clock change
Conditions: [Native iOS 51662495042, attempt 1](https://github.com/nekko-labs/nekko-agent/actions/runs/51662495042/attempts/1), hosted Macs, full suite. XCTest case times summed across three successful fixture jobs. After is selection tested locally, not a timed hosted run.

| Metric | Before | After |
|---|---|---|
| Capture recipes selected in fixtures / chat / heavy | 5 / 5 / 2 | 0 / 0 / 0 |
| Combined time of those cases | 712.986 s | Not scheduled |

Why: these pictures are not compared in CI. Their checks run in other tests, including new assertions for artifact text, suggestion acceptance and the mic. Jobs overlap, so the sum is not time saved on the critical path. Check the next full run for job durations.

### #5843 Share default computer settings and composer launches (2026-12-25)
Area: iPhone UI tests
Result: improvement in the matched local selection, not a hosted CI measurement
Conditions: Apple M1 Max, macOS 27.2.1, Xcode 27.3 Debug, separate fresh iPhone 18 Pro simulators on iOS 27.2. One serial XCTest run each, without retries. Baseline `4daa84148`. All ComputerSettingsEvidenceUITests, plus ComposerConfigurationsEvidenceTests/testChat and the chip width check now inside it. Build and boot excluded.

| Metric | Before | After |
|---|---|---|
| Launches | 15 | 10 |
| Settings | 177.592 s | 127.713 s |
| Composer | 79.357 s | 78.857 s |
| Total XCTest time | 256.948 s | 206.570 s |

Why: visit the default settings once instead of five times. Restoring Advanced in the composer costs another interaction, and the small difference there may be noise. Check hosted job times separately.

### #5792 Native iOS uses the image's own iPhone simulator (2026-12-25)
Area: CI runner
Result: improvement in the simulator's boot; about 1 min 20 s sooner through the first UI test, and no difference shown for the whole job
Conditions: Apple M1 Max, macOS 27.2.1, macOS 27.2 guest with 8 vCPUs and 5 GB, both jobs in copies of one saved VM. The pairing leg's real steps, light only, one run each (run 51696361888), both passed. The Mac was in use, with the live runner's VM beside them.

| Metric | Before (new iPhone 18 Pro) | After (the image's, warmed before the save) |
|---|---|---|
| `simctl bootstatus`, elapsed | 2:01 | 0:19 |
| Start of the simulator step to the end of the first UI test (notification warm-up) | 6:32 | 5:13 |
| Whole simulator step | 15:17 | 14:51 |
| Whole job | 24:40 | 24:39 |

Why: a new simulator migrates its data on its first boot; the image's iPhone did that before the VM was saved. Part of the gain goes back right after the boot: the first UI test's runner took 104 s to start on the image's iPhone and 54 s on the new one, cause not known. The rest of the job is not a fair comparison, since a live CI job started beside the "after" run's pairing journey. Only our own runner's saved VMs gain; on a hosted Mac the image's iPhone was not booted before.

### #5757 CI jobs start from a saved VM (2026-12-25)
Area: CI runner
Result: improvement in idle memory and time to take a job; no effect measured on Native iOS's own simulator boot
Conditions: Apple M1 Max, macOS 27.2.1, macOS 27.2 guest with 8 vCPUs and 5 GB, real GitHub jobs through the real supervisor. The Mac was in use and often ran a second VM or a simulator (load average 5 to 187), so times are not comparable to the second. One cold run at load 217 is left out (107 s).

| Metric | Before (normal boot) | After (restored) |
|---|---|---|
| Idle runner's memory, Balanced | about 5 GB (one VM kept ready) | 0 |
| VM started to job running, s | 45.6, 42.6, 43.7 | 12.1, 12.1, 12.0, 24.1, 23.8, 11.4 |
| New iPhone simulator, first boot, s | 204, 202 | 243 |
| The image's own iPhone Pro, warmed before the save, s | not measured | 36 (a new one in the same VM: 313) |
| Making the saved VM, min | n/a | 12.7, 15.5, 12.6 |
| Saved memory file, GB | n/a | 2.0 |

Why: the guest has already started macOS, signed in and loaded the runner when it is saved. A simulator's slow first start is its own data migration, so only a device that was started before the save skips it. The first version warmed the image's first iPhone, which is the iPhone Duo with an iOS runtime of its own; it now warms the newest iPhone Pro.

### #5704 Winter snow and aurora move on one shared tick (2026-12-24)
Area: renderer
Result: improvement
Conditions: Apple M1 Max, macOS 27.2.1, Playwright Chromium 1255 (new headless, Metal), 1728x1080 at 2x, the real `WinterBackground` under six panels, two of them frosted as the composer is; GPU process share of the GPU from the driver's `accumulatedGPUTime` (`ioreg -c IOAccelerator`) over 8 s, three runs, on a Mac busy with other builds

| Metric | Before | After |
|---|---|---|
| GPU, snow (day) | 8.29%, 7.13%, 8.45% | 1.71%, 1.50%, 1.69% |
| GPU, snow and aurora (night) | 8.47%, 7.47%, 8.36% | 1.52%, 1.74%, 1.59% |

Why: every flake moved on every frame, and each move redraws the whole window. The flakes and the aurora now move 12 times a second, together. Together is what counts: in a prototype at 12 a second with each flake on its own tick the GPU stayed at 7.23% and 7.04%. With no frosted panel on the page the GPU process reads 0% either way. Not measured in the app, where a ProMotion display runs at up to 120 frames a second.
### #712 The app's words in other languages: opening a chat and typing (2026-12-24)
Area: renderer
Result: no difference seen when opening a chat; a small cost per key, removed.
Conditions: Apple M5 Max, macOS, headless Google Chrome, production web builds, one release nekkod for all, a Mac in normal use. `node scripts/perf/run.mjs --only latency --no-gpu --report-only`. Before is `aba69c00a`, after is `72aa77273` (#5747), fixed is after plus `currentLang`. Two sets: before / after / after / before / after / before / before / after, then before / after / fixed / fixed / after / before.

| Mean, ms (samples) | Before | After | Fixed |
|---|---:|---:|---:|
| Cold chat, frame painted, set 1 | 11.8 (132) | 11.2 (132) | - |
| Cold chat, frame painted, set 2 | 11.0 (66) | 12.4 (66) | 11.4 (66) |
| Key to paint in the message box, set 1 | 2.94 (600) | 3.10 (600) | - |
| Key to paint in the message box, set 2 | 2.96 (300) | 3.01 (300) | 2.95 (300) |

Why: the two sets disagree on cold chats, so what #5747 showed on Linux (1.5 ms at p95 in both pairs) was not reproduced, nor ruled out for a slower computer. Each text worked out the language again from the setting and the computer's list, and the message box draws again on each key. It is now worked out once and kept until either changes.

### #5661 ChatGPT reconnect: isolate chat rendering cost (2026-12-24)
Area: renderer
Result: a small local cold-paint increase in both pairs, not a reproduction of the larger Linux gap.
Conditions: Apple M1 Max, macOS 27.2.1, HeadlessChrome 159.0.8154.6, production web builds and one fixed development daemon. Four runs of `node scripts/perf/run.mjs --only latency --no-gpu --report-only`, 33 cold and 40 warm switches per run. Both builds used [3f96d7a4b](https://github.com/nekko-labs/nekko-agent/commit/3f96d7a4be29b3557d742fe931e07e147dff856f); the control restored only `ChatPane.tsx` from `d9e405a8a`.

| p95 ms, in run order | Control 1 | PR 1 | PR 2 | Control 2 |
|---|---:|---:|---:|---:|
| Cold chat, frame painted | 20.9 | 21.0 | 21.6 | 21.1 |
| Cold chat, recent history painted | 35.6 | 35.6 | 38.5 | 37.7 |
| Warm chat, painted | 10.5 | 10.6 | 10.9 | 11.1 |

The mock uses `openai-compat`, so the ChatGPT-only catalog request does not run. These pairs test shared rendering, not sign-in latency. In the [second Linux comparison](https://github.com/nekko-labs/nekko-agent/actions/runs/51409102101/job/158879933074), both unchanged samples also missed the 48 ms cold-paint gate (50.5 and 48.4 ms versus 53.3 and 51.1 ms on the PR). That comparison tested the whole PR, not just the pane. The cause of the extra time is unresolved. See [#5677](https://github.com/nekko-labs/nekko-agent/pull/5677) and [#712](https://github.com/nekko-labs/nekko-agent/issues/712).

### #5674 Speed contract: wait for the app rail to close before a measured click (2026-12-24)
Area: perf harness
Result: measurement fix (no app performance change)
Conditions: Apple silicon Mac with 18 cores, macOS, debug nekkod, `--only memory`, pointer resting on the
app rail and its close delay raised from 60 ms to 1.5 or 4 s to stand in for a slow runner, 5 runs a side.

| Metric | Before | After |
|---|---|---|
| Runs that stopped with "switch to Perf chat 07 did not paint" | 3 of 5 | 0 of 5 |

Why: the harness moved the pointer off the rail and waited a fixed 350 ms. On a runner that took longer
to close it, the click landed on the rail's backdrop and opened no chat. This was 7 of the 27 failed
speed contract jobs between 2026-12-16 and 12-23. The click now waits until nothing covers the card,
and says what covers it if that takes 10 s. The timed part starts at the click, as before.

### #5633 Agent updates wait for typing (2026-12-23)
Area: renderer
Result: improvement when agents only change the panel; no effect measured when the busy agents are the ones open on the board.
Conditions: Ryzen 9 9950X3D, Windows 11, headless Chromium, the same dev-daemon nekkod, production web builds, order base / change / change / base. `node scripts/perf/run.mjs --only busy-panel --grid --panel-chats 1500 --cpu-slowdown 4 --report-only`: 1,500 chats, six windows open, five other chats finishing turns, 150 keys 45 ms apart, CPU slowed four times.

| Keypress to paint, ms | Base 1 | Change 1 | Change 2 | Base 2 |
|---|---:|---:|---:|---:|
| Agents working, p50 | 41.7 | 28.7 | 33.3 | 48.8 |
| Agents working, p95 | 123.7 | 66.5 | 57.9 | 117.2 |
| Agents working, max | 198.4 | 87.6 | 96.3 | 182.0 |
| Nothing working, p50 | 24.8 | 25.5 | 26.8 | 25.1 |
| Nothing working, p95 | 40.5 | 39.5 | 40.3 | 35.2 |

Why: React finishes ordinary pending updates in the same pass as a keystroke, so a key landing after an agent's event rendered the panel and board first. While someone types those updates are now transitions, moving cards skip their flight (it laid the page out once per card), the message box subscribes only to the chats it shows, and one event starts one chat list read instead of one per open window. An earlier build with only the flight, subscription and duplicate-read fixes did not help with the busy chats open on the board (p50 / p95 80.3 / 250.5 before, 88.5 / 246.4 after, one run each). Still open: what a busy open window costs a keystroke, and the packaged desktop app, neither of which this measures. The `busy-panel` probe is new and report-only.

### #712 Chat selection without a mid-click layout (2026-12-22)
Area: renderer
Result: faster local frame paint; no consistent improvement in newest-history or typing p95.
Conditions: Apple M1 Max, macOS 27.2.1, HeadlessChrome 159.0.8154.6, Node 26.8.1, the same debug nekkod and production web build settings. `node scripts/perf/run.mjs --only latency --no-gpu --report-only`, base `360fb72cf`, change, change, base. Each run: 40 warm and 33 cold switches, 150 keys. Terminal skipped. These local samples are not the Linux CI gate.

| p95 ms | Base 1 | Change 1 | Change 2 | Base 2 |
|---|---:|---:|---:|---:|
| Warm switch | 11.6 | 11.1 | 10.8 | 11.8 |
| Cold frame | 24.1 | 22.5 | 22.0 | 24.7 |
| Cold newest history | 46.7 | 49.7 | 45.4 | 48.9 |
| Composer while streaming | 8.2 | 7.7 | 8.8 | 7.1 |

The sidebar measures its selection highlight in the pre-paint frame rather than during the commit. Empty selection resets and unrelated Focus window renders are avoided. Separate `--quick --profile --dump-trace` diagnostics (11 cold clicks each) showed median click dispatch duration 16.316 to 9.220 ms, with nested layout and style work 6.260 to 0 ms. This moves work out of the click, not out of the frame entirely. [Original CI baseline comparison](https://github.com/nekko-labs/nekko-agent/issues/712#issuecomment-7920014851) and [paired traces](https://github.com/nekko-labs/nekko-agent/issues/712#issuecomment-7921356231). The open question is how much tail latency remains on Linux.

### #5421 Desktop Library sidebar paging (2026-12-20)
Area: renderer
Result: fewer initial thumbnail-cache requests in an isolated fixture; latency and memory were not measured.
Conditions: Apple M1 Max, macOS 27.2.1, hidden Electron 45, 1280 × 820 CSS viewport,
default dark theme, one fresh fixture profile per run and 55 synthetic files (28 documents,
27 images). Unchanged base `e419d7fec` versus the changed renderer.

| Metric | Before | After |
|---|---:|---:|
| Initial sidebar rows | 55 | 24 |
| Initial thumbnail disk-cache requests (stubbed IPC) | 71 | 24 |
| Unique paths requested | 55 | 24 |

Why: the sidebar mounts the first 12 rows per group, and rows and tiles share a bounded
revision-keyed lookup cache. In the same fixture, a delayed PNG decoded in both its row
and tile without changing either box. Source: matching captures and checks in the PR for #5421.

### #5355 Panel input while a reply streams (2026-12-19)
Area: renderer, perf harness
Result: mixed. Lower wheel latency, no demonstrated typing gain.
Conditions: Ryzen 9 9950X3D, Windows, headless Chromium, Local Web UI,
1440×450, 1,000 messages, mock provider at 300 tokens/s. One fresh browser
per run. Base [34932793e](https://github.com/nekko-labs/nekko-agent/commit/34932793ef9267c465c4ed088fc7f5d90109c2fd)
with the new probe versus the changed renderer, sequential, not a product gate.

| Metric (ms, p50 / p95) | Before | After |
|---|---|---|
| Agents wheel to observed movement (40) | 61.93 / 66.59 | 47.66 / 49.26 |
| Monitors wheel to observed movement (40) | 49 / 64.83 | 47.75 / 50.13 |
| Prompt key to paint (150) | 14.5 / 20.3 | 14.3 / 20.6 |

Ordinary scrolling no longer needs a blocking root zoom listener. Wheel times
include CDP and a frame observation, not a presentation timestamp. Moving the
deferred estimate to the gauge and caching tool paths did not establish a typing
speedup. Intermediate typing p95s were 21.8 and 20.2 ms. Real local inference
and longer sessions remain unmeasured. Source: `node scripts/perf/run.mjs --only board-input --no-gpu`.

### The startup splash plays again on launch (2026-12-16)
Area: desktop launch | Result: regression, deliberate. The app is fully revealed about 1.6 s later than with the quiet cover. The app frame reaches the DOM about 4 ms later at the median.

Conditions: Apple Silicon Mac, Electron 45 (the installed binary), `electron-vite build` of this branch (splash) and of its base, commit 0b4ca509a (quiet cover). The real renderer and real preload load from `out/renderer/index.html`, in a hidden, off-screen, non-focusable window with an isolated profile, `showInactive` as the splash needs a visible document. The main process is not started: no engine, so the app mounts with its skeletons. One seeding launch, then 20 returning-user launches per build (two interleaved batches of 10, base and splash alternating). Harness: `apps/desktop/scripts/launch-timing-sandbox.cjs`. Not an installed or signed build, and no frames were compared on screen.

| Metric (ms from navigation start, median over 20; min to max) | Quiet cover (base) | Splash (this change) |
|---|---|---|
| Launch screen first shown (`cover-added`) | 88 (79 to 95) | 91 (83 to 230) |
| App frame in the DOM (`frame-in-dom`) | 119 (110 to 128) | 123 (113 to 262) |
| First contentful paint | 108 (92 to 144) | 116 (100 to 248) |
| Launch screen removed, app fully revealed | 328 (312 to 336) | 1928 (1918 to 2092) |
| Launch screen on screen (removed minus shown) | 239 (228 to 244) | 1834 (1833 to 1866) |

Why: the splash stays over the app until its zoom ends, which here is about 1.9 s after navigation start. The zoom is 1.05 s long, so the zoom starts near 0.8 s, earlier than the 1.25 s pixel build the code sets; the cause of that gap is not traced. The first-frame numbers differ by 4 to 8 ms at the median, inside the spread of the runs, so the cost is the animation, not the window or the page. The quiet cover was on screen for about 240 ms: a faint outline of the cat (opacity 0.16), then a fade. The timeline shows the splash's animations running from about 90 ms to 1.1 s, with the cover removed at about 1.9 s. Frames were not captured: the off-screen window never produced a capture, so the visual result is not verified here. Source: this change.

### #5077 React's dev bookkeeping is off under `npm run dev` (2026-12-15)
Area: dev build | Result: improvement (development only)

Conditions: Windows 10.0.26300, Ryzen 9 9950X3D, Electron 45.0.0, the real desktop app in an off-screen window, the dev-daemon nekkod, mock provider, a local copy of a real profile with about 2,200 chats, a long chat open. Ctrl+N to the new message box holding focus, sampled per frame, no profiler. The machine was in normal use. Dev runs serve the renderer from Vite; on and off alternated, two launches of three new chats each.

| Ready to type (ms, in run order) | Samples |
|---|---|
| Dev, bookkeeping on | 289, 271, 288, 303, 283, 222 |
| Dev, bookkeeping off | 180, 155, 134, 162, 147, 137 |

The longest frame went from 280, 262, 259, 286, 271, 214 ms to 168, 145, 126, 154, 137, 130 ms. A second frame of 57 to 74 ms, about 0.7 s after the key press, remains in both.

Why (#5068): React's development build records an async stack for every element and writes every re-rendered component, with a diff of its props, to the Performance panel. A CPU profile of one new chat put most of the remaining pause there. Both are now off unless `localStorage.reactTracks` is `'1'`. Production React has neither.

The same harness measured #5075 in the desktop app, which that entry could not. Before is main with #5076 but without #5075.

| Ready to type (ms, in run order) | Before #5075 | With #5075 |
|---|---|---|
| Dev, two launches of three | 505, 442, 461, 518, 455, 459 | 408, 371, 350, 406, 341, 334 |
| Optimized build, one launch of three (not an installed app) | 108, 83, 77 | 55, 47, 44 |

With #5075 the optimized build had no frame over 50 ms. Correction to #5075: the provider-list wait it describes was not this profile's delay. `providers:list` took 2 ms on the running app (14 ms for the first of eight calls).

### #5075 A new chat opens with a shorter pause (2026-12-15)
Area: renderer | Result: improvement

Conditions: Windows 10.0.26300, Ryzen 9 9950X3D, headless Chromium, 1440×1000, Local Web UI, same release nekkod, mock provider. Data: a local copy of a real profile with about 2,200 chats, a long chat open, Ctrl+N pressed once per fresh browser. Builds of main and of this branch alternated in three rounds of three (n=9 each). The machine was in normal use. A CPU profile and a timeline were recording in every run, so absolute times are high. "Ready" is the key press to the new message box holding focus, polled about every 10 ms.

| Metric (median of 9, ms) | Before | After |
|---|---:|---:|
| Ready, no throttling | 134 | 93 |
| Longest frame, no throttling | 79 | 64 |
| Ready, 4x CPU throttling | 901 | 596 |
| Longest frame, 4x CPU throttling | 580 | 394 |

Samples, ready, no throttling: before 139, 99, 131, 122, 141, 144, 141, 134, 130; after 93, 93, 101, 86, 87, 88, 95, 79, 95. At 4x: before 969, 854, 907, 948, 847, 895, 901, 809, 929; after 846, 661, 629, 554, 587, 540, 630, 533, 596.

Why (#5068): the Agents panel searched every chat once per window and filtered them once per group; it now files them in one pass. The dot wave's first draw moved out of the mounting frame, the focused message box lets go before it is removed (its removal forced a layout of the whole window), and an unchanged provider list no longer re-renders the window. One frame over 50 ms remains.

Not measured: a new chat also waited for the provider list, which nekkod can hold for up to 4 s when a Claude login has never been read successfully, and for a model catalog when the list was empty. It no longer waits when a working provider is known. The mock provider answers at once, so these numbers do not show that wait, and the packaged desktop app was not measured.
### #5056 Merged monitor, catalog and streaming results (2026-12-15)
Area: renderer and engine daemon | Result: mixed

[Baseline 1cfe0f9a2](https://github.com/nekko-labs/nekko-agent/commit/1cfe0f9a2e4db4ed6b54eb09228ea21823a84481) → [merged main b8ede085c](https://github.com/nekko-labs/nekko-agent/commit/b8ede085c9f1ba1c9c7f3dda9f6596703b95bc45) on 2026-12-15. Includes [monitor reads #5057](https://github.com/nekko-labs/nekko-agent/pull/5057), [streaming styles #5065](https://github.com/nekko-labs/nekko-agent/pull/5065) and [model catalog #5058](https://github.com/nekko-labs/nekko-agent/pull/5058). Other commits also landed between revisions. Earlier cleanup is already in the baseline; fewer lines are not a runtime result.

Overlapping reads fell **96.9% per monitor transport at width 32** and **98.4% for the catalog at width 64**. Commands and single-consumer read counts stayed unchanged. This measures avoided work, not a proportional speedup or GPU serving capacity.

Windows 10.0.26300, Ryzen 9 9950X3D, Node 26.14.0, Cargo 1.96.0. Values below are baseline → merged unless otherwise labeled.

#### Monitor reads

40 bursts of five snapshots per consumer, using simulated desktop IPC and web HTTP. Two cancellation commands per burst. Each transport is counted separately.

| Consumers | Desktop reads | Web reads | Commands per transport |
|---:|---:|---:|---:|
| 1 | 200 → 200 | 200 → 200 | 80 → 80 |
| 8 | 1,600 → 200 | 1,600 → 200 | 80 → 80 |
| 32 | 6,400 → 200 | 6,400 → 200 | 80 → 80 |

#### Headless model catalog

Authenticated loopback GET /v1/models, release build, four Tokio workers. One warm-up and 40 measured bursts per width. The policy requests a 5 ms sleep and constructs 256 rows. Each revision served 4,200 timed requests with status 200 and identical bytes within its run. Nearest-rank latency includes body transfer; throughput includes the harness checks.

| Width | Requests | Policy reads | p50 µs | p95 µs | p99 µs | Requests/s |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 40 | 40 → 40 | 15489 → 15447 | 16344 → 16498 | 16867 → 16646 | 64.0 → 64.2 |
| 8 | 320 | 320 → 40 | 15318 → 15412 | 16152 → 16569 | 16659 → 16898 | 513.3 → 514.9 |
| 32 | 1280 | 1280 → 40 | 14948 → 15092 | 16371 → 15999 | 16714 → 16231 | 2064.3 → 2069.8 |
| 64 | 2560 | 2560 → 40 | 14774 → 14859 | 16742 → 15633 | 18329 → 15853 | 4082.5 → 4123.7 |

At width 64 p99 fell 13.5%, but p50 rose at every width above one. At width 8 all three percentiles worsened; single-request p95 also rose. Throughput changed by at most about 1%. A single run per revision with timer-sensitive synthetic work does not establish a sustained throughput gain.

#### Streaming frames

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

For headless serving, bound queue depth, bytes and deadlines per tenant, route to warm replicas and evaluate continuous batching. Benchmark sustained GPU traffic, queueing, time to first token, tokens/s and tail latency before sizing a fleet. No live model, native mobile or multi-tenant load was tested. [Reproduction and capacity planning](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/monitor-catalog-performance.md).

### #5063 Less style work while a reply streams (2026-12-15)
Area: renderer | Result: mixed

Windows 10.0.26300, Ryzen 9 9950X3D, Chromium 156.0.8078.4, Node 26.14.0. Alternated renderer builds from [1abbde502](https://github.com/nekko-labs/nekko-agent/commit/1abbde502) and the same checkout with only this CSS change. Same release nekkod, fresh synthetic profiles, 1440×1000, 6 seconds at 300 tokens/s per run. Command: `node scripts/perf/run.mjs --only frames --no-gpu --attempts 1 --report-only`. Nearest-rank main-thread work in ms from the raw samples, in run order.

| Build | Frames | p50 | p95 | p99 | Max |
|---|---:|---:|---:|---:|---:|
| Base A | 359 | 2.541 | 6.346 | 7.675 | 14.506 |
| Change A | 359 | 2.363 | 5.495 | 6.740 | 20.786 |
| Change B | 359 | 2.629 | 6.203 | 8.058 | 16.747 |
| Base B | 360 | 2.749 | 6.853 | 9.353 | 16.089 |

Both pairs improved at p50, p95 and p99, but both worst frames took longer. All four local p95s passed 14 ms; none met the 4 ms target. An earlier standalone baseline measured 7.9 ms p95 (359 frames).

The direct-child guard inside `:is()` lets Chromium reject nested Markdown before checking the adjacent activity group. Separate `--timeline --invalidation` traces recorded 7,530 vs 996 “Affected by :has()” events, but captured 46 vs 357 measured frames. Tracing perturbs the workload; these counts are diagnostic, not a speedup ratio. [The failing Linux baseline](https://github.com/nekko-labs/nekko-agent/issues/712#issuecomment-7734797055) needs independent CI verification.

### #5062 iPhone New chat fits the 1 MB main stack (2026-12-15)
Area: GPU/memory | Result: improvement (crash fixed)

Apple M5 Max, macOS 27.2.1, Xcode 27.2, iPhone 17 simulator on iOS 27.2. Release (`-O`, whole module) with the debug fixtures (`SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG`), launched with `-uiTestPhoneParity` (a connected Fixture Mac), the pencil tapped once. Stack per frame is the `sp` delta read in LLDB: before at the fault, after at a breakpoint inside the open composer (`closure #1 in NewChatView.morphComposer`).

| Metric | Before | After |
|---|---:|---:|
| `NewChatView.body.getter` (bytes) | 750,800 | 71,680 |
| `anchoredBody` (bytes) | 45,552 | 4,768 |
| `anchoredBody`'s `ZStack` closure (bytes) | 80,080 | 17,712 |
| Main thread stack in use (bytes) | 1,041,024 (fault) | 149,792 (still building) |
| 1 MB main stack | crash | opens |
| 512 KB main stack | not run | opens |
| 256 KB main stack | not run | crash in `ChatsView.body.getter`, before New chat |

Why (#5051): SwiftUI types are resilient, so optimized code stack-allocates every intermediate `ModifiedContent` at its runtime size. `body` chained 43 modifiers over the whole New chat tree, each layer holding it inline again. Erasing that tree and the composer to `AnyView` leaves the layers small. Source: this PR; the before numbers match the issue's own LLDB table. The Agents list (`ChatsView`) is the next frame to fit under 256 KB; nothing in this PR measures it.

### #5048 The first frame uses the saved theme (2026-12-15)
Area: desktop launch | Result: no effect demonstrated. The pooled median is 8 ms slower, inside the run-to-run noise, so a small slowdown is not ruled out.

Conditions: Apple Silicon Mac, macOS 27.2, Electron 45.0.0, `electron-vite build` bundles of cc27e45f5 (A) and of this branch (B), same development daemon for both. One launch per fresh copy of a disposable profile (saved theme Terminal, setup finished, one empty draft chat), A and B alternating, order swapped every pair. Windows never shown: a wrapper (not committed) fakes show/focus so the main process runs unmodified but nothing appears on a display. Not an installed or signed build, not a visible window, not a presented frame. The engine daemon starts in every run.

The editable composer was not reachable in this profile (an empty draft board has no composer, and `launchTiming.ts` printed `composerMs: null` after 15 s), so the number below is two proxies from the same process: `loadedMs` is `did-finish-load` from process creation, and `shellMs` is the first poll (every 20 ms) where `main` shows the board and no modal is open. Both are time from process creation, in ms. Not the metric the speed contract names.

| Metric (median, ms) | A (before) | B (after) | Paired difference B - A (median) | Pairs where B was slower |
|---|---|---|---|---|
| `loadedMs`, 20 pairs, run 2 | 463.1 | 474.5 | +14.5 | 15 of 20 |
| `loadedMs`, 24 pairs, run 4 | 480.9 | 482.6 | +3.8 | 13 of 24 |
| `loadedMs`, runs 2 and 4 pooled, 44 pairs | 474.0 | 479.9 | +8.1 | 28 of 44 |
| `shellMs`, run 2 / run 4 | 516.8 / 536.4 | 528.0 / 536.1 | +14.0 / +2.8 | 15 of 20 / 13 of 24 |

Each run discards its first pair. Two other batches are not pooled. Run 1 (12 pairs, A always first, an earlier B that rewrote the mirror file on every launch): `loadedMs` 461.0 vs 477.5, +7.5. Run 3 (17 rounds, A, B and a broken third build in rotating order, so B usually ran before A): 470 vs 459, B 11 ms faster. The sign of the difference changed between batches, so this harness cannot resolve a difference under about 15 ms. Raw run times ranged 432 to 529 in the balanced batches.

What was measured directly: `themeBoot.js` is 1,695 bytes (856 gzipped) and runs in about 0.0015 ms warm (2,000 runs in a hidden window, Chromium's coarse timer, so a cold first run is larger but not measured); reading and checking `theme-mirror.json` is about 0.009 ms (same operations, Node, warm). Neither explains 8 ms. The one structural cost that could is the extra request for a blocking script in `<head>` (the Content Security Policy allows no inline script), which this harness cannot separate from noise; a build with only that file removed could not be made in time.

First frame, same wrapper, hidden window, module bundle blocked so only `index.html`, its CSS and `themeBoot.js` can paint, saved themes seeded in the profile (Terminal and Nebula through Settings, so the app wrote the snapshot and mirror itself; IDE Dark by writing the snapshot and the mirror file directly, since the plugin was not installed in the scratch engine):

| Saved theme | Window background A / B | Page paper A / B |
|---|---|---|
| Terminal | #0B0C14 / #080A08 | #fbfbfd, no `data-theme` / #080a08, `data-preset=terminal` |
| Nebula (light) | #0B0C14 / #FBFBFD | #fbfbfd, no `data-theme` / #fbfbfd, `data-preset=nebula` |
| IDE Dark (plugin snapshot) | #0B0C14 / #1E1F22 | #fbfbfd / #1e1f22 |

Why: before this change the window and the page both started in the default colours and the saved theme arrived with the JavaScript. Source: this PR; the wrapper and raw runs are not committed.
### #5054 Share duplicate monitor reads in desktop and web (2026-12-15)
Area: renderer | Result: improvement in call count

Windows 11 (10.0.26300), Ryzen 9 9950X3D, Node 26.14.0. Same adapter workload on 1cfe0f9a2 and this change. Each transport ran 40 bursts of five simultaneous snapshot reads per consumer plus two separate commands per burst. Mock IPC and HTTP, not window or network latency.

| Consumers | Desktop reads before / after | Web reads before / after | Commands per transport before / after |
|---:|---:|---:|---:|
| 1 | 200 / 200 | 200 / 200 | 80 / 80 |
| 8 | 1,600 / 200 | 1,600 / 200 | 80 / 80 |
| 32 | 6,400 / 200 | 6,400 / 200 | 80 / 80 |

Source: `npx vitest run apps/desktop/src/renderer/monitor-bursts.test.ts`. Calls within one synchronous burst can share five named snapshots. Commands, other calls, credentials and later turns break the batch. This counts bridge calls, not external process spawns.

### #4968 Desktop idle samples by history length and image content (2026-12-14)
Area: GPU/memory | Result: diagnostic baseline, not a speed gate or a claim of savings.

Windows 11, Electron 45 in packaged mode with the production renderer from 048e527eb and a fixed development daemon. One fresh disposable profile per row. No turns or local inference. Private commit below is different from Task Manager's private working set. Renderer includes the heap. GPU means Electron's GPU process, not VRAM or NVIDIA service containers.

| Six visible chats, first idle sample | Heap after GC (MiB) | Renderer private (MiB) | GPU private (MiB) | Daemon private (MiB) |
| --- | ---: | ---: | ---: | ---: |
| 40 messages each | 17.3 | 117 | 400 | 14 |
| 400 messages each | 18.9 | 122 | 404 | 19 |
| 400 each + 12 PNG references | 23.1 | 125 | 484 | 21 |

**Repeat:** use the hidden, non-focusable desktop setup from #4915. Feed six chats from scripts/perf/lib/seed.mjs into the 3 by 2 grid in scripts/perf/run.mjs. For the last case use the blob writer and deterministic 1280 by 720 PNGs from scripts/perf/pictures.mjs (seeds 900 through 911, one per last two user messages per chat). Wait four seconds after a composer is usable. At each stop collect renderer garbage, wait 170 ms and read CDP Runtime.getHeapUsage and Memory.getDOMCounters. Count all main composers, including hidden ones, and images with naturalWidth 1280. Read app.getAppMetrics private KiB and the child daemon's PrivateMemorySize64. Switch to Settings, sample after 1.2 seconds and again 11 seconds later, then return to Agents, sample after 3 seconds and after another 4.8 seconds.

**Retention:** the image run had six composers and five matching images still mounted just after leaving. After the ten-second park in App.tsx both counts hit zero, nodes fell from 7,122 to 4,325, heap from 26.0 to 23.8 MiB, GPU from 547 to 282 MiB. After returning, six composers and five images came back. Heap stayed at 28.0 MiB and renderer at 145 MiB across the two return samples. Daemon private fell from 30 to 27 MiB. The text-only runs returned to one visible composer, so discard their return samples for six-pane comparisons. DOM counts cannot identify which cache holds memory. Remote image fetching has a separate 60-entry cache in remoteImages.ts; local blobs do not exercise it.

**Regression check:** require matching pane and displayed image counts and zero mounted board editors after expiry. Run at least five matched pairs before treating a change as a win. Compare post-GC heap and private memory independently. Next, keep the image board fixed across repeated switches and a longer idle interval, identify growing retainers and compare a development build. This short sample does not explain a large long-running desktop.

### #5055 Read the model catalog once for overlapping requests (2026-12-15)
Area: engine daemon | Result: mixed

Windows 11 (10.0.26300), Ryzen 9 9950X3D. Release build on 1cfe0f9a2 and this change, localhost HTTP, authenticated, four Tokio workers, one warm-up burst per width, 40 measured bursts. A simulated policy waits a requested 5 ms then builds 256 rows. Real router and HTTP, no model or GPU. Values are before / after, latency in microseconds.

| Concurrency | Requests | Catalog reads | p50 | p95 | p99 | Requests/s |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 40 | 40 / 40 | 15489 / 15809 | 16344 / 16173 | 16867 / 16351 | 64.0 / 64.0 |
| 8 | 320 | 320 / 40 | 15318 / 15539 | 16152 / 16242 | 16659 / 16364 | 513.3 / 513.1 |
| 32 | 1280 | 1280 / 40 | 14948 / 15528 | 16371 / 16107 | 16714 / 16363 | 2064.3 / 2036.4 |
| 64 | 2560 | 2560 / 40 | 14774 / 15137 | 16742 / 15851 | 18329 / 16146 | 4082.5 / 4087.1 |

Source: `cargo test --release -p nekko-infer --test catalog_bench -- --ignored --nocapture`. All 4,200 timed requests per revision returned matching bodies within their run. Overlap shares the read and JSON bytes per listener, not credentials or inference. No completed cache. Median latency rose at each width; throughput was mixed. This measures avoided work, not production capacity.

### #4915 Why the desktop reads drafts again and what the board retains (2026-12-14)
Area: renderer | Result: mixed. Draft restoration explains most of the extra local calls. Board retention is temporary. No clear change in time to first input.

Follow-up to [#4952](https://github.com/nekko-labs/nekko-agent/pull/4952), same Windows 11 Pro / Ryzen 9 9950X3D, six synthetic chats on the board, hidden Electron 45 packaged-mode shell, fixed daemon and new profiles. A = v0.11.1005, B = 030b3df78, C = B with only `canPark` forced false in the diagnostic bundle. No real providers. The counts are requests over a local socket, not internet traffic.

**Draft reads.** [#4870](https://github.com/nekko-labs/nekko-agent/pull/4870) restores unsent drafts from the host. In `apps/desktop/src/renderer/components/ChatPane.tsx`, the layout effect attaches `hostDraft.ts` and refreshes on reconnect. `HostDraft.refresh` guards a read already in flight. `App.tsx` hides the board with React Activity, disconnecting effects even while it keeps the DOM. A fresh mount without caching also reattaches them.

In ABCCBA order, both A runs made zero draft reads. Both B and both C runs made six on startup, six on a quick return, six on a return after expiry. Each group covered six distinct chat IDs once each, with no draft content returned. No reads while away. The first B reads started 1374 and 1368 ms after process creation. This explains the earlier 24 reads across startup plus three returns, not a duplicate read within one mount. A host draft can change elsewhere: test batching reads by host with revision checks, not simply skipping empty results. Preserve per-chat privacy, focus refresh and concurrent edits.

**Board lifetime.** Four seconds after the first editor appeared, visit Settings (1.2 s), Models (1 s), Agents (1.5 s), Settings (1.3 s), wait another 10.5 s, then reopen Agents. Collect renderer garbage at each stop, wait 170 ms, record `Runtime.getHeapUsage`, `Memory.getDOMCounters`, and private KiB from `app.getAppMetrics`. Samples below in run order, MiB rounded. These are not directly comparable to the earlier three-lap measurements without forced collection.

| After collection | B: normal cache | C: cache disabled |
| --- | --- | --- |
| Heap, second Settings visit | 26.6 / 26.5 | 20.9 / 20.9 |
| Heap, after expiry | 21.4 / 21.4 | 21.4 / 21.4 |
| Mounted composers, second Settings visit to expiry | 6 to 0 both runs | 0 throughout |
| DOM nodes, second Settings visit to expiry | 8006 to 4326 both runs | 4315 to 4327 both runs |
| GPU process private memory, second Settings visit | 445.0 / 444.3 | 473.0 / 519.9 |
| GPU process private memory, after expiry | 170.4 / 278.2 | 419.4 / 391.9 |

The ten-second cache accounts for about 5.6 MiB of live JS here, not the earlier 55 MiB private-memory gap. GPU-process private memory is not VRAM. It varies even without caching. Returning to Agents before expiry keeps the board active, so an idle sample there is not a cache-expiry test.

**Startup.** In a separate ABBAABBA run, poll every 10 ms after load for a laid-out, editable composer without a modal. Focus it in the sandbox, insert one character with CDP and verify it appeared without sending. All eight succeeded. Cumulative milliseconds from process creation, each column in run order:

| Milestone | A | B |
| --- | --- | --- |
| Electron ready (rounded) | 71, 75, 73, 76 | 72, 73, 73, 73 |
| Window created | 123, 127, 128, 129 | 125, 129, 126, 130 |
| Document loaded | 249, 255, 259, 257 | 234, 243, 241, 256 |
| First local call | 325, 328, 320, 325 | 324, 333, 322, 350 |
| Editable composer | 472, 477, 480, 474 | 460, 484, 465, 522 |
| Character observed | 511, 515, 529, 508 | 506, 522, 502, 567 |

Median character confirmation was 513 vs 514 ms, including automation overhead. The largest stage is document load to editable composer. Profile renderer initialization and session hydration separately. The observed editor used `contenteditable="plaintext-only"`, missed by `apps/desktop/src/main/launchTiming.ts`'s `contenteditable="true"` selector. Test `isContentEditable` with existing visibility and modal guards before relying on that timer. This does not measure signed installed launch, actual presentation, or model readiness.

**Scrolling control.** In B D D B order, repeat through the first return. D changes only the `will-change: scroll-position` hint from [#4937](https://github.com/nekko-labs/nekko-agent/pull/4937) to `auto` on `[data-transcript-scroll]` in a disposable build. No scroll input. Private memory in KiB after collection:

| Metric | B (hint) | D (auto) |
| --- | --- | --- |
| Initial total | 588036, 565416 | 518856, 520428 |
| Initial GPU process | 372252, 347328 | 305504, 308344 |
| Return total | 659736, 639584 | 616604, 611936 |
| Return GPU process | 425628, 404532 | 379300, 378948 |

The hint added 55.7 MiB on average initially, 51.6 MiB in the GPU process, and 34.6 MiB total after return. This is the strongest lead for the initial difference in #4952, not a full explanation of every snapshot. Try promoting only active transcripts and rerun the dropped-frame test including the first wheel movement before changing the default.

### #4915 Windows desktop launch, memory and local requests (2026-12-14)
Area: desktop | Result: mixed. No clear launch win. Sampled peak fell, but both idle snapshots and the local call count increased.

[Baseline v0.11.1005 vs 030b3df78](https://github.com/nekko-labs/nekko-agent/compare/v0.11.1005...030b3df78). Windows 11 Pro, Ryzen 9 9950X3D. Four fresh processes and synthetic profiles per build in ABBA ABBA order. Production desktop bundles in a disposable Electron 45.0.0 packaged-mode shell, same dev daemon `feae1fd6bc80b83f28bdfac2` for both. Hidden, non-focusable, 1459 × 1011 content; tray, protocol registration and update checks suppressed. Not an installed binary or a visible-window benchmark.

| Metric (median) | Baseline | Candidate |
| --- | ---: | ---: |
| Process creation to first editable composer | 490.0 ms | 492.4 ms |
| Electron private memory before navigation | 525.5 MiB | 578.8 MiB |
| Highest sampled private memory | 920.9 MiB | 866.2 MiB |
| Private memory 3 s after returning | 772.4 MiB | 827.0 MiB |
| Local calls before navigation | 127 | 133 |
| Local calls through final snapshot | 620 | 648.5 |

Use `scripts/perf/lib/seed.mjs` and the six-zone board from `scripts/perf/run.mjs` with one 1,000-message chat, twelve 400-message chats and a mock provider. Poll every 20 ms after load for a laid-out editable composer (`isContentEditable` or writable textarea), not first keystroke or model readiness. Wait four seconds, run three Settings → Models → Agents laps using `pageVisits` with a three-lap limit, then wait three seconds. Hidden frame pacing makes the page times unsuitable for navigation comparisons.

Sum Electron `app.getAppMetrics()` private bytes every 100 ms from app ready plus both snapshots. Excludes the daemon; not resident RAM or a true continuous peak. Count outbound WebSocket frames with a channel via `Network.webSocketFrameSent`, including subscriptions. Each run used one loopback connection. This measures local app-to-engine traffic, not internet or provider requests.

| Run | Composer (ms) | Initial / peak / final (KiB) | Calls |
| --- | ---: | --- | ---: |
| A1 | 486.016 | 535704 / 929068 / 792964 | 620 |
| B1 | 481.509 | 588368 / 930612 / 930612 | 650 |
| B2 | 485.360 | 597024 / 863276 / 838700 | 650 |
| A2 | 513.162 | 542624 / 937380 / 788900 | 620 |
| A3 | 493.840 | 539888 / 1023916 / 829536 | 617 |
| B3 | 499.467 | 603708 / 865016 / 774744 | 647 |
| B4 | 586.760 | 582640 / 908996 / 855068 | 647 |
| A4 | 486.180 | 536360 / 948672 / 786084 | 620 |

One separate diagnostic replay counted 617 vs 651 local calls. The changes were session:getComposerDraft (0 to 24), storage:worktreeOutputs (0 to 3), settings:update (0 to 3), appconfig:status (3 to 6) and acp:apps (3 to 4). Check which draft reads are needed and measure again after the ten-second board cache expires before drawing broader conclusions.

### #4928 Side windows take the screen without laying the agent out every frame (2026-12-14)
Area: renderer
Result: improvement (smoothness and main-thread time); worst frame on the Local Web UI probe unchanged
Conditions: Windows 11 Pro desktop. Electron: hidden offscreen window at 1440x900, the layout-evidence fixture on a two-agent Multi-agent wall (62/38 split) with both panels open, every painted frame sampled (`apps/desktop/scripts/immersive-view-sandbox.cjs`), two runs each of `main` (8b598719f, same harness via `NEKKO_TEST_SOURCE`) and the branch. Local Web UI: headless Chromium at 1600x1000, four seeded 60-message chats in a 2x2 Multi-agent grid with both panels open, a reply linking a code file and a design, five open/close rounds each, medians (`scripts/perf/wall-immersion.mjs`, release `nekkod`); before is `main` at the same commit, built in a second worktree and run with `--app`.

| Electron, per transition | Before (two runs) | After (two runs) |
|---|---|---|
| Frames the agent window changed size, design open / close | 9, 8 / 13, 13 | 0, 0 / 0, 0 |
| Frames the agent window changed size, browser open / close | 13, 13 / 13, 13 | 0, 0 / 0, 0 |
| Slowest frame, design open | 44.6, 42.7 ms | 18.7, 18.6 ms |
| Slowest frame, code open | 20.1, 18.1 ms (stayed in Multi-agent) | 26.1, 23.8 ms (Single agent) |
| Reversals / jumps, any takeover | 0 / 0 (code open: 4 jumps, the notice) | 0 / 0 |

| Local Web UI, median | Design open, before / after | Design close, before / after | Code open, after | Code close, after |
|---|---|---|---|---|
| Frames the agent window changed size | 23 / 1 | 22 / 1 | 1 | 1 |
| Layout time | 33.2 / 9.1 ms | 60.1 / 43.2 ms | 8.2 ms | 45.4 ms |
| Style time | 39.2 / 37.8 ms | 60.4 / 60.7 ms | 43.9 ms | 59.9 ms |
| Script time | 72.6 / 34.4 ms | 76.2 / 31.4 ms | 18.9 ms | 33.7 ms |
| Slowest frame | 37.5 / 37.4 ms | 50 / 50 ms | 33.4 ms | 50.1 ms |

On `main` a code file never took the screen (it folded into the narrow window behind a notice), so it has no before row on the web probe. The web probe's browser runs without a frame-rate cap, so its slowest frame is the click's own render and did not move. Closing still spends about 43 ms in layout: the two panels' contents mount again once (they unmount while away), which used to be spread over the slide and is now one frame before it starts. On the branch, design open first had a 63 to 77 ms frame with no main-thread work (Long Animation Frames: 0 ms script, about 1 ms layout and render): the design preview rasterized at full size mid-slide. Holding the side window's page until the push ends removed it. The panels' own hide and show controls are untouched and still lay the wall out on 13 frames each.

Why: during a takeover the Agents and Monitors panels animated their width and flex-basis, so the wall re-measured and re-rendered the agent's window on every frame of a 220 ms slide, and the side column grew by flex-basis on top. Now the panels leave and join the layout in one frame and move on transforms only, the window slides on screen from where it was seen, and the column slides in. Source: #4928.
### #4937 Transcript scrolls on the compositor, rows render in batches (2026-12-14)
Area: renderer | perf harness
Result: improvement (dropped frames), with a longer worst main-thread frame
Conditions: AMD Ryzen 9 9950X3D, RTX 5090, Windows 11, headless Chromium
156.0.8078.4 (vsync-paced, real GPU), Local Web UI, the new report-only `scroll`
probe: 80 wheel notches of 100 px, 30 ms apart, up the 1,000-message chat at
emulated 125% scaling. Same probe on unchanged main via `--app`, 3 rounds each,
interleaved; each cell lists the three rounds.

| Metric | Before | After |
|---|---|---|
| Scroller has its own compositor layer | no, no, no | yes, yes, yes |
| Frames dropped (Chromium frame reporter, frames with an update) | 51/223, 53/226, 59/242 | 15/241, 16/244, 18/242 |
| Frames presented without the main thread's update | 3, 3, 3 | 10, 10, 10 |
| Main-thread work per frame, p95 (ms) | 3.35, 3.40, 3.68 | 1.32, 1.37, 1.46 |
| Frames over 4.2 ms of main-thread work | 35, 34, 38 | 8, 8, 8 |
| Worst frame (ms) | 10.25, 9.63, 10.57 | 13.44, 13.61, 13.95 |
| Frames showing blank space | 0, 0, 0 | 0, 0, 0 |

Why: the scroller has no background, so below 1.5x scaling Chromium kept it on
the main thread to preserve subpixel text; `will-change: scroll-position`
composites it (grayscale text antialiasing in the transcript below 1.5x is the
cost). The scroll handler also re-rendered React synchronously whenever a row
crossed the 500 px overscan; the window is now rebuilt 1,200 px wide and kept
until the view is within 400 px of an end, as a transition. The longer worst
frame is the larger batch mounting; a smaller window (800/300 px, two runs:
1.31 and 1.27 ms p95, 11 and 11 frames over 4.2 ms, 13.98 and 13.33 ms worst)
did not shorten it. An opaque scroller background also composited and kept
subpixel text (49 of 307 frames dropped with the old React path, one run) but
would hide the plum/indigo glow. Remaining question: what the 15-18 frames
still dropped are waiting on. Not measured in the packaged desktop app on a
real 240 Hz display. Source: #4937.

### #4915 Returning to Agents, process memory and request timing (2026-12-14)
Area: renderer | engine daemon | perf harness
Result: mixed

Windows, Ryzen 9 9950X3D, headless Chrome 156 at 1440x1000. Local Web UI production build at 36148cf70 then this change. Same dev-daemon executable for both final runs. Synthetic six-zone board, three fresh browser profiles per build sharing one new server per batch. Run node scripts/perf/run.mjs --only startup --quick --page-visits --board-memory --report-only with NEKKOD_PATH pointing at a fixed daemon. Medians of 15 repeat clicks per destination (six laps per profile, excluding first): Agents 153 to 85 ms, Settings 28 to 30 ms, Models 12 to 16 ms. Settings and Models can now park a single board using React Activity for ten seconds. Hidden effects disconnect. Release verified by seven panels hidden, zero after expiry, same session IDs on return. Not a sub-50 ms result.

Median bytes after six laps, one second idle and forced renderer GC:

| Metric | Before | After |
| --- | ---: | ---: |
| Browser tree private commit | 851005440 | 790999040 |
| V8 heap used | 25509324 | 29504340 |
| Daemon private commit | 36655104 | 34697216 |
| Daemon working set | 65069056 | 64425984 |

Initial browser commit was 706469888 vs 672268288; initial daemon private 33345536 vs 33505280. Heap is part of the browser footprint, not additive. These are snapshots, not peak use or installed Electron RSS. The higher retained heap is a cost. The initial difference and small sample make the browser result directional; daemon code is unchanged. A separate Focus-only experiment delaying parked transcript rows did not help Grid and was discarded.

Latency before/after then after/before (same daemon binary), two full runs per version. Cold frame p95 38.6/56.6 then 37.7/70.0 ms: both builds missed 48 ms once. Terminal skipped. Pooled median/p95 (ms): cold frame (66 per build) 17.8/39.2 to 16.8/41.1, cold history 24.2/45.7 to 19.7/74.8, warm switch (80) 9.6/11.0 to 9.4/11.5, streaming keypress (300) 5.4/9.8 to 4.8/9.3. The tail is unresolved (#1998); this optimizes page return, not the pane remount. No change to budgets.

Request timing: node scripts/bench-chat-turn.mjs --fake --runs 9 --daemon <path>. Timing starts at send; request stops when the loopback provider receives the full body (includes transport), first text at the event. Final unchanged daemon replay: send to request 51.84 to 49.66 ms, first text 52.28 to 50.18 ms. Run variation, not a daemon speedup. A discarded Rust experiment borrowed the tool session and omitted messages from a context snapshot. Short medians 51.84/52.28 to 52.20/52.71 ms. With --history 400 --runs 5 and request logging, first text 69.50 to 88.61 ms; in reverse order unchanged 67.41 vs experimental 83.08 ms. Some competing work during trials, not an isolated causal estimate. Do not ship that change without profiling.

Installed launch: set NEKKO_LAUNCH_TIMING=1 in a fresh process with the new build on a disposable desktop. Inspect the main process console for Nekko launch. Values are elapsed ms from process creation, sampled every 20 ms after load for up to 15 s. A visible editable field is a readiness proxy, not proof of typing or model readiness. No native timing claimed: the existing installed program predates this change and relaunching can focus the running app.

### #4906 First page visits and six-zone switches (2026-12-14)
Area: renderer | Result: mixed

Windows, Ryzen 9 9950X3D, Chrome 156 headless at 1440x1000. Compared the production renderer at 36f5f2bf2 with the same build after the change. Same dev daemon (feae1fd6bc80b83f28bdfac2), synthetic Local Web UI data and scripted model. One full latency run per build, before then after. No budget changes. Terminal skipped (no pane).

| Operation (sample count per build) | Before median / p95 ms | After median / p95 ms |
| --- | --- | --- |
| Warm switch (40) | 9.8 / 11.3 | 9.6 / 10.5 |
| Cold frame (33) | 21.7 / 31.5 | 18.5 / 30.3 |
| Cold newest history (33) | 23.0 / 40.0 | 21.9 / 39.5 |
| Composer, streaming 1,000-message chat (150) | 4.9 / 9.8 | 4.8 / 9.4 |

A cold replacement mounts a keyed ChatPane, including its composer. A separate quick baseline profile showed 10.1 to 14.3 ms click dispatch tasks and additional style/layout work. Reuse the initial session, parse the draft map once for four initial fields and avoid state updates for unchanged lists. No extra sessions retained. The previous 45.7 ms p95 did not reproduce on the newer baseline; small tail changes are not evidence of causality or enough to lower the CI threshold (#1998). An experiment deferring parked panes failed two stable-body tests and was discarded.

Reverse order quick run, unrelated 2,000,000-character image draft, p95 before to after: cold frame 37.9 to 35.5 ms and history 49.3 to 48.0 ms (11), warm 10.0 to 11.0 ms (10), typing 6.4 to 8.6 ms (40). Mixed, not a general speedup.

Two alternating fresh profiles per build, six laps each, DOM click to destination layout plus one frame after four seconds on the board. Directly render the idle-prefetched component instead of suspending on another import promise. First Settings 327/328 to 60/56 ms, first Models 317/319 to 22/18 ms. Repeat Agents 134-144 to 136-198 ms (excluding each profile's first lap). Still misses 50 ms; isolate board rebuild and layout next. Does not measure opening before prefetch, provider data readiness or native launch.

Reproduce with the same harness against each built checkout using --app, separate --out folders and the same NEKKOD_PATH:

~~~sh
node scripts/perf/run.mjs --only latency --report-only
node scripts/perf/run.mjs --only latency --quick --large-draft --report-only
node scripts/perf/run.mjs --only startup --page-visits --report-only
~~~

Engine control only, no daemon changes: scripts/bench-chat-turn.mjs --fake --spawn --runs 7, timed session:create around the call in newSession after warmup. Median 1.79 ms to create, 55.50 ms send to scripted text, 762.02 ms approval through child completion. Not a real model or a measure of click to composer.

### #4891 Minify production renderer JavaScript (2026-12-14)
Area: renderer | Result: mixed
Conditions: Windows, Ryzen 9 9950X3D, Chrome 156 headless, Local Web UI on a2f58908d, same daemon and scripted provider. [Report and reproduction](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/performance-2026-12-14.md).

Startup sample JS fell from 6,306,169 to 3,524,417 bytes. Median navigation to board marker 343.5 to 301.5 ms (three alternating batches of five fresh profiles per build). This excludes Electron launch. Vite minification reduces source to parse, CSS unchanged. Full latency p95: composer 9.6 to 9.6 ms, warm chat 10.6 to 10.9 ms, cold frame 30.0 to 45.7 ms, cold history 39.3 to 49.2 ms. Reverse-order quick check (optimized first): baseline to optimized p95, warm 9.9 to 13.4 ms (10), cold frame 32.9 to 47.6 ms and history 57.8 to 48.0 ms (11), typing 8.7 to 6.1 ms (40). Cold frame medians improved in both runs (22.7 to 19.7 ms full and 24.3 to 23.4 ms quick), but both tails worsened. Profile slow remounts before attributing the difference to minification.
### #4879 Disposable Node install snapshots (2026-12-14)
Area: dev build
Result: mixed (working CoW reuse; no timing win in this sample)
Conditions: MacBookPro18,2, arm64 macOS 27.2.1, APFS, Node 26.8.1, npm 11.19.0;
three disposable Git exports of `6347c054a`, 651 packages, one sequential
sample per mode, separate empty npm cache for both fresh installs.

| Wall time | Plain isolated npm ci | Snapshot miss + publish | Verified snapshot hit |
|---|---:|---:|---:|
| Scripts-disabled install | 7.14 s | 15.01 s | 9.20 s |

The hit avoided npm fetching and extraction, but walked and hashed both trees;
creating the first snapshot also cost time. The snapshot accounted for
621,477,899 logical bytes including the metadata allowance, not measured
physical blocks saved. The APFS clone succeeded and the three trees had distinct
inodes for the inspected file; changing the restored file did not change the
original or snapshot. Source: #4879 verification. More samples and a physical
allocation measurement are needed before generalizing.

### #4883 Disposable storage pressure replay (2026-12-14)
Area: perf harness / development storage
Result: mixed
Conditions: Apple M1 Max, macOS 27.2.1, APFS `/tmp`, Node v26.8.1, zlib 1.2.12.
Three fresh, sequential runs of the same synthetic 100-task trace per mode, no real caches.
Non-timing results matched in all three. Timing rows show all three samples in run order.

| Metric | Baseline | Experiment |
|---|---:|---:|
| Dedup final logical bytes | 6,553,600 | 2,038,016 |
| Dedup final allocated estimate bytes | 6,553,600 | 2,441,216 |
| Cold gzip final logical bytes | 6,553,600 | 2,178,538 |
| Cold gzip final allocated estimate bytes | 6,553,600 | 2,531,328 |
| Cold gzip write and sample (ms) | 48.05 / 35.40 / 28.06 | 83.15 / 75.84 / 75.46 |
| Cold gzip restore and verify (ms) | 13.52 / 11.78 / 12.19 | 15.32 / 13.42 / 13.72 |
| Prewarm foreground work (ms) | 167.66 / 151.64 / 149.34 | 52.62 / 53.75 / 51.32 |
| Foreground plus prewarm work (ms) | 167.66 / 151.64 / 149.34 | 207.10 / 210.35 / 201.74 |

Why: dedup kept 31 payloads and 100 references; cold gzip compressed 90 files.
Each artifact mode restored 100/100 payloads. Prewarming hit 72 of 93 predictions,
missed 21, and reduced foreground fills from 100 to 28 with a single 32-byte
staging slot. This shifted work off the foreground but increased total measured
work. No attempt was made to clear OS caches; cold refers to artifact age, not
cache residency. These small serial samples do not establish a production
latency improvement or reclaimed disk capacity. Source: `node scripts/storage-pressure-bench.mjs`;
see [reproduction and metric definitions](build-storage.md#report-storage-pressure-and-growth-4883).
### #4882 Deferred Git checkout and APFS fixture experiment (2026-12-14)
Area: dev build
Result: mixed
Conditions: arm64 MacBookPro18,2, macOS 27.2.1 on APFS, Git 2.55.0,
Node 26.8.1, five rotated warm runs on a 768-file synthetic fixture.

| Metric | Before | After |
|---|---:|---:|
| Initial checkout latency (linked eager vs standalone sparse) | 118.68 ms | 279.42 ms |
| Initial logical working files | 25,165,824 B | 1,572,864 B |
| Additional Git metadata and objects | 68,509 B | 25,233,413 B |
| Warm plain-file seed duplication (copy vs APFS `clonefile`) | 126.85 ms | 10.74 ms |

Why: the sparse cone saves working files but copies the pinned Git objects;
virtual blob access instead reads in place (19.15 ms for 32 KiB, no checkout).
The APFS clone was a benchmark, not a checkout mode, and no physical savings
were measured. Source: [fixture report and all samples](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/storage-checkout-benchmark.md).

### #4759 Whole-GPU loads that would spill into system memory are capped (2026-12-12)
Area: local inference | GPU/memory
Result: improvement (the slow case is no longer launched; the guard itself was not re-measured on hardware)
Conditions: Windows 11, RTX 5090 (32 GB), llama.cpp b12969, Qwen4-35B-A3B UD-IQ2_XXS with MTP and its projector, f16 KV cache, one session, every layer on the GPU. Numbers from the issue and the run that reported it; one load at each context, not repeated.

| Metric | Spilled (542,720 ctx, `--fit off`) | Fitted (262,144 ctx) |
|---|---|---|
| Prefill | ~275 tok/s | 5,507 tok/s |
| Decode | 25-55 tok/s | 154 tok/s at 14k ctx, 424 tok/s short |
| GPU Process Memory, dedicated | 30.2 GB | 25.7 GB |
| GPU Process Memory, shared | 7.5 GB | ~1 GB (1.14 GiB read from PDH on the running server) |

Why: with every layer on the GPU and `--fit off`, llama.cpp does not check that the load fits, and the NVIDIA driver's sysmem fallback put the overflow in shared system memory. The engine now sizes such a launch first and caps its context to what fits (or hands placement to llama.cpp's fit), and after the load reads the process's shared GPU memory to report a spill. Sizing check against `llama-fit-params` (b12969, ubatch 2048, f16 KV, no MTP context): compute buffer 2,295 MiB at 262,144 tokens and 4,013 MiB at 542,720 by llama.cpp's estimate, against 2,120 and 3,764 MiB from the new sizing; the 262,144-token load with MTP measured 23.79 GiB dedicated against 22.9 GiB from the new sizing. Load speed with the cap applied by the guard, rather than set by hand, was not measured. Source: issue #4759.

### #4764 Local models start in code mode, and new chats share the cached prompt prefix (2026-12-12)
Area: local inference | Result: improvement in prompt size and shared prefix (counted, not timed)
Conditions: Windows 11, RTX 5090 (32,607 MiB), Ryzen 9 9950X3D (32 threads), 51 GB RAM. No engine was run. The first request of six new chats was captured from the daemon's own turn code against a scripted model (`cargo test -p nekkod --test daemon measure_local_chat_requests -- --ignored`): provider kind `llamacpp`, a worktree chat, this repository's AGENTS.md as project guidance, and 128 real MCP tool definitions (a Hypergate `tools/list`), which with the built-in tools gives 150 tools on the list, the same count as the reported chat. Each request was rendered the way the Qwen3.8 chat template lays it out (tools first with Python-style `tojson`, then the system prompt, then the user turn) and counted with the Qwen3.8-27B `tokenizer.json`. Qwen4's tokenizer was not available here, so these are Qwen3.8 token counts. Shared prefix is the number of leading tokens two requests have in common, which is what llama.cpp's prompt cache can reuse between them. Re-measured after merging #4780 (main `80dad4041`, longer grep and glob schemas); "before" is that main's turn code. Against the earlier main (`ed06d5a40`) the list-mode request was 37,487 tokens, and the after numbers in code mode were the same.

| Metric | Before | After |
|---|---|---|
| First request, chat on the tool list (150 tools) | 38,108 tokens | 38,108 tokens (unchanged: an explicit list is kept) |
| First request, chat that never chose (local default) | 38,108 tokens (ran the list) | 12,886 tokens (code mode, 10 tools) |
| Tools section of that request, template included | 29,956 tokens | 4,734 tokens |
| Tool definitions as compact JSON | 105,459 chars | 16,732 chars |
| System prompt | 36,985 chars | 36,987 chars (same parts, guidance moved ahead of the checkout) |
| Shared prefix, two ordinary list chats | 34,827 of 38,108 tokens | 38,038 of 38,108 tokens |
| Shared prefix, ordinary vs incognito list chat | 2,115 tokens | 28,413 tokens |
| Shared prefix, two code-mode chats | not applicable | 12,816 of 12,886 tokens |
| Shared prefix, ordinary vs incognito code-mode chat | not applicable | 3,720 tokens |

Why: a chat with no `toolApproach` now runs code mode when its model is local, the tool list is sorted so tools every chat shares come first (MCP tools by name, per-chat tools last), and the system prompt puts project guidance and memory ahead of the chat's own worktree notice. Before, an incognito chat parted from an ordinary one at tool index 11 (`delegation_targets`), and two ordinary chats parted at the worktree notice, which came before the guidance. In code mode an incognito chat still parts at 3,720 tokens, inside `run_code`'s description, whose tool index lists the per-chat tools it drops.

For comparison, the reported chat's own usage records (Qwen4-35B-A3B on the bundled engine, `--cache-reuse 256`, `--parallel 1`; different prompts, so not a controlled comparison): a list-mode first request at 2026-12-12T04:22:59Z had 27,031 input tokens plus 10,240 cache reads (37,271 in all), and a code-mode request on the same model at 2026-12-12T05:05:21Z had 11,663 input tokens and 0 cache reads. Where the 10,240 cached tokens came from was not established. Prefill time and cache hits on a live engine were not measured.
### #4778 Skip redundant Git checks in the idle-worktree preview (2026-12-12)
Area: engine daemon | Result: improvement (local Git phase microbenchmark)
Conditions: Windows 11, Git 2.51.0, 200 temporary linked worktrees with 100 tracked files each; 100 recent, 100 idle at a remote tip. Eight workers. Three warm runs per variant, alternating order. The harness reproduced both command sequences, including the old serial HEAD reads. Timing excludes UI, daemon overhead, process enumeration, GitHub and storage walks.

| Metric | Before | After |
|---|---|---|
| Local Git phase, median | 15.238 s | 2.290 s |
| Individual runs | 15.238 s, 14.928 s, 16.585 s | 2.381 s, 2.269 s, 2.290 s |

Why: the preview skips status for recent worktrees, reads HEAD from the inventory, and checks shared remote ref tips once. An older checkout whose head is not a remote tip still needs an ancestry check. Source: [#4778](https://github.com/nekko-labs/nekko-agent/issues/4778).
### #4762 The grep and glob tools on ripgrep's crates (2026-12-12)
Area: engine daemon | Result: improvement
Conditions: Windows 11, 32 logical processors, release build of `crates/nekko-tools/examples/grep_tree_bench.rs`, each call through `nekko_tools::execute`, other agents building on the same machine. Old = origin/main `ed06d5a40`, run once on the main checkout (one run each: it took 17 minutes) and 3 times on a clean worktree; new = this branch, 3 runs each, after the old runs had warmed the file cache. The main checkout holds 21 `target-*` folders, 7 worktrees under `.claude/worktrees` and 201 entries under `.worktrees` (mostly worktrees), none of which the old walk skipped. Old searches were case-insensitive and printed lines; new times are for `output_mode: "content"` (lines, case-sensitive) unless noted.

| Search | Old | New |
|---|---|---|
| Main checkout, `fn grep_files` | 209,915 ms (stopped at its 100-line cap, inside `.claude/worktrees`) | 319 / 195 / 240 ms |
| Main checkout, `DenySet` | 159,127 ms (stopped at the cap, inside `.worktrees`) | 240 / 262 / 231 ms |
| Main checkout, `impl\s+\w+\s+for` | 1,169 ms (stopped at the cap) | 257 / 307 / 480 ms (whole tree, first page of 100) |
| Main checkout, a pattern found nowhere | 648,418 ms | 380 / 433 / 307 ms |
| Main checkout, same four, default `files_with_matches` | - | 302 / 268 / 267, 243 / 232 / 267, 286 / 286 / 324, 272 / 311 / 312 ms |
| Main checkout, glob `**/Cargo.toml` | 5,517 ms (200 paths, mostly from worktree copies) | 56 / 53 / 53 ms (40 paths) |
| Clean worktree, `fn grep_files` | 1,021 / 685 / 676 ms | 285 / 257 / 245 ms |
| Clean worktree, `DenySet` | 674 / 684 / 706 ms | 222 / 291 / 295 ms |
| Clean worktree, `impl\s+\w+\s+for` | 1,181 / 1,019 / 1,112 ms | 299 / 298 / 276 ms |
| Clean worktree, a pattern found nowhere | 923 / 871 / 1,000 ms | 313 / 320 / 299 ms |
| Clean worktree, glob `**/Cargo.toml` | 126 / 110 / 99 ms | 53 / 51 / 53 ms |

Why: the walk is now ripgrep's parallel `ignore` walker, which honors `.gitignore` and skips other repositories and worktrees (a `.git` file or folder below the root) and cargo's tagged build folders (`CACHEDIR.TAG`), so on the main checkout it reads one copy of the repository instead of more than two hundred. On the clean worktree, where the files searched are nearly the same, the parallel walk and ripgrep's matcher alone account for the change. Not measured: memory, a live Qwen4 chat, macOS and Linux. Source: [#4762](https://github.com/nekko-labs/nekko-agent/issues/4762).

### #4657 Defer original chat images (2026-12-10)
Area: renderer | Result: less image data needed for initial chat display
Conditions: Mac, Electron 45, hidden isolated fixture with two local raster files, matched at 1440px and 480px viewport widths. One separate working-copy test used the 1440px viewport screenshot captured at 2×.

| Metric | Before | After |
|---|---|---|
| Original file requests before opening a screenshot | Original read during chat render | 0 |
| Embedded image width in the fixture | 1,920 px | 760 px |
| Image width when opened | 1,920 px | 1,920 px |
| One separate inspection copy | 217,106 bytes, 2,880 × 1,800 PNG | 64,706 bytes, 1,200 × 750 WebP |

The chat fixture uses a simulated thumbnail response; the Rust tests separately exercise the host encoder. The inspection copy is opt-in and does not replace the PR upload. Time, memory, Claude tokens and quota were not measured. [PR #4659](https://github.com/nekko-labs/nekko-agent/pull/4659).
### #4551 Fade appended glyphs without animating each span's opacity (2026-12-09)
Area: renderer | Result: improvement locally

[PR #4580](https://github.com/nekko-labs/nekko-agent/pull/4580). The [original paired CI run](https://github.com/nekko-labs/nekko-agent/actions/runs/48336905414) on AMD EPYC 7763 (4 threads), Chrome 158.0.8127.107, measured base p95 **11.8 / 12.0 ms** and unfixed head `2d26956` **14.1 / 14.1 ms** (gate: 14 ms).

Local production renderer, M1 Max (10 threads), macOS, Chrome 159.0.8154.6, same local debug daemon for all runs. Two unprofiled `--only frames --no-gpu` runs per build: focused 1,000-message chat, 300 tokens/s, 6 s traces.

| Main-thread frame work | Before (two runs) | After (two runs) |
|---|---|---|
| p50 | 6.0 / 5.7 ms | 5.4 / 5.2 ms |
| p95 | 7.5 / 7.3 ms | 6.9 / 7.0 ms |

Only the appended glyph color's alpha now animates, rather than the opacity of each inline span. The 160 ms ease-out, settled history, active label and reduced-motion behavior are unchanged. Both local builds passed; the local comparison does not establish the post-fix Linux CI result.

### #4544 Shorter automated verification updates (2026-12-09)
Area: engine daemon | Result: improvement in estimated prompt size

On macOS, the same frozen `nekko-context` fixture estimates the base system prompt at 4,417 tokens before and 4,361 after. Total fixture context is 9,762 versus 9,706 estimated tokens. The longer mandatory wrap-up rule was replaced with shorter delta-only watch guidance. Live model output, billing, and the cost of unchanged watch wakes were not measured. [Issue #4544](https://github.com/nekko-labs/nekko-agent/issues/4544).

### #4468 Speed-first local test workers (2026-12-08)
Area: perf harness | Result: mixed

Windows, 32 logical CPUs, 303 renderer component files, 2,585 passing assertions per run. Same installed checkout; 100 ms sampling of summed private bytes across the runner tree. Order 8,10,10,8,8,10. Eight workers took 17.31, 13.30 and 40.24 s; ten took 12.11, 11.89 and 12.24 s. Median peak commit: 1402.6 MiB at eight, 1496.9 MiB at ten. Choose ten as the local ceiling for speed, not as a fixed speedup: other local work and caching can affect elapsed time. Use `--maxWorkers=4` under pressure; separate invocations still have separate pools.

Same test selection, overlapping-run experiment (single, split, split, single): one eight-worker run took 14.38 and 13.58 s at 1360.7 and 1343.1 MiB peak; two concurrent four-worker shards took 17.38 and 14.00 s at 2439.1 and 1580.1 MiB combined peak. Every selection produced the same assertions/statuses. Prefer one bulk run to overlapping runs over the same work. No full-suite or CI speed claim. [Investigation #4468](https://github.com/nekko-labs/nekko-agent/issues/4468).

### #4461 Bound local Vitest concurrency (2026-12-08)
Area: perf harness
Result: improvement in sampled peak committed memory
Conditions: Windows, 32 logical CPUs, Node 26.14, existing dependency install; same 23 desktop renderer files (159 passing tests), one sequential run per setting. Sampled the runner and its descendants' private bytes about every 150 ms. No uncapped stress run.

| Metric | Explicit 8 workers | Local default (4 workers) |
|---|---:|---:|
| Peak sampled private commit | 1215.3 MiB | 702.3 MiB |
| Elapsed including sampler | 4.70 s | 3.25 s |

Fewer simultaneous forks reduce the memory needed for transforms and imports. These short runs do not establish a full-suite speed difference. The limit applies per invocation, not across worktrees. For a smaller run use `npx vitest run --maxWorkers=2 <file>`; an explicit worker count overrides the local default. GitHub Actions retains its own scheduling. Source: [#4461](https://github.com/nekko-labs/nekko-agent/issues/4461).

### #4202 CLI and MCP list chats from summaries (2026-12-06)
Area: engine daemon
Result: improvement (a failure becomes a sub-second listing)
Conditions: Windows 11 Pro desktop; the CLI talking to the desktop app's running `dev-daemon`, warm, over a real data folder with 1,754 chats (about 1.3 GB of chat files); `nekko-agent sessions --json`, one run each. Before is the `main` CLI build, after is this branch built with `tsc`.

| Command | Before | After |
|---|---|---|
| `nekko-agent sessions --json` | failed after 25,146 ms: `Cannot create a string longer than 0x1fffffe8 characters` | 1,754 chats in 394 ms |
| `nekko-agent status` | not measured (lists the same way) | 271 ms |

Why: the CLI client (and so the MCP `list_sessions` and `status` tools) listed chats through `sessions:list`, every chat with every message, only to count messages; it now uses `sessions:summaries`, the chat-list index the app already reads. Source: #4202.

### #4132 Launch reads only changed chats, from a saved chat-list index (2026-12-04)
Area: engine daemon
Result: improvement (launches after the first); no effect on a launch with no saved index
Conditions: Windows 11 Pro desktop; a copy of a real data folder's `sessions/` (1,718 chats, 1.13 GB of chat JSON, the largest 19.5 MB, plus 437 MB of pictures) with an empty `settings.json`; `dev-daemon` builds (release optimizations, no LTO); before is the `main` build the desktop app was running that day, after is this branch. A launch is spawn to `NEKKOD_READY`, then the calls a window makes at once (`.scratch/boot-perf/measure.mjs`); the three chats left mid-reply were restored from the source before every run. Cold is a fresh copy of the folder, never read before (the file cache and Defender see new files); warm is the same folder launched again. One run per cold row, three per warm row.

| Launch | Before: ready / chat list | After, no saved index yet | After, index saved |
|---|---|---|---|
| Cold (fresh copy) | 15,110 ms / 18,282 ms | 15,385 ms / 19,452 ms | 409 ms / 585 ms |
| Warm, run 1 | 758 ms / 4,803 ms | 772 ms / 4,110 ms | 292 ms / 479 ms |
| Warm, run 2 | 749 ms / 4,497 ms | | 282 ms / 459 ms |
| Warm, run 3 | 708 ms / 4,492 ms | | 275 ms / 446 ms |

"Chat list" is when the first `sessions:summaries` answered (13.5 MB). `settings:get` answered within 40 ms of ready in every run, so ready is what the window's settings wait on. An earlier version of this branch built the index before ready even when none was saved: warm ready went from about 0.7 s to 3,546 ms on such a launch (the chat list still came sooner, 3,704 ms), so a launch with no index now searches the files' bytes as before and leaves building the index to the first listing.

Why: before it reported ready, nekkod read every chat file to find the chats left mid-reply, and the first chat listing of every launch parsed every chat file again to summarize it; both now come from the chat list's index, saved in the data folder between launches (`chat-list.index`, keyed per file by mtime and size and by a fingerprint of the summary code), so a launch reads only the chat files changed since. Source: #4132.

### #4004 Wall motion: panels and windows stop jittering (2026-12-03)
Area: renderer
Result: improvement
Conditions: Windows 11 desktop, hidden offscreen Electron window at 1440x900, default dark theme, the layout-evidence fixture on a two-agent Multi-agent wall (62/38 split) with both panels open; every painted frame sampled after the wall's own resize handling (`apps/desktop/scripts/immersive-view-sandbox.cjs`); one run each of `main` (533d43f4c) and the branch

| Transition | Before: reversals / jumps / slowest frame | After |
|---|---|---|
| Hide the Agents panel | 18 / 1 / 18 ms | 0 / 0 / 19.4 ms |
| Show the Agents panel | 14 / 1 / 18.3 ms | 0 / 0 / 18.1 ms |
| Hide Monitors | 2 / 0 / 20.9 ms | 0 / 0 / 18.8 ms |
| Show Monitors | 2 / 0 / 18.1 ms | 0 / 0 / 18.2 ms |
| Open a design beside an agent | 0 / 4 / 19 ms (no layout change on `main`) | 0 / 0 / 19 ms (Single agent, both panels away) |
| Close it | 0 / 0 / 18.6 ms | 0 / 0 / 19.4 ms |

A reversal is a window or panel edge moving more than 1.5 px against its overall direction in one frame; a jump is one frame covering over 60% of a box's travel. No frame over 34 ms in any transition, before or after. The "jumps" on opening a design on `main` are every window dropping 37 px under the narrow-companion notice.

Why: windows started a slide on every frame a panel resized the stage (so they lagged, overshot by the panel's width and slid back); the wall now ignores stage resizes for slides, renders in the frame its stage changes, and the collapsed panels' edge controls and gaps no longer pop in and out. Frame time did not change; this is smoothness, not speed. Source: #4004.

### #3987 DFlash2 drafted by default on CUDA with stock Qwen3.8-27B (2026-12-03)
Area: local inference
Result: mixed (faster websites and code edits, slower chat)
Conditions: RTX 5090 32 GB, Windows 11 26300, driver 621.40; Qwen3.8-27B Q4_K_M GGUF (lmstudio-community), 64K context, one session, thinking off, temperature 0; the `website` approach (three landing pages of about 14k tokens each) and the `code-edit` approach (three whole-file Rust renames), one run each. Numbers are from #3976 (`bench/runs/20261202T162203Z-website-dspine-qwen3.8-27b`).

| Metric | Nekko default (MTP) | Nekko + DFlash 2 |
|---|---|---|
| Website decode (tok/s) | 182 | 251 (+38%) |
| Website kJ / 10k tok | 23.4 | 16.2 (-31%) |
| Chat decode (tok/s) | 143 | 129 (-10%, **regression**) |
| Code edit decode (tok/s) | 755 | 765 (+1%) |

Why: DFlash2 guesses multiple tokens at once, which pays on long structured output (the websites) and is worth little on the 128-token chat prompts -- on those it is slower than MTP because verifying its longer proposals takes cycles the target-only path skips. Chat decode went from 143 to 129 tok/s, a 10% regression. Code edits moved within noise. The head is downloaded once (1.1 GB) on the first stock Qwen3.8-27B download on NVIDIA, under the Connections switch; it is not fetched again even if the user deletes it. Source: #3987, numbers from #3976.

### #3976 DSpine (through flyx) against the Nekko engine (2026-12-03)
Area: local inference
Result: no effect (a measurement: nothing in Nekko changed)
Conditions: RTX 5090 32 GB, Windows 11 26300, driver 621.40; Qwen3.8-27B Q4_K_M GGUF, 64K context, one session, thinking off, temperature 0; the `website` approach (three landing pages of about 14k tokens each, then three 128-token chats) and the `code-edit` approach (three whole-file Rust renames), one run each, every engine loaded alone. Nekko is nekkod at 34b0cd2 on llama.cpp b12722. flyx is enwove/flyx v0.2.3 serving the same GGUF; DSpine is `tencent/Qwen3.8-27B-DSpine-b16`, DFlash 2 the same z-lab file Nekko uses.

| Engine | Website decode (tok/s) | Website kJ / 10k tok | Chat decode (tok/s) | Code edit decode (tok/s) |
|---|---|---|---|---|
| llama.cpp plain | 73 | 68.3 | 75 | 73 |
| Nekko default | 182 | 23.4 | 143 | 755 |
| Nekko + DFlash 2 | 251 | 16.2 | 129 | 765 |
| Nekko optimized (DFlash + ngram, n12, b12658) | 245 | 16.8 | 123 | crashed |
| Basalt (NVFP4 pack) | 353 | 14.9 | 183 | 952 |
| flyx (MTP default) | 319 | 15.7 | 182 | 844 |
| flyx + DFlash 2 | 308 | 18.1 | 151 | 835 |
| flyx + DSpine | 397 | 13.6 | 124 | 841 |

Why: DSpine drafts 16-token blocks, which pays on long structured replies: on the same engine and GGUF it decodes the websites 29% faster than DFlash 2 (397 against 308) and uses the least energy per token of any engine. It does not help short chats (slowest flyx drafter there) or copy-heavy code edits, where prompt lookup does the work and all three flyx drafters land within 1%. Every engine passed 2 of 3 code edits, plain llama.cpp included, so the miss is the model's. Nekko optimized threw `bad allocation` and then `GGML_ASSERT(batch.slot_batched || batch.size() == 0)` on the first code edit (3,607 prompt tokens) with RAM to spare; it finished the websites. llama.cpp has no DSpine yet (ggml-org/llama.cpp#31941 is open), so Nekko cannot ship it without that. The engines also measured on 2026-12-02 moved by 3% or less in tok/s. Source: #3976, `bench/runs/20261202T162203Z-website-dspine-qwen3.8-27b`, `bench/runs/20261202T165735Z-code-edit-dspine-qwen3.8-27b`.

### #3897 Google's Gemma 4 drafter runs as MTP instead of crashing (2026-12-02)
Area: local inference
Result: improvement
Conditions: RTX 5090 32 GB, Windows 11 26300, driver 621.40; llama.cpp b12658 CUDA `llama-server` started directly with each flag set (not through the app's router); Gemma 4 E4B QAT q4_0 (`google/gemma-4-E4B-it-qat-q4_0-gguf`), 64K context, 3 runs; prose is llama-benchy tg, chat and code edit are distinct prompts per run (`bench/scripts/engine_sweep.py`). "Before" is the shipped CUDA launch (`--spec-default`, 2048 batches, f16 KV); "after" adds `--spec-draft-model mtp-gemma-4-E4B-it.gguf --spec-draft-ngl all --spec-type draft-mtp,ngram-mod --spec-draft-n-max 3`. Before this change that drafter could not be attached at all: Nekko passed it as `draft-simple` and llama.cpp aborted on load.

| Metric | Before | After |
|---|---|---|
| Prose decode (tok/s) | 234.9 ± 1.2 | 340.2 ± 11.2 |
| Chat decode (tok/s) | 244.0 | 300.0 |
| Code edit decode (tok/s) | 1,530.8 | 1,929.6 |
| Prompt (tok/s) | 25,474 | 25,843 |
| GPU memory (MiB) | 7,466 | 7,824 |

Why: Google's drafter reads the target's state, so it only runs as `draft-mtp`. With the n-gram drafter beside it, n-max 6 edited faster (2,069 tok/s) but lost prose (264.2) and chat (254.8) to n-max 3. The `simple-*` rows of the same sweep are empty: llama.cpp aborted on each. Source: #3897, `bench/runs/20261202T011755Z-sweep-all-b12658-gemma-4-e4b-qat` (before) and `bench/runs/20261202T020139Z-sweep-extra-b12658-gemma-4-e4b-qat` (after).

### #3869 Winter theme runs on the compositor (2026-12-02)
Area: renderer
Result: improvement
Conditions: MacBook Pro, macOS 27.2, Playwright Chromium (headed, 2056x1250, 120 Hz display), the Winter rules from styles.css with ten flakes and the aurora, one 5-second window per variant after 1.5 s settle, `Performance.getMetrics` deltas

| Metric | Before | After |
|---|---|---|
| Style recalculations in 5 s, snow + aurora | 600 | 64 |
| Style recalculations in 5 s, snow only | 600 | 0 |
| Main-thread task time, snow + aurora | 7.5% | 1.2% |

Why: Chromium restyles the page every frame for an animated inline `<svg>` and repaints a `background-position` animation, so each flake now moves on a `div` and the aurora slides by `transform`. The live app showed the cost as 25-45% renderer CPU at idle with Winter on, because each style pass covers the whole app; that figure is from `ps`, not re-measured in the app after the fix. Source: issue #3869 and its PR.

### #3825 CUDA engine defaults: f16 KV, 2048-token batches, MTP drafting (2026-12-01)
Area: local inference
Result: improvement
Conditions: RTX 5090 32 GB, Ryzen 9 9950X3D, Windows 11 26300, driver 621.40; llama.cpp b12658 CUDA 13.5 `llama-server` started directly with each flag set (not through the app's router); 64K context, one slot, `--jinja`, full offload; llama-benchy `ba30cee`, pp2048/tg128, 5 runs (mean ± sd); Qwen3.8-27B Q4_K_M and Gemma 4 E4B Q4_K_M (lmstudio-community). "Old" is the engine's previous argv (`--cache-type-k/v q8_0 --cache-reuse 256 --no-cache-idle-slots --spec-default` plus the vision projector); "new" swaps in an f16 cache, `-b 2048 -ub 2048`, and for Qwen `--spec-type draft-mtp,ngram-mod`.

| Metric | Before | After |
|---|---|---|
| Qwen3.8-27B pp2048 (tok/s) | 3,610 ± 91 | 3,736 ± 23 |
| Qwen3.8-27B tg128 (tok/s) | 70.7 ± 0.5 | 113.5 ± 7.4 |
| Qwen3.8-27B tg128 at 8K depth (tok/s) | 68.2 ± 1.2 | 111.0 ± 6.6 |
| Qwen3.8-27B GPU memory (MiB) | 19,453 | 23,318 |
| Gemma 4 E4B pp2048 (tok/s) | 19,214 ± 1,125 | 24,045 ± 1,517 |
| Gemma 4 E4B tg128 (tok/s) | 201.6 ± 5.8 | 217.6 ± 5.2 |
| Gemma 4 E4B GPU memory (MiB) | 5,465 | 6,283 |

Flag by flag on the same build: q8_0 against f16 with the rest new, Gemma decode 203.4 against 217.6 and Qwen 111.9 against 113.5; `-ub 2048 -b 2048` alone over plain llama-server, pp 3,399 to 3,813 (Qwen) and 20,078 to 24,100 (Gemma); MTP alone over plain, Qwen decode 72.7 to 117.9. Fixed-prompt decode with speculation is noisy (Gemma's old argv measured 602 ± 571) and is left out. Also seen: moving from the b11149 engine this machine had installed to b12658 took plain Gemma prompt processing from 14,040 to 20,078 tok/s, Ollama's level, which accounts for most of Ollama's lead on Gemma in the head-to-head (#3772).

Why: q8_0 was the default because it sped up decode on Metal (#3325); on CUDA it slows it. Larger micro-batches fill the GPU during prefill, and Qwen3.8's MTP head drafts ordinary text that the n-gram drafter cannot. Source: #3825, runs kept with the head-to-head bench (`bench/exploratory/ablation`, b12658 rows).

## Strict native permission-return comparison (#2518, 2026-11-10)

Area: perf harness. Result: failed acceptance and measurement repair; no product speedup established.
Conditions: one repaired matched pair, iPhone 18 Pro simulator, iOS 27.0 (24A434), Xcode 27.1 (27A9275), common harness `80d59e99`; apps BEFORE `c01876e6`, AFTER `c1baaf3`.

| Metric | Before | After |
|---|---|---|
| Activation, seconds | 8.843671 | Failed after approximately 60 seconds; no completed activation metric |
| Total through Allowed assertion, seconds | 10.129257 (waiter timeout) | No final Allowed time; app Not Running |

Source: [native comparison 42875392708](https://github.com/nekko-labs/nekko-agent/actions/runs/42875392708), jobs 130037226413 / 130037226936. The earlier AFTER 10.306026-second failure in [42836362940](https://github.com/nekko-labs/nekko-agent/actions/runs/42836362940) remains a failure too. Retained unified logs explicitly identify both initial process deaths as TCC microphone-service changes. BEFORE spawns a replacement PID; AFTER requests return before RunningBoard reports the old PID's death and has no observed new spawn. The stale-process race is a hypothesis supported by that ordering, not a proven app-code cause. The argument-selected fixture is not restored by the argument-free cold launch.

The next test-only common overlay persists the debug route and original app-owned App lock/theme fixture preferences, never OS authorization or credentials. One <=10-second monotonic clock now starts before the real Settings toggle and includes exit observation, the sole unconditional activation, AX and predicate setup. This is a stricter cold-return experiment, not directly comparable to the old clock origin or proof of warm-resume behavior. Native results are pending. Production permission providers, native-suite deadlines and branch protection are unchanged.

### Common cold-return setup failures and readiness measurement repair (2026-11-11)

[Run 42926857207](https://github.com/nekko-labs/nekko-agent/actions/runs/42926857207), common `84dc0b80`, same original app SHAs and iPhone 18 Pro/iOS 27.0 (24A434)/Xcode 27.1 (27A9275). Both native test builds succeeded. BEFORE: 357 protocol/request tests passed; UI test 59.943 seconds, two setup failures. AFTER: 389 protocol/request tests passed; UI test 31.421 seconds, one setup failure. **These UI test durations are not Allowed latency. No return time was measured on either leg.** BEFORE stayed busy after the real denial; AFTER queried a still-transparent row immediately after Continue appeared. Neither reached the Settings toggle or activation.

The next distinct common harness adds bounded initial-row and completed-denial predicates with stop-on-failure guards, plus DEBUG-only logs of the real request/refresh await boundaries. These do not replace providers or alter authorization; the timed return region stays byte-identical, with logging cost included in its existing ten seconds. This is a setup/measurement repair, not a measured performance improvement. Native compilation/readiness/return and matched media are unverified. Original failures and the stale-process race hypothesis above are not erased.
## session:get can return chat pictures as references (#3454, 2026-11-26)
Area: engine daemon
Result: improvement (wire bytes and read time for a window that opts in; nothing uses the option yet)
Conditions: release `nekkod` from this branch on an Apple M1 Max, behind the Local Web UI over loopback HTTP, scratch data dir from `scripts/perf/pictures.mjs --runs 7` (a 400-message agent chat with 50 tool screenshots and 6 attached pictures, 1280x720 PNGs of about 280 KB each, and a 400-message text chat). One warm-up call, then the median of 7.

| Metric | Before (default, pictures inline) | After (`{ pictures: 'refs' }`) |
|---|---|---|
| Agent chat `session:get` body | 21148000 B | 182212 B |
| Agent chat `session:get` time | 69.1 ms | 3.7 ms |
| Text chat `session:get` body | 174727 B | 174727 B |
| Text chat `session:get` time | 4.6 ms | 4.4 ms |

Why: the daemon no longer reads every blob file and base64-encodes it when the caller asks for references ([decision 0125](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0125-chat-pictures-load-on-demand.md)). The window's own numbers (heap, first paint) follow in the renderer PR. Source: this PR.
## Chat finder reads text only, not every full transcript (#3446, 2026-11-26)
Area: engine daemon, renderer
Result: improvement

Conditions: Apple M1 Max, 64 GB, macOS 27.2.1, release `nekkod` (this branch), Node v26.8.1 client over loopback HTTP (the Local Web UI transport; Electron IPC carries the same JSON), one run per row, each phase on a fresh daemon with the data dir in a temp folder (never `~/.nekko-agent`). Synthetic chats from `scripts/perf/finder-index-bench.mjs`: 12 to 31 turns each with reasoning, tool calls and 2,000 characters of tool output, 20% with a 60 KB photo, 4% long agent chats of 250 turns with 250 KB screenshots in tool results (about 10 MB each). 500 chats are about 201 MB on disk, 2,000 chats are 806 MB. "Index build" is what the first message search in the finder or palette waits for: every chat indexed, newest first. Old is `session:get` for each chat, 6 at a time (as `chatFinderIndex.ts` did); new is `sessions:finderText`, 25 chats a call, 2 calls at a time. "First 25" is the time until 25 chats are searchable. Daemon CPU is user plus system from `ps` over the phase (10 ms resolution). Client parse is the total `JSON.parse` time of the replies.

| Metric | 500 old | 500 new | 2,000 old | 2,000 new |
|---|---|---|---|---|
| First 25 chats searchable | 42 ms | 14 ms | 16 ms | 12 ms |
| Whole index built | 580 ms | 167 ms | 1693 ms | 455 ms |
| Bytes moved | 201.38 MB | 13.44 MB | 805.51 MB | 53.77 MB |
| Client JSON.parse | 128 ms | 19 ms | 520 ms | 70 ms |
| Daemon CPU | 0.44 s | 0.19 s | 1.68 s | 0.65 s |

Repeat and incremental work, new path only: asking for all chats again with the daemon's per-file cache warm took 85 ms and 0.04 s CPU (500) and 225 ms and 0.17 s CPU (2,000), the cost of building the reply (same 13.44 MB and 53.77 MB), but the app asks only for chats whose `updatedAt` changed: after one chat was saved, re-reading it took 14 ms (500) and 6 ms (2,000), 0.03 MB. The old path re-fetched each changed chat whole.

Why: the finder keeps only message text and file names, so the daemon now serves exactly that (no pictures, reasoning or tool output, parsed by skipping them) and caches it per chat file version. The first-25 times are within run-to-run noise of each other (a single sample each); the wins are bytes, total time, parse time and CPU. The daemon still reads and scans each changed chat file once, so cold CPU is not zero. Source: #3446.
## Replaying the phone Library index (#6232, 2026-12-31)
Area: Android and iOS offline Library sync
Result: synthetic Android protocol counts, not physical-device timings
Conditions: `CloudSyncTest` warm replay fixture on Windows, in-memory API, 34 files with independently sealed stills. First sync compared with a replay from cursor zero, then 33 changed pictures.

| Metric | Cold | Warm | 33 changed on replay |
|---|---:|---:|---:|
| Picture payloads returned | 34 | 0 | 33 |
| Additional preview batches | 0 | 0 | 2 |

A cached replay can skip pictures. A mostly changed replay costs extra requests (32 plus one), so normal deltas and cold restores still ask for whole pages. No production bandwidth or iPhone timing claim. Source: [#6232](https://github.com/nekko-labs/nekko-agent/issues/6232).

## iPhone chat re-reads stop re-reading the runnable skills (#3388, 2026-11-26)
Area: renderer
Result: improvement (reads per re-read)
Conditions: `swift test` on an Apple M1 Max, macOS 27.2.1, with a counting fake connection (`ReloadFanOutTests.testSkillsAreReadOnceNotOnEveryReload`): open a chat, then four re-reads (three turn ends and one explicit reload). Counts are `skills:runnable` calls, not time.
## iPhone folds streamed text into the chat once per display frame (#3387, 2026-11-26)
Area: renderer
Result: improvement (model work per frame); not profiled in the running app
Conditions: Apple M1 Max, macOS 27.2.1, Xcode 27.2, `swift test` (debug build on a macOS host, not an iPhone or the simulator), other builds running on the same machine so timings drift between runs. `XCTClockMetric`, 5 iterations. A chat of 300 saved messages and 2,000 streamed deltas of one word each delivered to `ChatModel.onEvent` inside one frame, then `flushDeltas()`. Tests: `StreamThrottleTests.testMeasureFoldingEveryDelta` (`deltaInterval` 0, the old per-delta behaviour) and `testMeasureFoldingOncePerFrame`.

| Metric | Before (every delta applied) | After (once per frame) |
|---|---|---|
| Model work for 2,000 deltas, run 1 | 1.441107-2.223989 s (values 1.690859, 2.223989, 1.689969, 1.441107, 1.747766 s) | 0.004773-0.126576 s (values 0.016698, 0.004773, 0.008505, 0.062790, 0.126576 s) |
| Model work for 2,000 deltas, run 2 | 0.321535-0.453430 s (values 0.321535, 0.355654, 0.388210, 0.421123, 0.453430 s) | 0.003622-0.018056 s (values 0.003622, 0.004890, 0.007245, 0.018056, 0.017119 s) |
| Changes published to the view for a burst of 200 deltas | 200 (one `blocksRevision` bump each) | 1 (`testABurstWithinAFrameIsOneApplication`) |

Why: each delta rewrote `turn` (an array compare, the context gauge, the last-block patch) and told SwiftUI the chat changed. Deltas now collect for one display frame and fold in as one write. The two runs differ by 4 to 5 times for the same code because the machine's load changed; compare within a run. The spread of the once-per-frame figure (a single write) is large relative to its size. Not measured: SwiftUI body evaluations per second or frame time on a device, and the added latency (at most one frame, about 16.7 ms at 60 Hz) of a token's first appearance. Source: #3387.
## Stock Qwen3.8-27B with a real MLX DFlash2 head (#3541, 2026-11-27)
Area: local inference
Result: working text streaming and draft acceptance; slower decode and no greedy text match in this sample.
Conditions: Apple M1 Max, 64 GiB unified memory, macOS 27.2.1, Metal, `mlx-vlm` 0.8.1 / MLX 0.32.5. Public [mlx-community stock 4-bit target at `b935172`](https://huggingface.co/mlx-community/Qwen3.8-27B-4bit/tree/b935172e4bb5dcd0543774a34748fb92422e3027) (Apache-2.0, stock 4-bit affine, group size 64) and [incoai full BF16 head at `015e795`](https://huggingface.co/incoai/Qwen3.8-27B-DFlash2/tree/015e795645c74b1a0eeef3b570031fb62e769bc5). Same `mlx_vlm.server` in both arms, without a head and then with `--draft-model <head> --draft-kind dflash`. One isolated, offline loopback server at a time through Nekko's production router and supervisor; no desktop or full daemon. One 24-token warmup per arm, then three sequential `/v1/chat/completions` SSE requests of 128 completion tokens each (temperature 0, seed 42, thinking off, usage requested, zero cached prompt tokens). Decode uses upstream `timings.predicted_per_second`; aggregate divides 384 completion tokens by summed `predicted_ms`. Single sequential sample, not a variance or thermal study.

| Prompt | Baseline decode tok/s | DFlash2 decode tok/s | Draft tokens accepted / proposed | Draft rounds | Greedy text, first differing UTF-8 byte (zero-based) |
|---|---:|---:|---:|---:|---|
| Python interval merge | 11.643 | 2.602 | 96 / 122 | 31 | Different, 133 |
| Botanist's journal | 13.208 | 4.525 | 65 / 131 | 62 | Different, 493 |
| Meal-planning tips | 14.059 | 11.628 | 66 / 121 | 61 | Different, 579 |
| Aggregate (excludes warmup) | 12.890 | 4.340 | 227 / 374 (60.7%) | 154 | 0 of 3 exact text matches |

The router streamed all eight replies to `finish_reason: length`, final usage/timings, and `[DONE]`. Baseline had no draft counters; the head emitted the readiness marker and the final usage chunks reported `draft_kind: dflash`. Public-ID and no-model requests resolved to the same local target; an adapter request was rejected with HTTP 400. Paired watchdog checks: target ready in 4.508 s vs. 8.966 s with the head, system-wide free percentage never below 52% vs. 46%, macOS pressure stayed normal and swap stayed at the pre-existing 628.25 MiB. Both child processes and all four ports were gone after teardown.

The head was active, but its accepted guesses did not translate into faster decode (0.337× baseline). The measurement does not locate the cause of the slowdown or greedy divergence; neither is evidence of a router failure. Keep MLX DFlash2 opt-in and do not claim lossless decoding or a speedup on this pair. Not measured: emitted token-ID parity, stochastic sampling, long contexts, image requests, other hosts, or full desktop/daemon flow. The [public LM Studio 8-bit run](#unmeasured) stopped before target readiness, and no installed weights were tested. Source: [#3541](https://github.com/nekko-labs/nekko-agent/issues/3541); exact counters, raw SSE, health logs, and cleanup receipts are under `.scratch/mlx-3541/evidence/run-4bit-20261127T030138Z/` in the benchmark worktree.

### Follow-up: 4-bit/group64 MLX DFlash2 head (#3541, 2026-11-27)
Area: local inference
Result: smaller draft weights; no aggregate decode gain over the full head and no exact greedy text match to either target-only run.
Conditions: same M1 Max, Metal, `mlx-vlm` 0.8.1 / MLX 0.32.5, public 4-bit target, Rust router/supervisor binary, and byte-identical request bodies as above. One offline loopback server at a time: fresh target-only control, then the converted head; one 24-token warmup and three 128-token completions per arm. The archived full-head run was not repeated. Rates below exclude the warmup; each arm is one sequential sample.

[Upstream `mlx-vlm` 0.8.1](https://pypi.org/project/mlx-vlm/0.8.1/) recommends 4-bit/group64 for DFlash2. Using only the local incoai full head, the unmodified `mlx_vlm.convert --hf-path <full-head> --mlx-path <separate-parent>/Qwen3.8-27B-DFlash2 --quantize --q-bits 4 --q-group-size 64` exited 0. The export retained the `DFlash2DraftModel` architecture and DFlash2 settings. The safetensors header confirmed 49 packed weights and matching affine group scales and biases. Draft weight bytes fell from 3,848,817,896 to 1,082,881,523 (71.9% smaller). The original and exported heads have the same basename under separate parents. The runtime selected the exported path via `--draft-model <export> --draft-kind dflash` and logged that the drafter was ready.

| Prompt | Saved target-only tok/s | Saved full head tok/s | Fresh target-only tok/s | 4-bit head tok/s | 4-bit accepted / proposed (rounds) | First differing UTF-8 byte vs. either target-only run (zero-based) |
|---|---:|---:|---:|---:|---:|---:|
| Python interval merge | 11.643 | 2.602 | 16.305 | 2.299 | 95 / 126 (32) | 133 |
| Botanist's journal | 13.208 | 4.525 | 17.305 | 4.877 | 71 / 135 (56) | 493 |
| Meal-planning tips | 14.059 | 11.628 | 17.280 | 17.629 | 67 / 119 (60) | 579 |
| Aggregate | 12.890 | 4.340 | 16.950 | 4.306 | 233 / 380 (148; 61.3%) | 0 of 3 exact text matches |

The two target-only runs matched byte-for-byte on all three prompts; the two draft runs also matched one another on all three, despite different acceptance counts (full head: 227 / 374, 60.7%). The converted head was 0.334× the saved target-only rate and 0.254× the fresh target-only rate. The numbered list got faster but the aggregate stayed near the full head's rate. The baselines' speed spread and single sequential runs do not establish a small head-to-head speed difference or explain the text divergence. Leave the MLX draft unset for baseline speed and output on this setup; for an opt-in MLX trial, the smaller head saves weight storage, not aggregate decode time in this sample. Parity here is exact emitted text, not token IDs.

All eight new SSE streams finished at the token limit with final usage and `[DONE]`. The completed runs stayed at normal macOS pressure and 628.25 MiB swap, with at least 43.07 GiB disk free during sampling; both supervisors and children stopped and all four loopback ports closed. An initial target-only attempt stopped on the disk watchdog; only the hash-verified remnants of the prior incomplete public 8-bit scratch download were removed before retrying with the original 24 GiB floor. No 8-bit model was run in the follow-up. Source: [#3541](https://github.com/nekko-labs/nekko-agent/issues/3541); conversion receipt and packed-tensor check in `.scratch/mlx-3541/evidence/convert-head-4bit-g64-20261127T030925Z/`, and requests, raw SSE, `comparison.json`, launch logs and cleanup receipts in `.scratch/mlx-3541/evidence/run-head-4bit-g64-20261127T031329Z/` in the benchmark worktree.

## Stock Qwen3.8-27B with a real GGUF DFlash2 head (#3541, 2026-11-27)
Area: local inference
Result: improvement in this local decode sample; exact greedy token and text matches
Conditions: Apple M1 Max (64 GB), macOS 27.2.1, Metal `llama-server` b12503 (`4577932fa`), stock `Qwen3.8-27B-Q4_K_M.gguf` plus `Qwen3.8-27B-DFlash2-Q4_K_M.gguf`. One isolated loopback server at a time, 4096 context, one slot, full GPU layer offload requested, f16 KV, prompt caching off, one discarded 16-token warmup per launch. Three short prompts (Python interval merge, botanist's journal, numbered meal-planning tips), 160 output tokens each, native `/completion` with Qwen thinking disabled, greedy (`temperature: 0`, seed 42). Decode tok/s is from server `timings.predicted_per_second`; aggregate is total output tokens divided by total decode time. These are single sequential runs, not a variance or thermal study.

| Metric | No speculation | #3496 args: `--spec-default` + `draft-dflash` | Explicit `draft-dflash2` without `--spec-default` |
|---|---:|---:|---:|
| Python code decode | 12.31 tok/s | 44.21 tok/s | 42.29 tok/s |
| Journal decode | 12.28 tok/s | 17.86 tok/s | 16.88 tok/s |
| Numbered tips decode | 11.65 tok/s | 14.70 tok/s | 13.93 tok/s |
| Aggregate decode | 12.15 tok/s | 20.58 tok/s | 19.52 tok/s |
| Accepted / proposed drafts, same prompt order | not reported | 133/175, 99/397, 87/487 | 133/175, 99/397, 87/487 |
| Greedy token IDs equal to target-only | reference | 480/480 | 480/480 |

Each draft arm used `--spec-draft-model <head.gguf> --spec-draft-ngl all --spec-type <mode> --spec-draft-n-max 7`. With `--spec-default`, explicit `draft-dflash2` also worked (44.73 / 16.37 / 13.11 tok/s, 18.90 aggregate); `draft-dflash` without it worked too (34.52 / 13.32 / 10.99 tok/s, 15.48 aggregate). All four draft arms initialized `draft-dflash2` in the server log and returned the same 319/1059 acceptance count and identical token IDs and text. `--spec-default` alone reported no draft counters and returned the same tokens (9.84 / 9.96 / 9.34 tok/s, 9.77 aggregate). The order and spread do not establish a speed difference between equivalent flags.

**q8_0 KV cross-check (the app's default cache type):** with explicit `--cache-type-k q8_0 --cache-type-v q8_0` in both arms, target-only decoded at 9.45 tok/s aggregate and #3496 at 17.73 tok/s. The draft accepted 323/1035 proposals (133/175, 99/397, 91/463). Code and journal matched all 320 tokens; the numbered list first differed at output token 111, comparing q8_0 with and without the draft. Do not assume exact greedy parity with quantized KV. Use explicit f16 KV to reproduce the parity check above; the backend does not change the cache setting.

Why: the real head's GGUF v3 header says `general.architecture=dflash`, not `dflash2`; its eight-token block and `dflash.conv_kernel_size=2`, `dflash.selector_rank=256`, `dflash.selector_top_k=16` are DFlash2 metadata. The target says `qwen35`, with 64 blocks and width 5120; both headers report Q4_K_M and a 248,320-token vocabulary. b12503 initialized the DFlash2 implementation even when asked for `draft-dflash`, so the backend reuses the verified [#3496 launcher](https://github.com/nekko-labs/nekko-agent/commit/05c84f0ca9eca7a5081a7d9cfdcf89c6917676a6) without adding a second mode. All servers were stopped and their ports checked closed. Not measured in the b12503 GGUF run: long contexts, stochastic sampling, or the desktop/daemon end-to-end path. The newer pin is tested separately below; the MLX result is above. Source: [#3541](https://github.com/nekko-labs/nekko-agent/issues/3541); local raw headers, argv, requests, responses, server logs and cleanup receipts are under `.scratch/qwen38/evidence/` in the benchmark worktree.

### Follow-up: pinned b12556 GGUF on Metal (#3541, 2026-11-27)
Area: local inference
Result: active DFlash2 and faster aggregate decode in both cache modes; exact greedy parity with f16, not with q8_0.
Conditions: Apple M1 Max, 64 GiB unified memory, macOS 27.2.1. Official [b12556 macOS arm64 release](https://github.com/ggml-org/llama.cpp/releases/tag/b12556) (`50518b64c`), archive SHA-256 verified against GitHub. Same local Q4_K_M target and head as above, no downloads of weights. One isolated offline loopback `llama-server` at a time, Metal, 4096 context, one slot, full GPU offload requested, prompt caching off. Explicit f16 or q8_0 K and V on the target in each pair. Target-only used no speculation; both draft arms used the #3496 flags `--spec-default --spec-draft-model <head.gguf> --spec-draft-ngl all --spec-type draft-dflash --spec-draft-n-max 7`. Both logs showed initialization of `draft-dflash2`.

The saved harness sent byte-identical request bodies to the b12503 run: one discarded 16-token warmup and three native `/completion` requests per arm (160 output tokens each, thinking off, temperature 0, seed 42, token IDs returned). All reached their token limit with zero prompt-cache hits. Per-prompt rates are server decode timings; aggregate is 480 tokens divided by summed decode time, excluding warmup and prompt processing. Each arm is a single sequential sample.

| Prompt | f16 target-only tok/s | f16 + draft tok/s | f16 accepted / proposed | q8_0 target-only tok/s | q8_0 + draft tok/s | q8_0 accepted / proposed |
|---|---:|---:|---:|---:|---:|---:|
| Python interval merge | 12.23 | 41.63 | 133 / 175 | 11.59 | 41.80 | 133 / 175 |
| Botanist's journal | 12.24 | 17.30 | 99 / 397 | 11.36 | 17.05 | 99 / 397 |
| Numbered meal-planning tips | 11.62 | 13.84 | 87 / 487 | 11.32 | 14.64 | 91 / 463 |
| Aggregate | 12.10 | 19.59 | 319 / 1059 | 11.49 | 20.01 | 323 / 1035 |

Target-only reported no draft counters. With f16, all 480 emitted token IDs and all three texts exactly matched the f16 target-only run. With q8_0, code and journal matched all 320 tokens and both texts; the list first differed at output token 111 (one-based) and UTF-8 byte offset 500 (zero-based) against the q8_0 target-only run. The measured gain varied by prompt; neither cache setting is a general speed or parity guarantee.

The watchdog sampled normal macOS pressure throughout, with at least 45% system-wide reported free memory, unchanged 628.25 MiB swap, and at least 42.29 GiB disk free. All four owned server PIDs were reaped and their loopback ports checked closed. No managed install, full desktop/daemon flow, long contexts, stochastic sampling, or other hardware was tested. Source: [#3541](https://github.com/nekko-labs/nekko-agent/issues/3541); argv, raw requests and responses, server logs, watchdog samples, cleanup receipts, and `comparison.json` are under `.scratch/qwen38/evidence/b12556-20261127T031928Z/` in the benchmark worktree.

## Selective chat orchestration (#3527, 2026-11-27)
Area: local inference / engine daemon
Result: mixed (workload probe, not a before/after build benchmark)
Conditions: Apple M1 Max, 64 GB, macOS 27.2.1; isolated loopback llama.cpp/Metal; Qwen 3.6 35B-A3B Q4_K_M leader, Gemma 4 E4B Q4_K_M worker. Temperature 0, 768 output tokens per model call. One sequential run per arm on the pre-change daemon, one four-file synthetic read-only audit, nine expected fields. The direct and coordinator-only arms used the same read-it-yourself instruction; the worker arm instructed a split and auto-approved only the narrow fixture assignment. Markdown fences were accepted; prose outside the JSON failed the check.

| Arm | Wall time | Model requests | Result |
| --- | ---: | ---: | --- |
| Direct | 45.870 s | 2 | Incorrect: north ledger counts only |
| Coordinator only | 45.560 s | 2 | Correct values and output shape |
| Coordinator + Gemma | 99.494 s | 5 | Approved worker returned; correct values, extra prose |

Why: a worker added inference round trips and a handoff on this small task. The experiment does not establish a general speed or quality effect, a hosted-provider comparison, or performance after the new intent gate. Source: isolated scripted evidence from the issue's development run.
## iPhone prompt photo thumbnails decode once, off the main thread (#3383, 2026-11-26)
Area: renderer
Result: improvement (main-thread cost per photo per row evaluation); not profiled in the running app
Conditions: Apple M1 Max, macOS 27.2.1, Xcode 27.2, `swift test` (debug build, macOS host, not an iPhone or the simulator). `XCTClockMetric`, 5 iterations of 20 operations on a synthetic 1200x900 PNG photo (a stand-in for the computer's small copy; real JPEG decode will differ). Test source: `PhotoThumbnailsTests.testMeasureDecodeOnEveryEvaluation` and `testMeasureCacheLookup`.

| Metric | Before (decode in `body`, every evaluation) | After (cache lookup) |
|---|---|---|
| 20 operations, average of 5 | 0.101 s (values 0.080941, 0.093835, 0.109693, 0.086324, 0.134203 s) | 0.000072 s (values 0.000080, 0.000073, 0.000072, 0.000070, 0.000071 s) |

Why: `PhotoStrip` base64-decoded and ImageIO-thumbnailed each photo on the main thread every time its row re-evaluated; the decode now runs once on a background task and the result is held in a bounded `NSCache` (200 images or 24 MB). The first decode of each photo still costs the same, but off the main thread. Not measured: hitches while scrolling a photo chat on a device (Instruments Hitches). Source: #3383.
## Warm chat switch: parked panes hold their animations without a stylesheet rule (#712, PR #3486, 2026-11-26)
Area: renderer
Result: improvement (fixes a regression)
Conditions: a cloud Linux container, Intel Xeon @ 2.10GHz (4 threads), Chrome 158.0.8127.36 headless, `--no-gpu`, the production `build:web` renderer, a release `nekkod`. `node scripts/perf/run.mjs --only latency --no-gpu --report-only`, 40 warm switches per run, on `main` at `c92eac969`. Sequential runs on one machine, not interleaved, so compare the bands, not single runs.

| Metric | `main` (runs 1, 2) | `main` without the rule (runs 1, 2) | This change (runs 1, 2) |
|---|---|---|---|
| Switch to a warm chat, to paint, p50 | 25.0 / 26.0 ms | 16.3 / 15.7 ms | 15.1 / 16.0 ms |
| Switch to a warm chat, to paint, p95 | 32.0 / 37.7 ms | 24.7 / 24.1 ms | 23.2 / 22.7 ms |
| Switch to a cold chat, frame painted, p50 | 30.2 ms (run 1) | - | 29.3 / 30.6 ms |

CI's own numbers show when it started. The PR speed contract's warm switch read 11 to 15 ms p50 (14 to 19 ms p95) on every runner type up to the 22:47 UTC run on 2026-11-25, and 18 to 26 ms p50 (24 to 33 ms p95) from 23:44 on, over the 30 ms gate on unchanged base about half the time. The nightly perf job on `main` read 10 to 16 ms p50 from 2026-11-06 to 2026-11-25. Of the four PRs merged between those runs, #3407 was the only renderer change.

Why: #3407 paused a parked pane's animations with `[data-pane-hidden] * { animation-play-state: paused !important }`. `data-pane-hidden` flips on both panes in every warm switch, and a rule that matches every descendant makes the browser restyle each pane's whole transcript inside the switch. The rule is gone. `useParkedAnimations` (`parkedAnimations.ts`) pauses the animations that are actually running through the Web Animations API one frame after the pane parks, and plays them when it is shown. `data-pane-hidden` stays for the decor clock, which no stylesheet rule reads now. What it gives up: an animation that starts inside a parked pane runs until the pane parks again. Source: #712, PR #3486.

## Renderer code splitting: non-default tabs, QR and Remotion load after first paint (#3445, PR #3455, 2026-11-26)
Area: renderer
Result: improvement (startup); no effect on chat switching or keypress
Conditions: Apple M1 Max (10 cores, 64 GB), macOS 27.2.1, Node v26.8.1, Chrome for Testing (Playwright chromium-1248) headless, `--no-gpu`, the production `build:web` renderer, a debug `nekkod` (`NEKKOD_PATH`; the startup probe does not exercise it). Before: `main` at `cde5e98da` built in its own worktree. After: the same commit plus this change. Three runs of `node scripts/perf/run.mjs --only startup --no-gpu` each, alternating before, after, before, after, before, after (`--app <before worktree>` for before). Each run is 5 cold-profile loads (new browser, empty profile), on a scratch data dir and a scripted model, never the user's app. Other agents were building and testing on the same machine, so absolute numbers drift between runs (an earlier non-alternating pass read about 40 ms lower on both sides); only the alternating pairs are compared.

Each cell is run 1 / 2 / 3.

| Metric (startup probe) | Before | After |
|---|---|---|
| JavaScript loaded by the time the main view is interactive | 6475 KiB in 5 files, all three runs | 4332 KiB in 24 files, all three runs |
| Main view interactive, median of 5 loads | 333.7 / 334.5 / 320.3 ms | 282.6 / 256.3 / 277.5 ms |
| Main view interactive, slowest of 5 | 368.5 / 355.0 / 371.8 ms | 312.4 / 275.9 / 291.6 ms |
| First contentful paint, median of 5 loads | 224 / 208 / 208 ms | 184 / 116 / 168 ms |
| Entry chunk `index`, raw | 5,488,286 bytes | 2,781,791 bytes (695,431 gzip, from 1,324,131) |
| Renderer JavaScript total (all chunks) | 18506 KiB raw, 4232 KiB gzip, 117 chunks | 18546 KiB raw, 4265 KiB gzip, 153 chunks |

Chat switching and typing, from `node scripts/perf/run.mjs --only latency --no-gpu --report-only`, p50 / p95 per run, before 1 / 2 / 3 then after 1 / 2 (a third quiet after-run did not complete: it hung and was killed, and its two reruns landed while another agent's `cargo build` had the machine at a load average of 50 to 80):

| Metric | Before | After |
|---|---|---|
| Keypress to paint, chat composer | 3.6 / 3.7 / 3.7 ms, p95 5.0 / 5.5 / 5.4 ms | 3.6 / 3.8 ms, p95 6.1 / 5.3 ms |
| Switch to a warm chat | 8.2 / 8.1 / 8.1 ms, p95 8.9 / 9.2 / 8.9 ms | 8.1 / 8.2 ms, p95 9.1 / 9.1 ms |
| Switch to a cold chat, frame painted | 14.5 / 13.8 / 13.7 ms, p95 17.8 / 15.9 / 16.1 ms | 14.3 / 15.0 ms, p95 16.9 / 16.8 ms |
| Same three, a back-to-back pair under load (load average 76), before then after | keypress 6.7 ms, warm 16.5 ms, cold frame 32.6 ms | keypress 6.9 ms, warm 16.4 ms, cold frame 32.7 ms |

Tab switching, which the speed contract has no probe for, measured with a throwaway script (click each rail item, time to the second `requestAnimationFrame`, 3 fresh browsers, 5 tabs, vsync 60 Hz so 33 ms is the floor for two frames; not committed): after the prefetch had finished (6 s after load) every tab read 21.8 to 33.3 ms in the after build, the same band as before except Automations, which read 126.3 to 133.2 ms before and 32.7 to 33.3 ms after (cause not isolated). A click at 0.7 s after load, before any prefetch (it starts 1.5 s after load), also read 30.6 to 37.8 ms on the after build, so a not-yet-loaded tab did not cost a visible frame on loopback.

Why: `App.tsx` imported ten views eagerly, which pulled Remotion (through the Automations first-workflow wizard), the whole Settings tree and every other tab into the entry chunk. They are now `React.lazy` chunks (`lazyViews.ts`) with no Suspense fallback (nothing shows, no spinner), fetched one per idle slice starting 1.5 s after the page loads so they never compete with first paint; `qrcode` is imported where a code is drawn. Starting the prefetch after two frames instead of 1.5 s read 6447 KiB loaded and about 270 ms interactive in a first pass, because the fetches landed before the probe's "interactive" mark: the delay is what makes the saving real.

What did not change. The 24 files loaded by interactive are the entry (2716 KiB, of which about 400 KiB is `react-dom/server`, used by the composer's `MarkdownEditor` to highlight on every keystroke), `store` (858 KiB, mostly `react-dom/client`), and 22 small shared chunks (about 750 KiB: `AutomationsPane` 274, the icon set 225, terminal and artifact helpers) that the Agents view itself imports and that used to be folded into the entry. The total JavaScript grew 40 KiB because shared code is now emitted once per chunk boundary; nothing a user loads grew. No `manualChunks`: the files are local, so there is no long-lived HTTP cache for a vendor split to protect, and the parse cost is the same either way. Source: #3445. Reproduce with the commands above.

## iPhone delegating chats stop re-reading the chat list on every tool result (#3384, 2026-11-26)
Area: renderer
Result: improvement (reads per turn)
Conditions: `swift test` on an Apple M1 Max, macOS 27.2.1, with a counting fake connection (`AgentStateRefreshTests.testOtherToolsResultsReadNothing`): a chat whose transcript holds a `spawn_agent` call, then ten `bash` tool results. Counts are `sessions:summaries` calls, not time.

| Metric | Before | After |
|---|---|---|
| `sessions:summaries` calls caused by 10 shell tool results | 10 (12 calls in the test against 2 after the first read and the sub-agent's own result) | 0 (2 calls) |
| `sessions:summaries` calls for a burst of 8 sub-agent results | not measured | 1 in flight, then 1 more (`testABurstOfSubAgentResultsIsCoalesced`) |

Why: `ChatModel` refreshed the agent state (watches, child chats) on every tool result; it now refreshes only for a watch, clip or sub-agent result, and one refresh runs at a time with a trailing re-read. Not measured: bytes or milliseconds per read on a real account. Source: #3384.
## Android: send confirmation backs off instead of re-reading the chat twice a second (#3411, 2026-11-26)
Area: renderer (Android app, relay traffic)
Result: improvement (call count in a JVM unit test; no phone, relay or engine measurement)
Conditions: JVM unit test `OutboxTest` on the Apple M1 Max Mac, kotlinx-coroutines-test virtual time, a counting `FakeCaller`. One prompt is sent to a chat whose `chat:send` has not answered and whose `session:get` does not list the prompt yet (a long turn); `session:get` calls counted over the first 10 s of virtual time, the one read made before sending included. One run each side (the count is deterministic).

| Metric | Before | After |
|---|---|---|
| `session:get` calls in the first 10 s of a send | 20 | 5 |

Why: the confirmation loop read the whole chat every 500 ms until the chat listed the prompt id. It now waits on the computer's first event for the chat, on `chat:send` answering, or on a 0.5, 1, 2, 4 s backoff (the iPhone's `Outbox`). The unit test also shows an early wake: with the prompt already listed, the first event for the chat triggers the one re-read at once, instead of up to 500 ms later. Source: #3411.
## Android chat re-reads stop re-reading the runnable skills (#3415, 2026-11-26)
Area: renderer (Android app, relay traffic)
Result: improvement (reads per re-read)
Conditions: JVM unit test `ChatControllerTest` on an Apple M1 Max with a counting fake connection: open a chat, then four re-reads. Counts are `skills:runnable` calls, not time. "Before" runs the same five reads with `refreshSkills = true`, which is what every reload did before this change.

| Metric | Before | After |
|---|---|---|
| `skills:runnable` calls for one open plus four re-reads | 5 | 1 |

Why: `ChatModel.reload` read the skills list with every re-read; it now reads it on the first read and on a reconnect. This is the part of the chat-open fan-out that needed no engine change. The paged open (`session:page`, tail first) is not implemented: phones cannot call it (#3439), so the 300-message read is unchanged and unmeasured. Source: #3388.
Why: `ChatController.reload` read the skills list with every re-read (each turn end, answered card, setting change, reconnect); it now reads it on the first read, on a reconnect and after a failed read. This is the part of the chat-open fan-out that needs no engine change (the iPhone did the same, #3388). The paged open (`session:page`, tail first) is not implemented: phones cannot call it (#3439), so the 300-message read is unchanged and unmeasured. Source: #3415.
## Android: saved chats are encoded and written off the main thread (#3413, 2026-11-26)
Area: renderer (Android app, main thread)
Result: improvement (JVM unit-level timing of the caller's thread; no phone)
Conditions: Apple M1 Max, macOS 27.2, JDK 17, JVM unit test `SavedTranscriptsBench` in `:protocol` on real files in a temp folder (a temp file, then a rename, as `OfflineFileStore` writes). A 300-message chat. Time the calling thread spends in `SavedTranscripts.save`, median / p90 of 60 saves after a warm-up of 60; "changed" is one more message each time (after a turn), "same" is a new `Session` with identical content (after a reconnect re-read). Before is `main` (all work on the caller's thread), run twice; after is run three times. The Mac was shared with other agents (load average 37 to 99). "Queued" is the caller's time only: the encode and write happen about 250 ms later on the queue and are not on this thread.

| Metric (caller ms per save, median / p90) | Before (`main`) | After, no queue (same thread) | After, queued |
|---|---|---|---|
| Changed chat | 3.077 / 3.457, 3.129 / 3.910 | 2.896 / 3.163, 3.092 / 3.508, 2.756 / 3.304 | 0.007 / 0.014, 0.006 / 0.016, 0.007 / 0.013 |
| Same chat again | 1.480 / 1.671, 1.454 / 1.732 | 0.200 / 0.263, 0.199 / 0.278, 0.212 / 0.300 | 0.006 / 0.009, 0.003 / 0.004, 0.006 / 0.017 |

Why: `ChatController.reload` called `SavedTranscripts.save` inline on Main after every read, which serialised the chat up to twice, hashed it byte by byte and rewrote the index; the chat list did the same after each summaries read. Now the copy is filed away and written on one background queue, newest per chat, after a short pause; an unchanged chat only moves to the front (a cheap signature, no encoding). This is a JVM on an M1 Max, not a phone: the real main-thread saving is larger on a mid-range device and the file system is slower. The chat list write was not timed separately. Source: #3413.
## Perf harness: report-only probes and their first baselines (#3382, 2026-11-26)
Area: perf harness
Result: measurement addition (baselines, not a performance change); nothing gates
Conditions: probes added in #3382 (issue #3374), branched from `main` at `1749c1ecc`, before the renderer and daemon optimizations they are meant to measure (markdown streaming memo, session list identity, hidden timers). Local: Apple M1 Max (10 cores, 64 GB), macOS 27.2.1, Node v26.8.1, Chrome for Testing 156.0.8078.4 headless, `--no-gpu`, release `nekkod`, the production `build:web` renderer, branch head `7bf5b20f`. Three full runs of `node scripts/perf/run.mjs --only extras --no-gpu` back to back. Every browser headless with a new empty profile, every run on a scratch data dir and a scripted model, never the user's app or `~/.nekko-agent`. CI: the `perf` job of #3382 (GitHub Actions run 45711834653), ubuntu-latest, 4 vCPU Intel Xeon 6975P-C, 15 GB, Chrome 157.0.8103.78, `--no-gpu`, one run (a merge of the PR onto the then-current `main`, which already held #3375, #3380 and #3381; none touch the renderer, and the renderer JS total moved 5 KiB from it).

Each cell is local run 1 / 2 / 3, then the one CI run.

| Probe | Local (M1 Max) | CI runner |
|---|---|---|
| Frame work per frame, 16 KB mixed-markdown reply at 300 tokens/s, p50 | 3.139 / 3.393 / 3.162 ms | 3.85 ms |
| same, p95 | 4.555 / 4.885 / 4.670 ms | 6.83 ms |
| same, p95 of the last third of the frames | 4.710 / 5.111 / 4.868 ms | 7.25 ms |
| Frame work in chat A (28 KB reply streaming) while chat B finishes a turn each second, p50 | 3.340 / 3.534 / 3.560 ms | 4.98 ms |
| same, p95 | 9.722 / 12.141 / 9.823 ms | 19.51 ms |
| same, worst frame | 29.892 / 21.769 / 33.861 ms | 45.42 ms |
| Cold profile, first contentful paint, median of 5 loads | 212 / 192 / 192 ms | 224 ms |
| Cold profile, main view interactive, median of 5 loads | 338.0 / 329.8 / 317.2 ms | 372.7 ms |
| Cold profile, main view interactive, slowest of 5 | 356.2 / 348.5 / 365.6 ms | 387.2 ms |
| Renderer production build, JavaScript total (117 chunks) | 18494 KiB raw, 4228 KiB gzip | 18499 KiB raw, 4234 KiB gzip |
| JavaScript loaded by the time the main view is interactive (5 files) | 6464 KiB raw | 6469 KiB raw |
| Idle CPU, window hidden, no agent: renderer processes | 0.687 / 0.099 / 0.490 % of a core | 0.00 % |
| same: whole Chromium tree | 1.472 / 1.183 / 1.861 % | 3.79 % |
| Idle CPU, window hidden, one agent streaming: renderer processes | 2.345 / 1.771 / 1.380 % | 1.60 % |
| same: whole Chromium tree | 3.615 / 3.049 / 2.464 % | 2.30 % |
| same: GPU / browser process | 0.195 / 0.197 / 0.296 % and 0.488 / 0.393 / 0.197 % | 0.00 % and 0.10 % |
| same: Local Web UI server with `nekkod` (stands in for the desktop main process) | 4.103 / 4.131 / 2.859 % | 3.19 % |

Largest chunks, raw bytes (the same on both machines to within the 5 KiB): `index` 5,477,763; `elk` 2,619,707; `es` 1,316,096; `chunk-NGNAAXSQ` 1,070,766; `store` 878,198; `cytoscape.esm` 869,880; `ghostty-web` 670,054; `katex` 499,252; `xterm` 411,836. Of these only `index`, `store` and `icons` load by startup; the full listing is in `perf-report.json` (`reportOnly.startup.build.chunks`) and the top 15 in the job summary.

What each measures. Frame work is the gate's own measure (main-thread busy time per `AnimationFrame` span in a vsync-paced browser) over the whole streaming window; the 16 KB reply is traced from about 2.5 KB to the end (about 11.4 s, 680 frames), so the last third carries the largest replies. The gate's 28 KB reply for chat A in the concurrent probe is the one the gate streams; chat B's `done` events (9 turns in 8 s) are what refresh the session list. "Interactive" is the first frame, and a user-blocking task after it, with the rail and a board window on screen, from navigation start, on loopback (a real disk or network adds to it). Idle CPU is read per process from `ps` (macOS) or `/proc` (Linux) over a 10 s window, counting only processes alive at both ends, with the page reporting `visibilityState` "hidden" (a second tab in front) and the agent still streaming at the end of the window.

Read before comparing. These are baselines of the code before the optimizations, on one machine each; the local idle figures move about 2x between runs, and the CI row is a single run, so a difference smaller than that spread is not a result. The first local idle attempt (before the read was changed to per-process) used the page's `TaskDuration` and `SystemInfo` CPU time, which disagreed with `ps` by up to 90x on some runs, so those figures are discarded and not quoted. The probes cannot see the desktop's Electron main process, only the Local Web UI server that runs the same engine. Source: #3382, [CI run](https://github.com/nekko-labs/nekko-agent/actions/runs/45711834653). Run one probe with `node scripts/perf/run.mjs --only <long-stream|concurrent|startup|idle> --no-gpu`.

## Android: a streamed token patches the last block instead of rebuilding a 300-message chat (#3410, 2026-11-26)
Area: renderer (Android app, main thread)
Result: improvement (JVM unit-level timing of the per-token projection; no device or emulator frame stats)
Conditions: Apple M1 Max, macOS 27.2, JDK 17 (Gradle toolchain), JVM unit test `StreamingProjectionBench` (not a phone, no Compose drawing). A 300-message chat (75 turns of prompt, reply with a tool call, tool result, reply; about 1 KB of prose per reply and 2 KB of tool output), then 3000 streamed `Text` tokens into a new turn. Each token runs `Transcript.apply`, `ChatController.project` and what `ChatScreen` derives per new `ChatUi` (list keys, `transcriptRows`, `ReplyTopics.voices`). Thread CPU time (`ThreadMXBean`) per token, median of 5 passes after 2 warm-up passes; 3 separate Gradle runs per side. The Mac was shared with other agents (load average 40 to 99), so wall-clock passes in the first two before runs scattered from 0.8 to 4.7 ms per token and were discarded for CPU time.

| Metric (CPU ms per token, median of 5 passes, 3 runs) | Before | After |
|---|---|---|
| Steps shown (`showSteps = true`) | 0.803, 0.966, 0.947 | 0.118, 0.135, 0.139 |
| Steps folded (`showSteps = false`) | 0.767, 0.903, 0.812 | 0.087, 0.098, 0.098 |

Why: the saved transcript (`Transcript.fromMessages`), `QuestionReplies.project` and `TurnDetails.footers` were redone over every saved message on each token; they are now parsed once per `Session` instance (`ChatProjector`) and a token that only grew the live reply swaps the last block of the previous result. The screen keeps keys, row objects (so Compose can skip rows it already drew) and reply voices (a regex scan per message) for the earlier blocks. What remains per token is `transcriptRows`, which still walks every block. Streamed words are also applied once per frame (`DeltaCoalescer`), which the unit test cannot time. Source: #3410.
## Streaming a long reply re-parses only the block being written (2026-11-26)
Area: renderer
Result: improvement
Conditions: Apple M1 Max, macOS 27.2, Node v26.8.1, vitest 5.0.5 with jsdom, React `act` renders (no layout or paint), `ChatMarkdown` with `topics` on. A synthetic 15,197-character reply (headings, a bold/code/link paragraph with a `#123` chip, a two-item list and a code fence, repeated) fed as 379 cumulative 40-character deltas, old and new `Markdown.tsx` in the same process, run alternately 5 times. The machine was shared with other agents, so absolute numbers vary between rounds (before ran 3.88 to 18.93 ms); the ratio is the finding. An earlier 3-round run of the same script gave before 3.88-4.50 and after 0.72-2.46 ms/delta (one after round was a 2.46 outlier).

| Metric (5 rounds) | Before | After |
|---|---|---|
| Mean per delta | 10.29, 9.93, 10.49, 9.79, 18.93 ms | 2.00, 2.37, 1.92, 2.14, 1.24 ms |
| Second-half mean per delta | 14.15, 14.88, 14.95, 14.21, 25.72 ms | 2.38, 3.32, 2.80, 3.52, 1.85 ms |
| p95 per delta | 32.93, 34.35, 38.98, 36.95, 87.59 ms | 9.52, 11.03, 8.86, 10.41, 4.65 ms |

Why: `ChatMarkdown` rebuilt its render context from `text` on every delta, so no finished `TextSegment` ever held its `React.memo`; the context now depends only on stable inputs and the verification evidence is kept by value. A unit test counts renders of a finished block across deltas (3 before, 1 after). Not measured: real-browser frame time and the Electron harness; the new long-reply probes in `scripts/perf` had not landed.
## pr:sessionList reads PR URLs from the summaries, and a batch channel (2026-11-26)
Area: engine daemon
Result: improvement (the store read behind each call)
Conditions: Apple M1 Max, macOS 27.2, release `nekko-store` test build, machine busy with other builds (load average 43 while measuring), so read the ratio only. Synthetic chats in a temp data dir: 500 small chats and one large one (2,000 messages of 10 KB text and 20 screenshots, a 20.1 MB file). `crates/nekko-store/tests/summaries_timing.rs`, `time_pr_session_list_on_a_large_chat` (ignored by default); median of 9 calls.

| Metric | Before | After |
|---|---|---|
| Store read per `pr:sessionList` call, large chat | 21.29 ms (`get` of the whole chat, PR URLs collected from its transcript, then a list for the sub-agents' PRs) | 0.058 ms (`summary(id)`) |

The "before" list call is the kept-list `summaries()` of the store after the previous change, which is faster than the one `pr:sessionList` called when this was written (see the entry below: 5.077 ms per find at 500 chats, 50.908 ms at 2,000), so the real before is higher than 21.29 ms.

Why: `pr:sessionList` read, parsed and restored the pictures of the whole chat on every PR poll and prefetch only to collect PR URLs the summaries already hold (rolled up from sub-agent chats). It now reads them from `SessionStore::summary(id)`, and `pr:sessionListMany` answers for up to 64 chats in one call, which the board's PR prefetch and the cards' shared 20 s poll use. Source: this PR.

Unmeasured: the call's end-to-end time over IPC with `gh` or the GitHub API in it (the PR state itself is cached per URL by the daemon as before), and the request count per minute with many cards on screen, before and after.

## Chat listings keep the file list and stop writing running chats (2026-11-26)
Area: engine daemon
Result: improvement (warm listing, one chat's summary, a listing while a chat runs)
Conditions: Apple M1 Max (10 cores), macOS 27.2, release `nekko-store` test build; the machine was busy with other builds (load average 128 to 144 while measuring), so absolute numbers are noisy and only the before/after ratio within one run is meaningful. Synthetic chats (two messages, one 100 KB text reply each) in a temp data dir, never the real one; `crates/nekko-store/tests/summaries_timing.rs` (ignored by default), "before" is the same test on main 1749c1ecc with `summaries()` plus a find where the new test calls `summary(id)`. Warm = median of 15 calls in one process after the first. "Running" = a chat held with a new transcript before every call, as a turn's checkpoint does.

| Metric | Before | After |
|---|---|---|
| 500 chats, cold `summaries()` | 887.5 ms | 498.1 ms |
| 500 chats, warm `summaries()`, nothing running | 3.49 ms | 1.66 ms |
| 500 chats, warm `summaries()`, one running chat | 4.28 ms | 1.89 ms |
| 500 chats, one chat's summary (`pr:sessionList` lookup) | 5.077 ms per call (`summaries()` plus find, 100 calls) | 0.132 ms per call (`summary(id)`, 100 calls) |
| 2,000 chats, cold `summaries()` | 3442.2 ms | 956.2 ms |
| 2,000 chats, warm `summaries()`, nothing running | 45.49 ms | 7.74 ms |
| 2,000 chats, warm `summaries()`, one running chat | 39.64 ms | 8.42 ms |
| 2,000 chats, one chat's summary | 50.908 ms per call | 0.553 ms per call |

An earlier run of the same test with 1 MB replies, under heavier load, gave the same direction (2,000 chats, running chat: 83.37 ms before, 18.20 ms after; one chat's summary 91.300 ms before, 1.622 ms after).

Why: `summaries()` no longer calls `flush_all()` (a running chat's summary is made from its memory, with the user's on-disk fields, and cached per hold), keeps the chat file list in memory (only chats this store wrote are read again, plus a full look every 30 s for outside changes) instead of one `stat` per chat per call, and `summary(id)` checks one file and rolls up the sub-agents' PRs from the kept list. Source: this PR.

Unmeasured: the real daemon under several running agents (event rate, disk writes saved by the 2 s save debounce now holding), a real chat folder with 1,000+ chats of mixed sizes, Windows.

## iPhone saved chats and chat lists stop encoding and writing on the main thread (#3386, 2026-11-26)
Area: renderer
Result: improvement (main-thread time per save); not profiled in the running app
Conditions: Apple M1 Max, macOS 27.2.1, Xcode 27.2, `swift test` (debug build on a macOS host, not an iPhone or the simulator), other builds running on the same machine so timings drift between runs. `XCTClockMetric`, 5 iterations. Synthetic chat of 300 messages of 2,000 characters (about 600 KB), the shape `SavedTranscripts` caps at 1 MB. Tests: `SavedTranscriptsTests.testMeasureEncodeAndHashOfASave`, `testMeasureMainThreadCostOfASave`, `testMeasureMainThreadCostOfAnUnchangedSave`.

| Metric | Before | After |
|---|---|---|
| Main thread, 5 saves of a changed chat (before: encode and hash only, not counting the file write) | 0.475553-0.630217 s (values 0.519456, 0.630217, 0.529841, 0.502801, 0.475553 s) | 0.000058-0.000099 s (values 0.000058, 0.000094, 0.000099, 0.000091, 0.000074 s) |
| Main thread, 10 saves of the same unchanged chat | the same full encode and hash each time (not measured separately) | 0.000131-0.000464 s (values 0.000169, 0.000191, 0.000464, 0.000131, 0.000209 s) |
| Writes for 12 saves of one chat in a burst | 12 chat files and 12 index files (one per save; by construction) | 1 chat file and 1 index (`testABurstOfSavesIsOneWrite`) |

Why: `ChatModel.reload` saved the whole session on the main thread after every read: serialise (up to twice), FNV-hash byte by byte, write the file and the index. Now an unchanged chat only moves in the recent list, and a changed one is queued, then encoded, hashed and written on a background queue, newest copy per chat; the chat list files (`saveList` after each summaries read) coalesce the same way. The encode and hash still cost the same, on another thread. Not measured: file write time on an iPhone, hitches in a long chat on a device. Source: #3386.

## Plum and Indigo window glow steps instead of fading every frame (#3136, 2026-11-20)
Area: GPU/memory
Result: improvement expected; after number pending (measured once merged, see below)
Conditions: Apple M1 Max (32-core GPU), macOS 27.2, built-in 3456x2234 ProMotion display; dev build (`npm run dev`), app in front and idle with no empty chat open (so no pixel wave). GPU share of Nekko Agent's GPU process from the driver's per-client `accumulatedGPUTime` (`ioreg -c IOAccelerator`), sampled every 2 s.

| Metric | x-plum-dark, smooth fade | terminal theme (no glow) |
|---|---|---|
| GPU process, share of the GPU | 13.2-20.0% (steady ~15% over 90 s) | 0.7-5.2% (two 10-13% samples while the theme repainted) |

Why: the selected window's glow (`agent-window-colour`, 24 s each way, forever) changed opacity on every display frame, so the window was recomposited at up to 120 Hz while the app was in front; `steps(48)` changes it about twice a second, in steps under 2% opacity. The after number on x-plum-dark with the stepped glow is still to be measured on the same machine once this lands. Source: #3136.

## Stopping a chat reads cached summaries, not every chat file (#3120, 2026-11-20)
Area: engine daemon
Result: improvement (warm); regression on a cold cache
Conditions: Windows 11 Pro, AMD Ryzen 9 9950X3D (32 logical cores); release `nekko-store` test build; a scratch test (not committed) wrote synthetic chats with one 1 MB text reply each to a temp data dir and timed the old lookup (`SessionStore::list_meta`) and the new one (`SessionStore::summaries`) three rounds in a row, in one process, so the OS file cache was warm after round 0.

| Metric | Before (`list_meta`) | After (`summaries`) |
|---|---|---|
| 500 chats, round 0 | 229.7 ms | 1.480 s (cold summary cache) |
| 500 chats, rounds 1-2 | 199.3 ms, 201.4 ms | 23.2 ms, 22.8 ms |
| 2000 chats, round 0 | 1.004 s | 5.591 s (cold summary cache) |
| 2000 chats, rounds 1-2 | 1.023 s, 1.086 s | 119.1 ms, 118.0 ms |

Why: `chat:abort` looked for sub-agent chats by reading and parsing every chat file on each stop, and Archive stops twice. The summaries cache re-reads only changed files, and the chat list fills it when the app starts, so a stop normally takes the warm path; the first stop before any listing pays the cold cost once. Not measured: the felt time of Close or Archive in the running app, or Philip's real chat folder. Source: #3120.

## Worktree list reads worktrees in parallel (#3080, 2026-11-20)
Area: engine daemon
Result: improvement
Conditions: Windows 11 Pro, 32 logical cores; debug `nekkod` test build; the ignored test `list_timing_on_real_repositories` running the Settings > Git management listing over eight real, busy repositories (98 linked worktrees, 76 of them in one repository), read-only (`git worktree list`, `git status` with `GIT_OPTIONAL_LOCKS=0`, `git rev-list --count`), warm file cache, no chat owners; two runs each, alternating, same build.

| Metric | 1 thread (one worktree at a time, as before) | 8 threads |
|---|---|---|
| Listing time, 98 worktrees | 15.42 s, 14.34 s | 4.15 s, 4.91 s |

Why: the listing now covers every linked worktree, not only the chat-made ones, and each costs a `git status` and a `git rev-list`; those now run on up to 8 threads. A separate run at 4, 8 and 16 threads gave 5.15 s, 4.39 s / 4.42 s and 3.98 s / 4.62 s, so 8 was kept: past it the disk, not the thread count, sets the pace. Before this change the list showed only the one chat-made worktree on this machine, so there is no like-for-like "old list" time. Manual Remove now reads only the one worktree it removes, and the hourly sweep reads only chat-made ones. Source: #3080 (issue #3078).

## Quitting shuts down agents' simulators (#3001, 2026-11-19)
Area: engine daemon
Result: regression (quit time, only while an agent's simulator is booted)
Conditions: Apple M1 Max, macOS 27.2; debug `nekkod` started with `--config-stdin`, a scratch data dir and no engine, stopped by closing stdin 2 s after ready; time from closing stdin to exit. One simulator the user booted was running in every run. Same build for both rows.

| Metric | No agent simulator booted | One agent simulator booted |
|---|---|---|
| Daemon quit time | 1.01 s, 0.92 s | 3.9 s (1 run) |

Why: the daemon now runs `simctl shutdown` for each simulator an agent used before it exits, capped at 4 s; with none to stop it adds nothing beyond one `ps`. Not measured: a release build, an Android emulator, several devices at once (they stop in parallel). Source: #3001.

## Design canvas paints a drag without re-rendering (#2756, 2026-11-14)
Area: renderer
Result: improvement (main-thread work); no effect on frame pacing in this harness
Conditions: Apple M1 Max, macOS 27.2; the hidden, off-screen `design-canvas-sandbox.cjs` journey (Electron, offscreen rendering at 60 fps) with its 2880-wide, seven-frame `checkout-design-v3.html` (a CSS spinner and a `requestAnimationFrame` counter running) fitted on the canvas; 120 CDP mouse moves on the space around the design, 4 ms apart; Chrome's `Performance.getMetrics` deltas over the drag and the app's own `requestAnimationFrame` gaps. Three alternating runs each: before is `main` at afd98dd4c, after is this branch, same journey script and fixture.

| Metric | Before (3 runs) | After (3 runs) |
|---|---|---|
| Script time during the drag | 114.5, 114.5, 110.6 ms | 22.5, 24.0, 20.9 ms |
| All main-thread task time during the drag | 210.8, 212.6, 204.3 ms | 127.5, 142.5, 117.5 ms |
| Style recalculations | 122, 122, 122 | 122, 122, 122 |
| Layouts | 0, 0, 0 | 0, 0, 0 |
| Frames painted, median / p95 / max gap | 132-133, 16.7 / 16.8 / 16.8 ms | 132, 16.7 / 16.8 / 16.8 ms |

Why: a drag, a scroll or a pinch used to set React state on every pointer event, re-rendering the canvas each time; now it writes the transform straight onto the frame once per animation frame and settles into state 120 ms after the gesture pauses. The frame gaps did not move because this fast machine and hidden 60 fps window drop no frames either way; the saved script time is what slower machines and busier designs would feel. Not measured: a real trackpad, a visible window, a slower machine. Source: the #2756 PR.
## Library document/image thumbnail cache (#2747, 2026-11-14)
Area: renderer / memory. Result: improvement in synthetic thumbnail payload size and repeated-read behavior; end-to-end latency unmeasured.
Conditions: macOS, Electron 45, hidden full-App fixture at 1440x900, one synthetic seven-file Library (three text documents, one refused document, one PDF and two images), one successful final journey. Network disabled, isolated profile. This is not a production workload or a frame-time benchmark.

| Metric | Source / cold | Cached / warm |
|---|---|---|
| Solid-color 1600x900 raster data URL, UTF-16 characters | 41,962 (original PNG) | 1,335 (640x360 WebP thumbnail) |
| Supported document reads per file | 1 at first thumbnail load | 0 additional reads during layout switches and return visit |
| Image reads per file | 1 | 0 additional reads during image layout switches |

The SVG fixture becomes a 640x480 WebP data URL of 1,511 characters. File opening deliberately performs a separate source read; changing the chat revision causes a new thumbnail read, and refused reads can retry after five seconds. Successful entries expire after 60 seconds on the next request. The LRU holds at most 80 results / 8 MiB of encoded strings and runs three read/decode jobs at once; these are configured bounds, not measured process-heap reductions. Documents become bounded first-page inert SVG images without per-document iframes. HTML keeps its existing live-frame lifecycle. Real photos may compress differently. Not measured: packaged startup, time to first preview, full-app memory/GPU use or disk-cache performance (the cache is renderer-local, not persisted).

Source: `apps/desktop/scripts/library-thumbnails-sandbox.cjs`, final journey report and screenshots in the associated PR; issue [#2747](https://github.com/nekko-labs/nekko-agent/issues/2747). Early verification attempts exposed fixture interference from chat image cards, an incomplete Settings bridge and fixed-delay overlapping transitions; the final fixture uses the neutral Automations view, an explicit empty workflow response and waits for transition completion. These failed fixture runs are not product performance measurements.

## Chat pictures beside the chat, held turn saves (2026-11-09)
Area: engine daemon
Result: improvement
Conditions: the maintainer's real data folder, 663 readable chat files, Windows 11; sizes computed by re-serializing each file in memory with the new rule (image data URLs of 4 KB or more replaced by a 77-character reference), compared with the file as it was on disk (pretty-printed, pictures inline). No files were changed.

| Metric | Before | After |
|---|---|---|
| All chat files | 466.6 MB | 297.3 MB (-36.3%) |
| Largest chat, bytes per save | 13.80 MB | 3.68 MB |
| Third-largest chat, bytes per save | 10.43 MB | 1.93 MB |
| Compact JSON alone | 469.7 MB | 453.4 MB (-3.5%) |

What fills the files (same data, compact): tool output text 48.4%, tool screenshots 27.9%, tool-call arguments 7.6%, user and generated images 6.8%. A picture is now written once to `sessions/blobs` and never again on later saves; a chat's text-heavy saves are unchanged (the second-largest chat, 12.30 to 12.23 MB, is almost all tool output). Not measured: write volume per minute with several running chats, where the held saves (step and tool-result checkpoints written at most every 2 s) should cut the number of saves as well as their size. Why: [decision 0072](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0072-chat-pictures-beside-the-chat-and-held-turn-saves.md).

## Perf setup selects the shipped Single agent View (#2200, 2026-11-08)

Area: perf harness. Result: measurement fix, not a production renderer optimization.
Conditions: Windows, Node 24.1.0, headless Chrome 153.0.8010.12, 1440x1000, fresh synthetic profiles and the unchanged renderer at `6e54fe6ed`. Full workload: 1,000 + 12x400-message chats, 150 composer samples, 100 terminal samples when available, 40 warm switches, three cold cycles, six seconds of streaming, five memory laps; one attempt with `--no-gpu` (memory still uses SwiftShader). The same existing dev daemon is used in both runs (SHA256 `27b38fcabc57a07277cd93dafb79de9699f9861d32c9a047b9a9499be35ce1a1`); its source revision was not independently established and this is not a fresh Rust-build verification.

The old setup's read-only diagnostic reports `layout: grid` and zero legacy `Focused` controls on every `openChat`: the missing button silently did nothing. The repair uses the shared View-menu helper, verifies the checked Single agent radio and `data-wall-layout="focus"`, and requires menu dismissal before selecting the chat. Only unmeasured setup changes; measured switching, transcript settling, timeouts, seed data, sample counts and budgets are unchanged. An initial diagnostic command malformed its own logging expression and failed before measurement; it was corrected, not counted as a baseline product failure.

The full local baseline completed with exit 1; the fixed run at `543ae93171d8f88a866b3af289af814e0e61ce2b` completed with exit 0 and every setup verified focus. These are single sequential runs, not a matched causal speedup experiment:

| Metric | Before: silent Grid setup | After: verified Single agent setup |
|---|---|---|
| Composer p95, n=150 | 12.6 ms | 6.6 ms |
| Streaming frame work p95 | 6.8 ms, n=361 | 4.0 ms, n=360 |
| Warm switch p95, n=40 | 10.6 ms | 9.2 ms |
| Cold frame p95, n=33 | 100.4 ms (fails unchanged 48 ms gate) | 17.1 ms |
| Cold newest-history p95, n=33 | 100.4 ms | 35.1 ms |
| Grid compositor tiles, six working windows | 134.92 MB | 161.75 MB |
| Heap growth per lap | 0.13 MB | 0.12 MB |
| DOM nodes / listeners retained per lap | 0 / 0 | 0 / 0 |

All six memory rows passed in both runs. Terminal was skipped in both because no terminal pane opened. Local reports/logs are retained in the task worktree's `.shots/2200-baseline-ready`, `.shots/2200-fixed`, `baseline-ready.log` and `fixed.log`.

Hosted [CI 42430898265](https://github.com/nekko-labs/nekko-agent/actions/runs/42430898265), [perf job 128579380489](https://github.com/nekko-labs/nekko-agent/actions/runs/42430898265/job/128579380489), passed with a fresh release daemon: Linux, AMD EPYC 9V74 (4 threads), Chrome 156.0.8078.79, same full workload and no GPU. Composer p95 9.2 ms (n=150), streaming 7.3 ms (n=322), warm 16.7 ms (n=40), cold frame 30.7 ms (n=33), cold history 43.7 ms (n=33); terminal skipped. All six memory rows passed: six working windows, 143.36 MB tiles, 0.10 MB heap growth per lap, zero node/listener growth. The initial attempt passed; no failed-budget matched rerun was needed. Build, loopback integration tests and required gate passed. Hosted figures are separate validation, not comparable to the Windows baseline as a time series.

Why: this corrects the measured layout rather than making the renderer faster; grid-versus-focus numbers must not be presented as an application speedup. Production renderer, measured-switch logic, workload and budgets are unchanged. No cause is claimed for the older newest-message failure, and #1998 (cold-switch remount optimization) and #1865 (browser startup) remain separate. No native macOS/Linux interactive journey or fresh local Rust build is claimed. Source: [PR #2206](https://github.com/nekko-labs/nekko-agent/pull/2206), linked CI and retained local reports.

## Flat agent plan (#2013, 2026-11-06)

Area: renderer. Result: an older cold-frame differential did not reproduce in two additional matched pairs; no speedup or zero-effect claim.
Conditions: all comparisons use Linux 4-thread runners, Chrome/156.0.8078.79, 1440x1000, the full latency workload (1000 + 12x400-message chats), 33 cold switches per phase, one unprofiled attempt in base/head/head/base order. Do not compare different CPUs as a speedup time series.

| Comparison | Runner | Base first / last p95 | Head first / second p95 |
|---|---|---|---|
| Original CI attempt 1 | AMD EPYC 7763 | 35.6 / 38.8 ms | 41.5 / 38.1 ms |
| Original CI attempt 2 | AMD EPYC 9V74 | 33.9 / 32.9 ms | 35.8 / 37.2 ms |
| Additional exact-current pairs | AMD EPYC 7763 | 38.9 / 40.2 ms | 38.3 / 39.9 ms |

Original [CI 42223817760](https://github.com/nekko-labs/nekko-agent/actions/runs/42223817760) measured unchanged base `b05c1d5567af38cd9c76b690b5cc7c7d5560eb11` against synthetic merge `e37af938958756a2b1fc769705227b17c5efd690`, containing feature head `5ffd683ae48cf238c9d7e3c104f5349355326b25`. Attempt 1 reproduced the former 33 ms baseline failure. The single permitted retry showed both head controls slower than both base controls, requiring further matched measurements rather than another blind retry. Original attempt-1 full-contract cold-frame p95 samples were 42.6 / 40.7 / 42.4 ms, n=33 each; other measured timing/memory rows passed and terminal latency was skipped.

[Additional diagnostic 42232720879](https://github.com/nekko-labs/nekko-agent/actions/runs/42232720879) measured exact base `0c80faed99a2978e0f30bbb30ddc0f3b6db52b8c` and refreshed feature head `28701069386a3cdabff25fd2372c54cf45e22082`. Harness and daemon sources were identical, and every phase used one release daemon (SHA256 `1dac40c3ffce48c39233c4c92f4949683b234a6918562ad9ab814234372b6b1a`), Node 22.23.4, no GPU. Raw nearest-rank p95s and revisions were checked. The head slowdown does not reproduce in either additional pair. Separate timeline-instrumented base/head cold-frame p95 was 43.3 / 41.6 ms; both cold-switch traces were parsed with Layout/Paint events. Trace overhead means those values are not equivalent to the unprofiled controls, and event counts do not establish per-click causality. Artifact 13510119925 ZIP SHA256 was verified as `fec19f422b25ac48ddd940d85d35345558381de97117af3598d95d9435878da8`.

Why: #2013 removes presentation-only plan phase/group wrappers while retaining per-step details. Its refreshed feature patch has the same stable patch ID as the tested original; normal current-head [CI 42232970013](https://github.com/nekko-labs/nekko-agent/actions/runs/42232970013) passed build, perf, integration tests and gate. The differential hold was cleared after inspecting the additional pairs, not merely because the separately approved #1999 recalibrated the gate to 48 ms. Neither the 8.3 ms product target nor the actual remount cost improved here; optimization remains #1998. The original runner-specific differential is not causally explained. Source: [original baseline evidence](https://github.com/nekko-labs/nekko-agent/issues/712#issuecomment-6686247689), [additional measurements](https://github.com/nekko-labs/nekko-agent/issues/712#issuecomment-6687599109), [landed PR #2013](https://github.com/nekko-labs/nekko-agent/pull/2013). This entry was added in the documentation-only #2028 follow-up because it was omitted before feature landing. Temporary diagnostic refs must never merge.

## Cold-switch frame gate recalibrated on the six-zone board, 33 to 48 ms (#712, 2026-11-06)

Area: perf harness. Result: measurement fix (gate recalibration); product target unchanged.
Approval: Philip explicitly approved the separate 33 to 48 ms recalibration on 2026-11-06. This supersedes the earlier instruction to keep 33 ms for #712, not the 8.3 ms product target or the remount optimization in #1998.
Conditions: the `perf` job logs of 778 CI reports from 2026-11-03 04:04 to 2026-11-06 10:30 UTC (pull request, merge-queue, scheduled and dispatched runs; mostly PRs that do not touch the renderer), all after #1521 moved the harness onto the six-zone board. GitHub Linux runners, 4 threads, Chrome 156, 33 cold switches per attempt, up to three attempts per report.

| Best-of-three cold first-frame p95 | Value |
|---|---|
| Median | 36.9 ms |
| p90 / p95 / p99 | 42.8 / 44.0 / 46.9 ms |
| Max | 51.2 ms (AMD EPYC 7763, run 41750085139) |
| Reports over 33 / 44 / 48 ms | 512 / 38 / 2 of 778 |
| First attempts over 48 ms (a second attempt needed) | 34 of 778 |

By runner, median best-of-three p95 / max: AMD EPYC 7763 40.2 / 51.2 ms (326 reports), AMD EPYC 9V74 33.0 / 45.6 (165), AMD EPYC 9V45 31.0 / 37.3 (152), Xeon Platinum 8370C 43.4 / 47.4 (38), Xeon 6975P-C 31.4 / 33.0 (30), Xeon 6973P-C 33.7 / 36.4 (11), CPU not printed 36.3 / 43.3 (56).

Why: the 33 ms gate was set on 2026-10-17 on the board the app converted to two zones; the step to the real six-zone board came from the harness (#1521; analysis in #1997), not from app code, and left unchanged `main` failing it in about two reports out of three. 48 ms sits about a third above the median, the sensitivity the 2026-10-17 calibration chose, rather than that calibration's max-plus-10% (56 ms), which would have followed the single 51.2 ms outlier. The figures include PRs, so a real regression among them would make the gate looser, not tighter. The remount that costs the extra time is a real product cost, tracked in #1998; lower the gate again when that lands. Source: #712, #1998, CI job logs in that window.
## Cold-switch step of 2026-11-03: the harness, not the app (#712, 2026-11-06)

Area: perf harness. Result: measurement change; no app regression found in the window.
Conditions: CI figures are the `perf` job logs of scheduled and merge-queue runs whose head is a `main` first-parent commit, grouped by runner CPU (4 threads, Linux, Chrome 156). Local figures: Apple M5 Max, macOS, Google Chrome, `--only latency --attempts 1 --no-gpu --report-only`, one release `nekkod` built at `13338095` for every run, harness and app chosen with `--app`, 33 cold switches per run.

The step on `main` falls between `9a8bed34` (#1573) and `13338095` (#1617). Cold first-frame p50 / first-attempt p95 on the same CPU class:

| Runner | Before (2026-11-02 up to `9a8bed34`) | After (`13338095` to 2026-11-05) |
|---|---|---|
| AMD EPYC 9V45 | 15.1-18.1 / 17.2-23.1 ms (7 commits) | 22.2-26.7 / 27.0-37.3 ms (24 commits) |
| AMD EPYC 9V74 | 16.6-22.6 / 19.2-28.2 ms (9 commits) | 23.4-28.3 / 29.2-36.4 ms (22 commits) |

Local 2x2, harness of `9a8bed34` or `13338095` against the app of either, alternated (order old/old, new/old, old/new, new/new, then reversed):

| Harness | App | Cold first-frame p50 / p95 (two runs) |
|---|---|---|
| `9a8bed34` | `9a8bed34` | 8.7 / 10.0, 6.8 / 10.1 ms |
| `9a8bed34` | `13338095` | 9.3 / 10.6, 6.8 / 9.1 ms |
| `13338095` | `9a8bed34` | 12.1 / 15.5, 9.6 / 12.3 ms |
| `13338095` | `13338095` | 12.0 / 14.8, 12.5 / 15.3 ms |

The harness of #1521 alone (`e0539806`) on app `13338095`: 9.7 / 14.7 and 9.8 / 15.0 ms, alternated with `13338095`'s harness at 9.7 / 12.2 and 10.8 / 14.6 ms.

Why: #1521 seeds the six-zone board the app really shows (before it, the app converted the harness's board to two zones with everything else minimized). Since then a cold switch opens a chat that is not on the board into the active zone of a board with six live chats, a remount #1538 already listed as a real product cost (about 31 ms against 13 ms at 60 Hz). The 33 ms gate was calibrated on 2026-10-17 on the old board. The app's own code in the window moved the figure by less than run-to-run noise. Whether to recalibrate the gate on the new board or to make that remount cheaper is a product decision, not taken here. Source: #712, #1521, #1538, CI logs of the scheduled `main` runs 41554315816 and 41693364528 and the queue runs on those commits.

## Dynamic pane search routing (#1854, 2026-11-05)

Area: renderer. Result: matched baseline failure reproduced; no performance improvement or zero-effect claim.
Conditions: same Linux runner, Intel Xeon Platinum 8573C (4 threads, 16 GB), Chrome/156.0.8078.79, Node22.23.4, 1440x1000, full latency workload, 33 cold switches per run. Exact base `9f9cffb607014608c14faf80b680a84c85fb70d4`, queue head `98a5cc2d5bb6fbac681aba7f81454bacf951a458`; order base/head/head/base. Clean snapshots and identical performance harness/daemon sources verified; separately built release daemons share SHA256 `a139292055626875d1a744439ca60854d62e37fc5a2ef9d8303764d32ddbad93`.

| Metric | Base first / last | Head first / second |
|---|---|---|
| Cold-chat first-frame p95 | 40.4 / 38.3 ms | 38.8 / 36.1 ms |
| Cold-chat first-frame p50 | 29.0 / 29.0 ms | 29.7 / 29.9 ms |

Both unchanged-base runs and both head runs fail the unchanged 33 ms gate. Raw nearest-rank percentiles were recomputed from the reports. This proves baseline failure on this runner, not a causal speedup or absence of influence from the routing change. The original protected queue [42033611344](https://github.com/nekko-labs/nekko-agent/actions/runs/42033611344) failed only cold first-frame paint at 36.3 / 37.6 / 34.3 ms p95 on the same CPU/browser class; build, integration tests, CodeQL and all other measured latency/memory rows passed, terminal typing skipped. Earlier cumulative [42031593338](https://github.com/nekko-labs/nekko-agent/actions/runs/42031593338) failed at 34.5 / 33.7 / 34.3 ms on Xeon 6973P-C, not a matched causal comparison.

Separate timeline-instrumented base/head runs measured 38.4 / 39.2 ms p95 (p50 31.6 / 31.3 ms). Inspected cold traces contain 176562 / 171446 events; nested renderer-main totals for style UpdateLayoutTree 481.215 / 442.285 ms, Layout 200.154 / 194.624 ms, Paint 502.808 / 469.747 ms and Layerize 1604.836 / 1502.413 ms are whole-phase observations, not per-click causal attribution. Profiling overhead means this pair is not equivalent to the unprofiled controls. Earlier automatic streaming-only profiles do not measure cold-chat latency.

Source: [exact matched reports, provenance and timelines](https://github.com/nekko-labs/nekko-agent/actions/runs/42035974208), [PR #1854](https://github.com/nekko-labs/nekko-agent/pull/1854), baseline [#712](https://github.com/nekko-labs/nekko-agent/issues/712). The diagnostic workflow completed, but all six measurements missed the budget; workflow success is not a passed product gate. No budget change. The temporary diagnostic workflow must never merge.
## Phone re-pair and computer names (#1781, 2026-11-05)

Area: renderer / perf harness. Result: baseline failure reproduced; no optimization or zero-effect claim.
Conditions: same Linux runner, AMD EPYC 9V45 (4 threads), Chrome/156.0.8078.79, Node22.23.4, 1440x1000, scripted local model, 33 cold switches per run, unchanged latency harness and budgets. Order base/head/head/base. Exact queue parent `1cbfcd50186fcaec877d26aaca9ab101f04a0687`, failed combined head `b14c9d41c0f39680440771cb3d0572d77ccc014b` (product head `928b1635`). Both source snapshots clean. Each release daemon built from its own snapshot, both SHA256 `5c6a3d32d7f84f50a846d2b0feaf419e72c9d49a8077f7376669547bb5985e18`.

| Metric | Base first / last | Head first / second |
|---|---|---|
| Cold-chat first-paint p95 | 39.0 / 35.0 ms | 38.7 / 31.6 ms |
| Cold-chat first-paint p50 | 30.3 / 26.2 ms | 29.7 / 24.6 ms |

Both unchanged-base runs failed the 33 ms gate. The first head also failed and the second passed; these two matched pairs show no consistent head regression, not proof of zero effect or a performance improvement. All 33 actual cold samples per run, revisions, clean statuses and binary hashes were inspected. Earlier combined queue runs missed the same metric: [41969707092](https://github.com/nekko-labs/nekko-agent/actions/runs/41969707092) on EPYC7763/Chrome156.0.8078.47, p95 attempts45.0/45.5/43.7ms; [41970739734](https://github.com/nekko-labs/nekko-agent/actions/runs/41970739734) on EPYC9V74/Chrome156.0.8078.79, attempts34.7/38.3/35.3ms. Other measured speed/memory rows and build/integration/analysis passed. Different-runner numbers are not a speedup time series. Automatic streaming-only profiles skipped the failing cold metric and were not baseline proof.

Separate timeline-instrumented pair: base/head cold p95 **34.5 / 34.2 ms**, p50 **27.3 / 27.4 ms**, 33 samples each. Inspected cold-switch trace files (203811/224842 events). Renderer-main whole-phase nested totals, base/head: UpdateLayoutTree **646.228 / 614.891 ms**, Layout **153.080 / 157.301 ms**, Paint **1963.557 / 2083.449 ms**, Layerize **1233.972 / 1328.307 ms**. Profiling overhead and overlapping nested events preclude per-interaction causal attribution; no trace-based speed win is claimed.

Source: [matched reports, samples, provenance and latency traces](https://github.com/nekko-labs/nekko-agent/actions/runs/41972417341), baseline tracker [#712](https://github.com/nekko-labs/nekko-agent/issues/712). Product behavior and budgets unchanged. Later queue attempts on other runners also failed only cold first-paint.
## Incoming questions preserve typing focus (#1814, 2026-11-05)

Area: renderer. Result: baseline cold-paint failure reproduced; no performance improvement claimed and no budgets changed.
Conditions: exact queue parent `2475c3b3e50f27a33c0271e417b587cfae522651` and head `8f7b413ea66e22f42f23c544676774656f456eaf`, same AMD EPYC 9V74 Linux runner (4 threads, 16 GB), Chrome/156.0.8078.79, Node 22, 1440x1000, scripted 300 tok/s provider, 1000 + 12x400-message chats, 33 cold switches per measurement. Full latency order base/head/head/base, one attempt each, without profiling. Tracked snapshots clean; perf harness, crates and Cargo.lock identical. Independently built release daemons had the same SHA-256 `65b34418bb1079c19a303e689afaf9c40cb60825441284503c96292cab46089d`.

| Metric | Base first / last | Head first / second |
|---|---|---|
| Cold first-frame p95 | 39.0 / 35.2 ms | 34.2 / 34.1 ms |
| Cold first-frame p50 | 26.9 / 27.0 ms | 25.3 / 27.1 ms |

All four fail the unchanged 33 ms gate. This establishes an exact-parent baseline failure on this runner, not zero impact or a speedup. The original queue on Intel Xeon 6973P-C (same browser, Linux 4 threads) measured 34.6 / 33.9 / 33.8 ms; all other measured speed/memory rows, build, integration tests and CodeQL passed. Do not treat the original frame-only automatic profiles as cold-switch evidence.

Separate timeline-instrumented base/head p95 was 39.9 / 41.3 ms. Inspected cold-switch traces contain 179441 / 162435 events; renderer-thread nested event totals: UpdateLayoutTree 701.503 / 692.301 ms, Layout 172.874 / 165.797 ms, Paint 2167.981 / 2058.461 ms. These whole-phase totals overlap and have instrumentation overhead; they are not per-click causal attribution. Raw source revisions, cleanliness, hashes, reports, samples and traces are in [matched diagnostic 41992014521](https://github.com/nekko-labs/nekko-agent/actions/runs/41992014521) and retained locally in `.shots/pr1814-archive`. The temporary diagnostic workflow must never merge. Baseline tracker: [#712](https://github.com/nekko-labs/nekko-agent/issues/712). Later queue attempts [42005371375](https://github.com/nekko-labs/nekko-agent/actions/runs/42005371375) and [42007380317](https://github.com/nekko-labs/nekko-agent/actions/runs/42007380317) failed only cold first-paint (p95 41.1 to 44.2 ms, EPYC 7763); build, integration tests, CodeQL and every other measured speed/memory row passed.
## Existing-chat static grain (#1904, 2026-11-06)

Area: renderer. Result: no regression reproduced in two matched latency pairs; original runner-specific cold-paint failure remains unexplained. No speedup or zero-effect claim.
Conditions: exact queue parent `50d6e93c6f26424870cf2ad0743c69a21d97094f`, head `fce171e745563042fa7c0bdc79363e719f179df6`; same Linux Intel Xeon 6973P-C runner (4 threads, 16 GB), Chrome 156.0.8078.79, Node 22.23.4, 1440x1000, scripted model, 33 cold switches per measurement. Clean snapshots, unchanged latency harness and independently built identical release daemon binaries (SHA256 `debfcc01554946e966330170e802054153e88d7d49a7f6d198243cabe4358e6b`). Order base/head/head/base, full latency workload, one attempt each.

| Metric | Base first / last | Head first / second |
|---|---|---|
| Cold-chat first-frame p95 | 31.4 / 32.6 ms | 28.4 / 31.9 ms |
| Cold-chat first-frame p50 | 23.7 / 22.9 ms | 23.4 / 25.2 ms |

All four full latency measurements passed their budgets, including the unchanged 33 ms cold-paint gate. Raw nearest-rank samples, snapshot identities, clean-tree assertions and daemon hashes were inspected. The original queue run on AMD EPYC 7763 (same Chrome, Linux 4 threads, 16 GB) failed only cold first-frame paint at p95 36.6 / 40.6 / 37.1 ms, 33 samples each. Other measured speed/memory rows and build/integration tests passed; terminal typing was skipped. Automatic streaming-only profiles did not measure the failing cold-switch metric. The Intel comparison does not reproduce a baseline failure or establish the cause on AMD; it supports one evidence-backed protected requeue, not repeated retries if the failure recurs. Related baseline investigation: [#712](https://github.com/nekko-labs/nekko-agent/issues/712).

Separate timeline-instrumented base/head cold-paint p95 was 31.0 / 32.8 ms. Inspected cold traces contain 195607 / 196657 events. Renderer-main whole-phase totals in ms: UpdateLayoutTree 384.870 / 394.106, Layout 167.313 / 167.238, Paint 420.876 / 418.657, Layerize 1310.728 / 1309.487. Nested events overlap; totals are not per-click causality or unprofiled gate measurements. Grain implementation and budgets were not changed during diagnosis.

Source: [matched reports, raw samples, provenance and cold-paint traces](https://github.com/nekko-labs/nekko-agent/actions/runs/42134801181), [original queue failure](https://github.com/nekko-labs/nekko-agent/actions/runs/42131946898). Raw artifacts retained locally under `.shots/chat-gradient-dither/`. Temporary `ci/1904-cold-paint` workflow is diagnostic only and must never merge.
## Inline PR lifecycle model queue diagnosis (#1820/#1821, 2026-11-05)

Area: renderer / shared projection. Result: unchanged-base cold-paint failure reproduced; no product optimization or zero-regression claim.
Conditions: exact queue parent `edcdeb9c7da0ef7d5e4f4cf1af26cc5f1fe91861` and model group `4920a6924fa21ad04600f5f0c3e4cacb532c21ce`, one AMD EPYC 9V45 Linux runner (4 threads, 16 GB), Chrome156.0.8078.79, Node22.23.4, 1440x1000, 33 cold switches per phase. Clean snapshots, identical perf harness/daemon sources and independently built release daemons with identical SHA256 `cded2594759104dad5a059fe91e7cb9a612b4f2959c9d72432bedabecfda54e6`.

| Unprofiled metric | Base first / last | Head first / second |
|---|---|---|
| Cold first-frame p95 | 30.7 / 37.2 ms | 30.2 / 31.7 ms |
| Cold first-frame p50 | 25.6 / 25.9 ms | 24.0 / 23.7 ms |

Order was base/head/head/base. Both head runs pass the unchanged 33 ms gate; only the second unprofiled base fails. This establishes a baseline failure in this comparison, not two unprofiled baseline failures, a measured speedup, or proof the feature has no effect. Separate timeline-instrumented base/head p95 was 38.9 / 36.2 ms, p50 31.0 / 31.8 ms; both fail, but profiling overhead prevents treating these as additional unprofiled controls. Cold-phase trace event counts were 207832 / 202330. Renderer-main nested totals (overlap, not per-click attribution): style 750.609 / 734.030 ms, Layout 185.460 / 183.592 ms, Paint 2010.819 / 2068.347 ms, Layerize 1347.518 / 1310.612 ms. No causal repair is inferred from whole-phase totals.

Original queue [42014517917](https://github.com/nekko-labs/nekko-agent/actions/runs/42014517917) on EPYC7763 / Chrome156.0.8078.79 failed cold p95 40.3 / 39.0 / 37.4 ms (33 samples each); other measured speed/memory budgets passed, terminal typing skipped. Its automatic unchanged-base profile measured streaming frames only, not cold latency. An already-started replacement [42016971870](https://github.com/nekko-labs/nekko-agent/actions/runs/42016971870), different parent `31c3505ce` and EPYC9V45 / Chrome156.0.8078.47, passed cold p95 31.3 ms / p50 22.3 ms (33 samples); its gate refused the subsequently held/draft PR as intended. Different-runner results are not a repair.

Source: [matched reports, raw samples, exact provenance and latency timelines](https://github.com/nekko-labs/nekko-agent/actions/runs/42017796367). Tracking: [#712](https://github.com/nekko-labs/nekko-agent/issues/712). No budget change.

## Follow-up slider and text toolbar (#1760, 2026-11-05)

Area: renderer. Result: baseline cold-paint gate failure reproduced; no performance win or zero-regression claim.
Conditions: same Linux runner, AMD EPYC 7763 (4 threads), Chrome/156.0.8078.79, Node 22.23.4, 1440x1000, scripted local model, 33 cold switches per run. Exact base `42b12519687867ac51608aec0b9bb5e6a44724e6`, queue snapshot `b5eb5a103700771b36be2ad31f224fea5ae3cc35`. Same unchanged latency harness and release daemon (SHA256 `9953ec90d7b3de254f47c4c2a69d1ef33b901668ff4da1dacf6e882254049d50`), clean source snapshots, fresh isolated profiles. Order base/head/head/base, one full unprofiled latency attempt per snapshot, not `--quick`.

| Metric | Base first / last | Head first / second |
|---|---|---|
| Cold-chat first-paint p95 | 40.0 / 45.3 ms | 44.9 / 42.8 ms |
| Cold-chat first-paint p50 | 30.6 / 33.5 ms | 33.7 / 32.7 ms |

Both unchanged-base runs fail the same 33 ms gate; both head p95s fall within the observed base range. This establishes a baseline failure on this runner, not proof that the UI change has zero effect. Original queue cold-paint p95 attempts were 41.8 / 40.3 / 40.1 ms; all other measured speed/memory rows passed. Automatic streaming-frame diagnostics did not measure the failing cold-paint metric.

Separate timeline-instrumented base/head runs measured cold-paint p95 48.4 / 46.6 ms. Renderer-main cold-switch phase totals (nested events overlap, not per-interaction causal attribution): RunTask 6551.263 / 6460.261 ms, UpdateLayoutTree 723.449 / 706.784 ms, Layout 187.409 / 185.191 ms, Paint 2174.534 / 2167.673 ms, Layerize 1209.540 / 1249.811 ms. Instrumentation has overhead; these are not gate measurements or a performance improvement. Both cold-switch traces and source provenance were inspected. Baseline repair remains tracked in [#712](https://github.com/nekko-labs/nekko-agent/issues/712); budgets and protections are unchanged. Two matched base failures support one evidence-backed requeue, not repeated retries if it recurs.

Source: [matched reports, samples, provenance and cold-switch timelines](https://github.com/nekko-labs/nekko-agent/actions/runs/41956243176), [original queue failure](https://github.com/nekko-labs/nekko-agent/actions/runs/41954035733). Diagnostic attempt 1 stopped before measurement due to a crates.io TLS EOF; one network retry produced the complete artifact. Temporary `ci/1760-cold-paint` workflow is diagnostic only and must never merge.

## Zone drag and composer actions (#1703, 2026-11-04)

Area: renderer. Result: regression under investigation; no budget changes.
Conditions: same Linux runner, AMD EPYC 9V45 (4 threads), Chrome/156.0.8078.47, 1440x1000, scripted local model, 33 cold switches per run, same release daemon and latency harness. Order base/head/head/base. Base `32d731ffe`, merge-group head `810950289` (PR head `e4ef92e59`).

| Metric | Base first / last | Head first / second |
|---|---|---|
| Cold-chat first-paint p95 | 31.9 / 31.9 ms | 34.6 / 33.3 ms |
| Cold-chat first-paint p50 | 25.9 / 25.1 ms | 28.7 / 28.6 ms |

The 33 ms gate passed on both base measurements and failed on both head measurements. This does not support a runner-noise exemption. Original queue run on AMD EPYC 7763 / same Chrome version missed all three attempts (44.3 / 42.7 / 40.2 ms p95); all other measured speed and memory metrics passed. Automatic frame-only diagnostics did not measure the failing metric. A separate Windows Ryzen 9950X3D / Chrome153 ordered pair measured base/head 36.0/71.7 ms p95, 33 samples each; it cannot establish Linux causality.

Source: [matched Linux reports and provenance](https://github.com/nekko-labs/nekko-agent/actions/runs/41777070231), [queue failure](https://github.com/nekko-labs/nekko-agent/actions/runs/41774611241).

Follow-up [matched measurements, latency timelines and composer ablation](https://github.com/nekko-labs/nekko-agent/actions/runs/41778374470) ran on EPYC 7763 (4 threads), same Chrome version, daemon, workload and 33 samples per phase. Unprofiled base/head/head/base p95 was **41.7 / 42.2 / 45.7 / 45.1 ms**; p50 was **32.5 / 31.5 / 32.4 / 33.0 ms**. Both unchanged-base runs failed the same 33 ms gate. Restoring only the base ChatPane on head measured **42.1 / 99.9 ms p95**, so that ablation did not remove the failure. These results establish a baseline failure on this runner, not that the earlier small head-only misses were imaginary.

Separate timeline-instrumented runs measured base/head p95 **40.9 / 47.7 ms**. Cold-switch phase event totals (nested events overlap): main-thread RunTask **6655.212 / 6653.737 ms**, style UpdateLayoutTree **657.081 / 723.850 ms**, Layout **167.854 / 188.410 ms**, Paint **2379.755 / 2364.222 ms**. Whole-phase totals are not per-interaction causal attribution and profiling has overhead. No product optimization or budget change is claimed. Baseline tracking: [#712](https://github.com/nekko-labs/nekko-agent/issues/712). Two matched baseline failures support one evidence-backed requeue; a recurring failure requires a distinct baseline repair, not repeated retries.

## Native browser migration baseline (#752, 2026-10-17)

Area: perf harness / browser driver. Result: regression in initial sequential driver comparison, not yet an alternated causal measurement.
Conditions: Windows x64, unchanged revision `4fc3cc5c`, Playwright 1.63.0, Electron 44.7.0 / Chromium 152.0.7977.130, isolated hidden synthetic fixture, 1100x760 outer DIP, 20 fresh-chat navigation samples and 20 existing-page inspect samples. Nearest-rank percentiles.

| Metric (ms) | Before | After |
|---|---|---|
| Fresh chat navigation p50 | 71.4239 | 93.61859999999979 |
| Fresh chat navigation p95 | 89.70190000000002 | 103.96899999999994 |
| Warm inspect p50 | 0.916899999999714 | 1.1934000000001106 |
| Warm inspect p95 | 1.1640999999999622 | 1.3894000000000233 |

Source: [raw samples and Electron process memory](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/playwright-baseline.json). Cold means new driver/renderer, not new Electron process or flushed caches. The [experimental native v2 candidate](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/native-candidate-v2.json) passed the smoke suite but measured higher latency in both workloads. These sequential batches are not a causal speedup/regression estimate; no performance win is claimed. Screenshot was 1359x873 device pixels at OS scaling, viewport height 698 DIP. Candidate must match these conditions; native-child memory is not included in Electron metrics and needs separate collection.

### Matched alternating driver benchmark (2026-10-17)

Raw [four batches and exact memory snapshots](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/matched-benchmark.json), order PW/native/PW/native, 20 cold + 20 warm per batch (40 samples per driver/workload), same common fixture bundle, Electron 44.7.0 / Chromium 152.0.7977.130, 1100x760 DIP outer and 1359x873 screenshots, light theme. Runtime native `7ff28b02`, harness-only explicit driver switch/memory probe. Nearest-rank percentiles:

| Metric | Playwright before | Native after | Result |
|---|---:|---:|---|
| Cold chat navigation p50 ms | 66.36300000000006 | 93.87869999999998 | Slower native |
| Cold chat navigation p95 ms | 74.38070000000016 | 102.51769999999999 | Slower native |
| Warm inspect p50 ms | 1.006199999999808 | 1.1442999999999302 | Slightly slower native |
| Warm inspect p95 ms | 1.4304999999999382 | 1.4756999999999607 | Near-null tail; no win |
| Total working set bytes, batch 1 | 513273856 | 471531520 | Lower native snapshot |
| Total working set bytes, batch 2 | 515989504 | 471937024 | Lower native snapshot |

Memory totals include all Electron process metrics plus the native child (14,360,576 / 14,323,712 working-set bytes, 4,759,552 / 4,718,592 private bytes), exclude the PowerShell measurement process, and are one snapshot per warm batch—not unique committed memory or a long-run distribution. The common fixture bundle includes the baseline helper for both; production native main excludes Playwright. Two alternating batches are not randomized per-sample causal evidence. Cold is fresh chat driver/renderer, not whole-app startup; warm sub-ms deltas can be scheduler noise. Both drivers passed the same expanded actions/security fixture; screenshots await parent actual-pixel inspection. This is a latency/memory trade-off, not an across-the-board speedup.

## Themes

Threads worth an article, with the entries that tell each story:

- **The speed contract.** Budgets written down (#214), enforced in CI (#217),
  then a month of fighting the warm-switch gate on shared runners: #302, #370,
  #389, #395, #399, #406, #438, ending with the discovery that part of the
  slowness was the harness itself (#460) and a decoration clock (#461).
- **Moving the engine into Rust (PF14).** Each move out of the TypeScript host
  into `nekkod` mostly erased the "host is busy" penalty (hundreds of ms to
  single digits) while sometimes costing a few ms when idle: #225, #235, #239,
  #442, #444, #451, #459, #468, #475.
- **GPU and energy.** Animations are not free: #405 (stepped animations, 52
  Energy Impact), #419 (a 70 MB layer for a spinner), #421 (a memory gate so it
  can't come back).
- **Local inference.** #152 (we were reporting half the real tok/s), #196, #218,
  #222.
- **Developer loop.** #342, #490, #503.
- **A faster helper is not automatically a faster frame.** #544's streaming
  investigation, #594's baseline failure, #595's bounded excerpt scan (~6x
  microbenchmark improvement and fewer CPU samples, but no whole-frame win),
  and #597's independent status fix. This is an article thread about finding
  real avoidable work without mistaking it for resolution of the user-facing
  performance problem.

## 2026-11

### #3400 Nekko Cloud API: push in a few statements (2026-11-26)
Area: engine daemon
Result: improvement (on in-process Postgres; the effect against Neon is not measured)
Conditions: Apple M1 Max, macOS, Node v26.8.1, the real server on a loopback port over in-memory PGlite (no network round trip per statement, so this understates the gain against Neon), pushes of 4 KB objects with fresh ids, 15 pushes per size per run, `dist/dev/load-probe.js --measure` built from 1749c1ecc (before) and from this branch (after), 3 runs each, alternated before/after; medians of the 15 per run

| Metric | Before | After |
|---|---|---|
| Push of 50 objects, median ms (runs 1, 2, 3) | 44, 56, 41 | 23, 24, 23 |
| Push of 200 objects, median ms (runs 1, 2, 3) | 222, 208, 154 | 76, 74, 74 |
| Push of 200 objects, max ms over 15 pushes (runs 1, 2, 3) | 422, 307, 170 | 82, 99, 100 |

Why: a push did a select, an optional history insert and an upsert per object (up to 600 statements for 200 objects) while holding the account's lock and a pooled connection; it now reads all stored revisions in one statement and writes small blobs many to a statement with `unnest` (blobs over 256 KB one by one, since an array parameter of blobs travels as hex text). Source: #3400, #3396 (reading the token no longer writes it), the API load probe from #3403.

### #3398 Nekko Cloud API: no extra copy of each blob on pull (2026-11-26)
Area: GPU/memory
Result: no effect (within the noise of this method)
Conditions: as in #3400, one pull page of 16 objects of 512 KB (8 MB stored, 10.67 MB of JSON on the wire), `--expose-gc`, peak RSS above a post-GC baseline sampled every 2 ms during the request, 5 pulls per run, 3 runs each, before (1749c1ecc) and after alternated; PGlite's own memory is in the process in both

| Metric | Before | After |
|---|---|---|
| Peak RSS above baseline per pull, MB, run 1 | 78.3, 54.6, 60.0, 37.4, 42.4 (median 54.6) | 61.4, 60.3, 37.6, 33.6, 33.5 (median 37.6) |
| Run 2 | 75.5, 54.5, 35.4, 37.3, 44.1 (median 44.1) | 85.0, 45.0, 37.1, 35.0, 35.4 (median 37.1) |
| Run 3 | 71.8, 49.3, 41.9, 45.8, 37.3 (median 45.8) | 93.5, 45.6, 38.6, 34.6, 51.5 (median 45.6) |

Why: `Buffer.from(r.blob).toString("base64url")` copied each stored blob first; it now encodes the stored buffer. Here the later pulls of each run read lower after (about 33 to 38 MB against 35 to 46 MB) but the first pull of every run, and a few later ones, are 60 to 93 MB in both, so the sampling cannot show the saving the copy's size (8 MB per page) predicts. The queue's 7x page factor is unchanged and should be re-measured on Fly first. Source: #3398.

### #3342 Nekko Cloud API: heap capped to the machine, big requests queued for memory (2026-11-26)
Area: engine daemon
Result: measurement fix
Conditions: production API on Fly `shared-cpu-1x` 256 MB (MemTotal 209.8 MB), Node v22.23.5, read over `fly ssh` on 2026-11-25; payload costs measured on an M-series MacBook Pro, Node v26.8.1, one run each, `--expose-gc`, peak RSS above a post-GC baseline sampled at every step

| Metric | Before | After |
|---|---|---|
| V8 heap limit on the 256 MB machine | 259 MB (Node default) | 104 MB (`start.sh`, 50%) |
| Node 22, `--max-old-space-size=104` alone | 152 MB heap limit | (not used: semi-space pinned) |
| Node RSS idle after a restart | 92 MB (91,944 kB) | 84 MB (83,632 kB), 2026-11-25 16:02 UTC |
| Peak RSS, one 24 MB push body | 62.7 MB | unchanged; queued |
| Peak RSS, one 8 MB push body | 27.7 MB | unchanged; queued |
| Peak RSS, one 8 MB pull page | 49.9 MB | unchanged; queued |
| Peak RSS, one 16 MB pull object | 94.4 MB | unchanged; runs alone |

Why: the machine was OOM-killed at 14:53:42 UTC on 2026-11-25 by a burst of pushes, then stalled for minutes twice by pulls of large pages that a client retried while the first was still running. The per-byte costs set the queue's estimates (3x a body, 7x a page, adding pg's receive buffer). Deployed 2026-11-25 16:01 UTC from 7cc6e9302; startup logged `memory: machine 210 MB, heap limit 104 MB (50%), request budget 98 MB`, and the Mac that had stalled the API twice finished its pull backlog with every request answered 200. Source: #3342, #3350.

### #2021 Light-theme alignment: baseline cold-paint failure (2026-11-06)
Area: renderer. Result: no regression demonstrated; unchanged base also fails.
Conditions: AMD EPYC 7763 (4 threads), Linux, Chrome/156.0.8078.79, 1440x1000; 33 cold switches per unprofiled attempt, base/head/head/base order on one runner.

| Metric | Before (base-1 / base-2) | After (head-1 / head-2) |
|---|---|---|
| Cold chat first frame p95, 33 ms gate | 40.0 / 41.9 ms | 39.6 / 39.6 ms |

Why: the light palette changes do not demonstrate a cold-switch regression in these matched runs; this does not establish a speedup or zero impact. Base `3a82ab9e19d9e3d25c9b5419ca801b37ce6dd7be` fails twice; synthetic PR merge `e1ce917179516a7ce49e319c2351dc070319a52d` is faster in both pairs. The original contract failed only cold first-frame paint (p95 attempts 38.0 / 39.8 / 42.3 ms); other measured budgets passed. Raw samples were recomputed and both cold-switch browser traces contain Layout and Paint events. Source: [CI run 42233008104](https://github.com/nekko-labs/nekko-agent/actions/runs/42233008104), `perf-report` artifact (matched reports and traced pair), baseline issue #712. No budget was changed and no causal claim is made from the traces alone.

### #1894 iPhone: pixel build-up before Face ID, about a second in all (2026-11-06)
Area: renderer
Result: improvement
Conditions: as #1833 (iPhone 17 Pro simulator, iOS 27.0, Xcode 27.2, Debug signed ad hoc, app lock on, simulated Face ID, 1/30 s frame reading); before is main after #1836. Two cold launches per build.

| Metric | Before | After |
|---|---|---|
| Face ID sheet gone to app fully on screen, fresh install | not detected (probe missed) | 0.47 s |
| Face ID sheet gone to app fully on screen, relaunch | 0.93 s | 0.50 s |

Why: the build-up is back but plays from the first frame, under the Face ID prompt, at a 0.28 s beat; after unlock only the 0.294 s zoom is left (was 0.525 s). Lock off, first drawn frame to app on screen is about 0.95 s (read off frames, not probed).

### #1862 Desktop reload: same wait, no wrong screens (2026-11-05)
Area: renderer
Result: no effect
Conditions: Windows 11, real renderer entry against a stub bridge in a hidden Electron window, warm reload, 3 runs each of `main` and the PR. Simulated delays: providers 10ms, model list 1500ms, transcript 150ms, 1,500-message chat. Reduced-motion path. Times are from the new page's first script.

| Metric | Before | After |
|---|---|---|
| Overlay gone | 589, 652, 427ms | 604, 650, 647ms |
| Chat on screen | 323, 368, 361ms | 320, 447, 367ms |
| Samples showing a wrong screen | 7, 6, 7 | 0, 0, 0 |

Why: the overlay now waits for the provider list and transcripts, but not the model list, a live provider call once its catalog is 5 minutes old. An earlier version of the PR did wait for it and took 1943ms in one run with the same delays. Source: this PR.

### #1833 iPhone: cat from the first frame, straight to the zoom after Face ID (2026-11-05)
Area: renderer
Result: improvement
Conditions: iPhone 17 Pro simulator, iOS 27.0, Xcode 27.2, Debug build signed ad hoc, app lock on, simulated Face ID match. Screen recordings via `simctl io recordVideo`, read frame by frame at 1/30 s: from the last frame showing the Face ID sheet to the first frame with no lavender left on screen. Two cold launches per build (fresh install, then relaunch without reinstall).

| Metric | Before | After |
|---|---|---|
| Face ID sheet gone to app fully on screen, fresh install | 1.97 s | 0.77 s |
| Face ID sheet gone to app fully on screen, relaunch | 1.97 s | 0.90 s |

Why: the launch animation no longer builds the cat up from pixels (1.25 s) before the 0.525 s zoom; the cat is already on the launch screen and lock cover, so the zoom starts at once. Simulator Debug timing, not a device; app startup before the Face ID prompt (about 2 s here) did not change.

### #1663 / #1686 Empty-agent wave: per-frame swell, then per-column colour (2026-11-04)
Area: renderer
Result: mixed (#1663 costs more raster per second than #1495; #1686 brings it below #1495), microbenchmark only
Conditions: hidden, non-focusable Electron 45 window on a Ryzen 9 9950X3D (Windows 11), one 1800×1100 canvas at 1.25 scale, Lilac colours, 200 frames per case after 10 warm-up frames, two rounds. "Main thread" times the draw call alone; "with raster" adds a 1×1 `getImageData` so the GPU work finishes inside the timing.

| Renderer, per frame (median, round 1 / 2) | Main thread | With raster | Frames/s | Raster per second |
|---|---|---|---|---|
| #1495 tile copy | 0 / 0 ms | 9.4 / 10.0 ms | ~5.3 | ~53 ms |
| #1663 one `fillRect` per dot, full-canvas tint | 0.9 / 0.9 ms | 4.9 / 4.9 ms | 20 | ~98 ms |
| Upscaled per-dot image, masked (rejected) | 0.4 / 0.4 ms | 9.6 / 10.8 ms | 20 | ~200 ms |
| #1686 per-column colour, no tint pass | 0.8 / 0.8 ms | 1.6 / 1.6 ms | 15 | ~24 ms |

Why: #1663 redrew every dot 20 times a second and finished each frame with a full-canvas gradient tint; #1686 paints each column in its slice of the gradient (no tint pass) and returns to Travis's original 15 frames a second. The masked variant halved main-thread time but doubled raster and was dropped.

Not caused by the wave: the merge-queue failures of "Switch to a cold chat, frame painted" on 2026-11-04 (45 queue runs at 33.8-51.2 ms against the 33 ms gate). The speed contract's seed uses the dark theme with no preset and only chats with messages, so no wave renders there, and two CI runs dispatched back to back at 2026-11-04 ~04:00 UTC both passed: `58983c0d5` (before #1662 and #1663) at p95 32.4 ms, and `main` at `2d2bf4117` (with them) at 33.1 then 32.0 ms. Splitting the queue runs by whether they contained #1663 had looked decisive, but every run without it was from the previous day: the split followed time, not code. The empty-agent wave script's CPU samples showed no difference between #1495 and #1663; they evidently did not exercise the per-frame drawing in a hidden window. Source: #1663, #1686, CI runs 41769575641 and 41769578921.
### #1652 Gentleface cold-chat paint investigation (2026-11-03)
Area: renderer. Result: regression in paired local diagnostics; cause unresolved.
Conditions: Apple M1 Max, macOS, Node 26.8.1, Chrome 156.0.8078.4, identical debug daemon binary, headless no-GPU, 1440x1000, 33 cold switches per run, timeline tracing enabled. Order: base `720cd6eb`, head `330f6bf4`, head, base; one attempt per run. These are diagnostics, not Linux release-daemon gate clearance.

| Metric | Before | After |
|---|---|---|
| Cold-chat frame paint p95, first pair | 22.2 ms | 24.8 ms |
| Cold-chat frame paint p95, reverse-order pair | 22.6 ms | 24.7 ms |
| Head-only diagnostic with motion SVGs hidden, two runs | Normal head: 24.8 / 24.7 ms | Hidden SVGs: 24.6 / 24.1 ms |

Why: the icon fix embeds native animated SVGs and initializes their paused timelines on mount. The paired increase is consistent but its cause is not established; hiding the SVGs did not remove it, so visible SVG paint alone is not supported as the explanation. No optimization or budget change was made. Two Linux merge-group runs failed the 33 ms cold-frame gate at 40.7 and 39.2 ms; a concurrent unchanged-main run passed at 29.7 ms. Other speed/memory rows passed. Next: matched base/head Linux release-daemon cold-switch traces, including mount/timeline initialization attribution. Local raw reports and traces are retained under the task worktree's ignored `.shots/paired-latency/`; they are not published media.

Source: [PR #1652](https://github.com/nekko-labs/nekko-agent/pull/1652), [first queue failure](https://github.com/nekko-labs/nekko-agent/actions/runs/41662276439), [second queue failure](https://github.com/nekko-labs/nekko-agent/actions/runs/41664320798), [unchanged-main pass](https://github.com/nekko-labs/nekko-agent/actions/runs/41664853114).

### Perf harness: warm pair on the board, sample end, tile read before the screenshot (2026-11-03)
Area: perf harness
Result: measurement fix
Conditions: Apple M5 Max, macOS, Chromium for Testing 153, `--no-gpu`, debug `nekkod`, the build of `e3064ab9`. Latency: 40 warm switches per run, arms alternated. Memory: `--quick`, base is `c6852d2d`, before zones, built on the same machine.

| Metric | Before | After |
|---|---|---|
| Warm switch p95, alternated runs | 66.1 / 73.5 ms | 12.1 / 11.3 / 11.8 ms |
| Warm switch p50 | 31.7 / 38.2 ms | 10.6 / 9.1 / 10.5 ms |
| Compositor tile memory, first read, six working windows | 448.4 / 459.0 / 466.2 / 480.3 MB | 243.5 / 217.1 MB |

The six-zone board's 100 ms warm switch was two harness effects. Setup evicted chat 0 and then chat 1 from the board, so each warm sample remounted a chat in its zone instead of flipping parked windows (11 ms flipping, 25 ms remounting, with the sidebar transition off). And the sample's closing MessageChannel tick sat behind the back-to-back main frames a 150 ms `transition-colors` on the sidebar cards runs in the uncapped latency browser: in the same switches, a user-blocking task and the next rAF read about 18 ms where the tick read 19 to 75 ms. In a vsync-paced browser the off-board switch read 31 ms and the flip 13 ms, so a remount costs one extra frame on a 60 Hz display, not 100 ms.

Tiles: the capture before the read added about 220 MB on this board and nothing on `c6852d2d`; why is not known. With six windows still working, head settles at 131 to 170 MB and `c6852d2d` at 163 to 178 MB, after a first read of 214 to 267 MB on both. Not yet re-read on CI. Source: this branch, #1521, #704.

### Perf harness: measure the zones board every attempt, not a converted one (2026-11-02)
Area: perf harness
Result: measurement fix
Conditions: CI figures from the scheduled `main` runs' perf reports (ubuntu-latest, `--attempts 3 --no-gpu`); local figures on an Apple M5 Max, macOS, headless Chrome, `--no-gpu`, the build of `28217005`, 40 warm switches per attempt, arms alternated

Since zones (#1205, #1206, 2026-10-27) the harness's board, saved in the browser only and from before zones, was converted on load to two zones behind the zones intro, and the converted board, saved to settings (`commandWall`, which wins over the browser's copy), was what every later attempt of the run loaded. Attempts measured different boards, and the GPU memory figures stopped measuring the six working windows the budget is about.

| Metric | Before zones | Since zones |
|---|---|---|
| Warm switch p95, attempt 1 / attempt 2, CI | 18.0 (one attempt, `c6852d2d`) | 56.7 / 24.4 (`fdab7d9f`) ... 105.3 / 18.1 (`a4039065`) |
| Board windows working in the GPU memory phase, CI | 6 (`c6852d2d`) | 2 (`fdab7d9f`), 0 (`a4039065`) |
| Compositor tile memory, CI | 170.1 MB (`c6852d2d`) | 68.5 MB (`fdab7d9f`), 95.2 MB (`a4039065`) |

Local A/B on the converted board, zones intro shown (A) or already seen (B), warm switch p95 per attempt in ms: A 34.6 / 8.2 / 15.9, 16.6 / 7.7 / 15.8, 17.4 / 7.8 / 16.0; B 17.0 / 8.1 / 16.5, 17.2 / 8.1 / 16.3, 17.3 / 7.9 / 16.1. The intro is closed before the warm switches start and made no difference; the one first attempt over the gate was the experiment's first run on the machine, its slow samples in the first 23 of 40. The second attempt sits about half a 60 Hz frame below the others in every run, unexplained. With the board seeded in zones, in settings and the browser alike, the GPU phase sees 6 working windows again and reads 399.1 MB of tile memory locally, over the 320 MB budget; not yet compared with a pre-zones build on the same machine.

Why: every browser now starts on the same board, already in zones, written to settings and the browser before the page loads; the leak laps use chats off the board; a GPU phase with fewer working windows than asked for fails the run; every attempt's samples are kept (`attemptSamples`); `--warmup` runs the latency and frame phases once, unmeasured, first. Source: this PR, #704.

### Empty-agent wave: full-pane tiled canvas instead of a bounded texture (2026-11-02)
Area: renderer
Result: no effect (within sample noise; a small focused GPU-process increase)
Conditions: Windows 11, 125% display scaling, `empty-agent-wave-sandbox.cjs` through the layout-evidence fixture (isolated hidden non-focusable Electron window, 1440×900, Lilac, network blocked), 6 s CPU deltas, two sequential runs per side alternating main/head, nothing else running. Main's sandbox was fixed to call `applyTheme()` for both sides; before that fix it mounted no wave and measured nothing.

| Metric (% of a core) | Before (main, run 1 / 2) | After (run 1 / 2) |
|---|---|---|
| Unfocused: GPU process | 2.41 / 2.31 | 2.42 / 2.29 |
| Unfocused: renderer | 2.10 / 1.99 | 1.95 / 1.35 |
| Synthetic focus: GPU process | 1.43 / 1.50 | 1.62 / 1.73 |
| Synthetic focus: renderer | 1.17 / 1.21 | 1.30 / 1.30 |

Why: the wave now covers the whole pane and advances one dot column every ~190ms (was a 1px nudge every ~625ms of a 720×360 image); each step copies a pre-rendered tile with `drawImage`, so the per-step work stayed small. Two short samples per side are not a distribution: read this as "no large change", not as a win or a regression. The view-switch pixel reveal in the same PR runs only for 300ms after a switch and was not measured. Source: this PR.

### Completed chats and the model library page at 50 rows (2026-11-02)
Area: renderer
Result: improvement
Conditions: Windows 11 desktop, the real App bundled against a stub bridge (the layout-evidence fixture) with 400 completed chats, and `ModelLibrary` alone with 400 text models, in headless Playwright Chromium 1243 at 1280x800. One run each; before is `main` at the branch point (issue #1478).

| Metric | Before | After |
|---|---|---|
| Completed group open: elements inside it | 2808 | 359 |
| Completed group open: buttons inside it | 401 | 52 |
| Model library: model rows mounted | 400 | 50 |

Why: both lists rendered every row (the Completed group even while folded, since its rows sit in a collapsing wrapper); they now render a page of 50 and a "Show more" button. Render time was not measured separately: the harness's fixed waits dominate its wall-clock numbers.

### Website: pixel wave pauses past the hero, no blur over it (2026-11-01)
Area: website
Result: improvement
Conditions: Windows 11 desktop, the marketing site served by `scripts/serve-website.mjs`, headless Playwright Chromium 1243 over CDP with vsync on and focus emulated, 1440x900, Colourful look. 3 s idle traces (`devtools.timeline`), one run each; before is `main` at the branch point.

| Metric | Before | After |
|---|---|---|
| Idle at the top: script (FunctionCall) ms | 335 | 341 |
| Idle scrolled to 60% of the page: script (FunctionCall) ms | 335 | 0 |
| Idle scrolled: Paint events | 0 | 0 |

Why: the dot-matrix wave redrew at 20 fps for as long as the tab was visible; it now stops when the hero leaves the viewport and holds its last frame. At the top nothing changed, as intended. The frosted panels over the canvas became solid; their re-blur cost lands in the compositor and was not separately measured. Source: the website PR for #1410 / #1411.

### Renderer motion: composited new-chat drift, ref-driven wall divider (2026-11-01)
Area: renderer
Result: improvement
Conditions: Windows 11 desktop (32 threads), Local Web UI from this branch against a scratch data dir and the perf mock provider, headless Playwright Chromium 1243 over CDP with vsync on and focus emulated, 1440x900. Before is the same harness on the parent branch (`ui/design-readability`). New chat: Focused layout, one fresh chat, 5 s idle trace (`devtools.timeline`), two runs each. Divider: one wall divider dragged 180 px in 30 pointer moves 16 ms apart, `Performance.getMetrics` deltas and React commits counted through a stub devtools hook, one run each.

| Metric | Before | After |
|---|---|---|
| New chat, 5 s idle: Paint events | 54, 86 | 12, 12 |
| New chat, 5 s idle: UpdateLayoutTree events | 1209, 1208 | 27, 30 |
| Divider drag: LayoutCount | 240 | 79 |
| Divider drag: RecalcStyleCount | 272 | 152 |
| Divider drag: React commits | 113 | 83 |
| Tooltip on the neighbouring icon after one has shown | 358 ms, faded | 4 ms, no fade |

Why: the new-chat colour drift animated three registered custom properties (a style recalc and a repaint of the pane every frame, under a 22-24 px backdrop blur); it is now three static layers crossfaded by opacity, with the blur at 12 px. The wall divider wrote React state per pointer move; it now writes the windows' boxes directly at most once a frame and commits once on release. Most remaining commits during a drag come from components inside the resized windows reacting to their new size. Source: the motion PR for #1411.

## 2026-10

### A full GPU offload puts the output layer on the GPU too (2026-10-28)
Area: local inference
Result: improvement
Conditions: Apple M5 Max, 128 GB, macOS (Darwin 25.6.0), Nekko's llama.cpp b11224 (Metal), Qwen3-8B Q4_K_M (36 blocks). Engine: `llama-bench -p 512 -n 128 -r 3`, `-ngl 36` (what Nekko passed for a full offload) against `-ngl 99`, same run. App: the model loaded from a chat message with its saved preset (`gpuLayers: 36`) through the engine router, streamed chat requests with a fresh prefix each (so no prompt cache hit), prefill as llama-server's own `prompt_per_second`, 5 requests after one warmup; before on 2026-10-27 (~504-token prompt, `--n-gpu-layers 36`), after on 2026-10-28 (~455-token prompt, `--n-gpu-layers 999`), speculative decoding on in both

| Metric | Before | After |
|---|---|---|
| llama-bench pp512 | 1531.33 ± 3.09 tok/s | 2761.98 ± 3.71 tok/s |
| llama-bench tg128 | 89.79 ± 0.02 tok/s | 95.28 ± 0.28 tok/s |
| App prefill, 5 requests (llama-server's figure) | 1395, 1360, 1336, 1271, 1231 tok/s | 2120, 2109, 2115, 2132, 2140 tok/s |

Why: a download's preset stores a full offload as `gpuLayers` equal to the model's block count, and llama.cpp (and Ollama's `num_gpu`) count the output layer as one more, keeping it on the CPU unless asked for more layers than there are blocks; a full offload now asks for 999. The app rows are sequential runs on different days with different prompts, so they confirm the direction, not the size; the llama-bench rows are the matched measurement. The Ollama path was not measured. Source: this PR.

### Nekko Dark: static glow background on the window field (2026-10-27)
Area: renderer
Result: no effect
Conditions: Windows 11, Electron 45, hidden off-screen non-focusable window at 1440×900 (stub bridge, isolated profile, network blocked), Agents view on Nekko Dark via System in dark mode, idle; `app.getAppMetrics()` CPU summed over 6 s after settling; two sequential runs each, without the glow (the branch's earlier commit) and with it

| Metric | Before | After |
|---|---|---|
| Idle CPU, all processes, 6 s (run 1) | 0.1569 s | 0.1651 s |
| Idle CPU, all processes, 6 s (run 2) | 0.1577 s | 0.1528 s |
| GPU process CPU, 6 s (run 1 / run 2) | 0.0756 / 0.0765 s | 0.0839 / 0.0756 s |
| Running animations (excluding CSS transitions) | 20 | 20 |

Why: the glow is six static CSS radial gradients on the shell background, with no animation or timer; the difference is within run-to-run noise. Source: the Nekko Dark theme PR.

### Phone Mermaid: bundled renderer size and render time (MM-1, 2026-10-25)
Area: packaging | renderer
Result: regression (new cost)
Conditions: `vendor/mermaid/mermaid.min.js` measured on disk (Mermaid 12.2.0). Render times from the UI test `MarkdownTests.testDiagramsDrawAndABrokenOneFallsBack` in Native iOS run 40198943879: GitHub-hosted macos-14, Xcode 16.2, iPhone simulator on iOS 18.2, Debug build, one launch per theme, timed in the app from queueing a diagram to its cached image (`MermaidRenderer.timings`). The first diagram includes creating the web view and loading the bundled script. Two diagrams per launch (flowchart, sequence); the broken diagram is not timed.

| Metric | Before | After |
|---|---|---|
| App bundle: Mermaid script | 0 | 5,494,801 bytes (uncompressed) |
| First diagram, light launch | none drawn (shown as code) | 1,680 ms |
| Second diagram, light launch | none drawn | 688 ms |
| First diagram, dark launch | none drawn | 870 ms |
| Second diagram, dark launch | none drawn | 439 ms |
| Earlier run 40194741689, light (before the height cap) | none drawn | 2,162 ms, 765 ms |

Why: diagrams are drawn by the bundled Mermaid in one off-screen web view, loaded only when a chat first shows a diagram; a drawn diagram is cached, so scrolling and reopening do not draw it again. Not measured: the compressed IPA size, memory of the renderer's web view, and times on a device. Source: the MM-1/MM-2 PR.

### #1204 Dynamic zones and the Remotion intro (2026-10-26)
Area: packaging
Result: regression (small, main bundle); the intro's cost is deferred to a lazy chunk
Conditions: macOS (Apple silicon), `electron-vite build` of apps/desktop, base `6927b1db` versus the zones branch, one build each, sizes as printed by Vite (uncompressed)

| Metric | Before | After |
|---|---|---|
| `out/renderer/assets/index-*.js` | 4,222.62 kB | 4,236.83 kB |
| Zones intro chunk (`ZonesIntro-*.js`, loaded only with the intro) | none | 692.60 kB |

Why: zones add board code to the main bundle; Remotion (`remotion`, `@remotion/player`) loads only when the one-time intro opens, through `React.lazy`. Load time and memory were not measured. Source: #1204.

### T211 Runner VM NAT: guest-facing TCP send buffer 16 to 64 KiB (2026-10-25)
Area: engine daemon
Result: improvement
Conditions: Apple M1 Max, 64 GB, macOS 27.0.1; guest Cirrus `macos-sequoia-base` (macOS 15.7.7), 4 vCPU, 8 GiB, booted by `nekko-vm` with the runner NAT (`runner_vm_spike` example, `dev-daemon` optimized profile). Throughput is 200,000,000 bytes over SSH through the spike's 127.0.0.1:2222 forward, so the NAT is measured without the internet link; 3 runs per side, each a fresh SSH session. Before and after are separate VM boots.

| Metric (Mbit/s) | Before (16 KiB) | After (64 KiB) |
|---|---|---|
| NAT to guest (`cat > /dev/null` in the guest), runs | 85.4, 89.1, 90.9 | 200.7, 206.1, 202.6 |
| Guest to NAT (`head -c 200000000 /dev/zero` in the guest), runs | 611.1, 683.7, 696.3 | 694.0, 702.6, 701.1 |

Internet downloads were limited by the host link, not the NAT. With 64 KiB, 20 s of `https://proof.ovh.net/files/1Gb.dat` alternating host then guest gave, in run order, host 3202000, guest 3105736, host 2610439, guest 2622182, host 3077573, guest 2956506 B/s (guest 98% of host in total, about 23 Mbit/s). `ash-speed.hetzner.com` swung between 212934 and 2738628 B/s on either side across four pairs, so it supports no comparison. A debug build gave 68.2 to 103.1 Mbit/s NAT to guest at 16 KiB, about the same as optimized, so the cap was the window, not CPU.

Why: the smoltcp send buffer toward the guest bounds bytes in flight on a sub-millisecond leg; guest-to-host keeps 16 KiB. Worst-case socket memory is 20 MiB per VM at 256 flows. Source: commit 11395dc6 (`nekkod: runner NAT sends to the guest from a 64 KiB TCP buffer`), PR #1065.

### Phone Markdown parser: block tree, cached per segment (MD-1, 2026-10-25)
Area: renderer
Result: mixed
Conditions: microbenchmark, not the app. Docker `swift:6.1-noble` (x86_64, 32 cores) on a Windows 11 desktop, `swift test -c release`, three runs of one test. Input: a generated 500-line reply (10,560 characters) with headings, nested lists, numbered lists, inline styles and three 10-row tables. Before is the old line scanner (`MarkdownText.parse`, copied verbatim into the benchmark); after is `MarkdownParser`. Streaming: the text grown one character at a time, parsed at every 20th character (528 parses). Medians of 20 for the whole-text rows.

| Metric | Before (line scanner) | After (`MarkdownParser`) |
|---|---|---|
| One whole parse, median | 0.785 / 0.778 / 0.776 ms | 1.192 / 1.177 / 1.153 ms (`parse`) |
| Same text again | same as above (no cache) | 0.246 / 0.250 / 0.242 ms (`blocks`, segments cached) |
| Streaming, total for 528 parses | 209.6 / 206.1 / 205.9 ms | 78.3 / 76.7 / 76.2 ms |
| Streaming, per parse | 0.397 / 0.390 / 0.390 ms | 0.148 / 0.145 / 0.144 ms |

Why: the block tree (nested lists, tables) costs about 50% more than the flat scan for one cold parse, but `blocks` re-parses only the segment still being written, so a streaming reply costs less than half as much per token. Not measured: SwiftUI layout and `AttributedString` inline parsing, scrolling frame times on a device, and anything on iOS hardware. Source: the MD-1 PR.

### #1031 Native iOS CI: one build, dark mode only for colour changes (2026-10-24)
Area: dev build
Result: mixed
Conditions: GitHub-hosted macos-14 (3 vCPU), Native iOS on PR #1011's head e04ff824, old workflow (run 40131450126) against the new one in a batch (run 40138086476); main's live tests were failing in both, which dominates both runs' time.

| Metric | Before | After |
|---|---|---|
| `swift test` | 70 s | 70 s |
| cargo build of nekkod | 114 s | 133 s |
| Xcode build step | 118 s | 297 s (simulator booting beside it) |
| Simulator step start to first test | 248 s | 40 s |
| Build + time to first test | 366 s | 349 s |
| Whole job | 45.6 min | hit the 50 min timeout |

Booting the simulator in the background made whatever ran beside it slower: `swift test` 262 s instead of about 56 s and the cargo build 185 s when it booted from the job's start (run 40132995453), and nekkod never became ready beside the relay itest (run 40136579251). Net about 17 s, so the background boot was dropped; the single build stays. The larger saving is the dark live journey, which a PR now runs only when it changes colours (#1011 does, so both runs here ran it): on the last green run it was 5.2 min, on these failing runs 450 s and 684 s. Source: #1031.

### B2 Background replies pause for the user instead of unloading the model (2026-10-23)
Area: local inference
Result: improvement (a design choice made on measurements: pause, not unload)
Conditions: Apple M5 Max (40-core GPU, 128 GB), macOS, the app's engine llama-server b11224 with the engine's own flags (32k context, `--cache-reuse 256`, `--no-cache-idle-slots`), behind the nekko-infer router. Prompt of 3,267 tokens (Qwen3.5 4B Q4_K_M) / 3,269 (Gemma 4 12B Q4_K_M), page cache warm. Yield and paused resume: 7 samples each; unloaded resume: 5. `crates/nekko-infer/tests/yield_cost.rs`.

| Metric | Qwen3.5 4B | Gemma 4 12B |
|---|---|---|
| Yield: client hangs up mid-reply → no slot generating (median) | 22.1 ms | 35.0 ms |
| Resume, model kept loaded: prompt tokens processed again | 4 | 1 |
| Resume, model kept loaded: prompt time (median) | 16.0 ms | 26.3 ms |
| Resume after unloading: load (median) | 806 ms | 1208 ms |
| Resume after unloading: prompt tokens processed again | 3,267 | 3,269 |
| Resume after unloading: prompt time (median) | 911 ms | 2634 ms |
| Resume after unloading: total to first token (median) | 1724 ms | 3850 ms |

Gate cost (`crates/nekko-machine/tests/activity.rs`, `read_cost`): one look at the input past its 200 ms cache, median of 20, 7.2 µs (min 2.5 µs). The temperature read inside it runs every 10 s and took up to 105 ms (sysinfo's sensors), off the async threads. The first whole reading took 107.65 ms.

Not measured: the time from the user's real return to the stop. By design it is at most one 200 ms gate poll plus the 200 ms input cache on macOS and Windows (1 s cache on Linux, where input is a `loginctl` spawn), plus the hang-up above.

Why: a yielded request only needs its connection closed; llama-server keeps the prompt in the slot, so the resumed request re-reads 1 to 4 tokens instead of the whole prompt, and no reload is paid. Source: the B2 PR.

### A3a Engine router reads each reply's decode speed (2026-10-23)
Area: engine daemon
Result: no effect
Conditions: Apple M5 Max (40-core GPU), macOS, release build; `nekko-infer` router in front of a fake model server streaming 4000 SSE chunks with no pause, then llama-server's `timings` chunk; two routers in one process, one without a meter (the path on `main`) and one with, alternated, median of 15 replies, run three times (`cargo test -p nekko-infer --release --test router -- --ignored --nocapture meter_cost`)

| Metric | Without meter | With meter |
|---|---|---|
| 4000-chunk stream through the router, run 1 | 32.25 ms | 31.95 ms (-0.9%) |
| run 2 | 33.08 ms | 33.32 ms (+0.7%) |
| run 3 | 32.81 ms | 32.93 ms (+0.3%) |

Why: the meter keeps the last 8 KB of a chat or completion reply and parses `timings` once, after the last byte went to the client; the differences are inside run-to-run noise. A real reply has a few hundred chunks, not 4000. Source: the A3a PR.
### nekkod checkpoints, per-chat write locks, launch scan, joined deltas (2026-10-22)
Area: engine daemon
Result: mixed (launch, frames and the save itself faster; a turn's end-to-end timings unchanged; text gaps about 0.5 ms longer at 15 ms token spacing)
Conditions: Apple M1 Max, 10 cores, 64 GB, macOS 27.0.1; release `nekkod` built from `origin/main` (`58989ffb`) and from this branch in the same worktree, run alternately (base, branch) in three rounds; machine shared with other builds (load average 1.6 to 6.2 during the runs). `scripts/bench-chat-turn.mjs --fake`; medians per round, nearest-rank.

| Metric | Before (3 rounds) | After (3 rounds) |
|---|---|---|
| Spawn to `NEKKOD_READY`, 500 chats (36.2 MB, 3 marked mid-reply), median of 8 launches | 47.3 / 44.1 / 43.1 ms | 23.5 / 22.9 / 22.6 ms |
| Same, p95 | 48.8 / 45.7 / 44.3 ms | 23.7 / 24.3 / 23.2 ms |
| Fanout, 4 chats x 400 tokens 1 ms apart: agent frames per subscribed socket | 412 / 412 / 412 | 45.5 / 46 / 46.5 |
| Same, bytes per subscribed socket | 42471 / 42471 / 42471 | 7287 / 7335 / 7383 |
| Same, unsubscribed socket: frames / bytes | 1612 / 165852 (every round) | 146 / 25116, 148 / 25308, 150 / 25500 |
| Fanout, 4 chats x 200 tokens 15 ms apart: frames per subscribed socket | 212 / 212 / 212 | 201 / 202.75 / 204.5 |
| 5 MB chat (40 messages, 10 pictures of 512 KB), 8 runs: first text | 44.7 / 41.8 / 44.0 ms | 43.7 / 43.2 / 43.2 ms |
| Same: `chat:send` to approval prompt | 48.2 / 48.1 / 47.4 ms | 46.7 / 46.5 / 46.1 ms |
| Same: queue drain (`done` to the follow-up's first text) | 53.6 / 52.5 / 53.4 ms | 50.5 / 49.2 / 49.4 ms |
| Same: approve to `tool_result` | 16.1 / 9.7 / 9.6 ms | 15.7 / 9.7 / 9.0 ms |
| Same: text gap p50 / p95 (tokens 15 ms apart) | 17.0 / 18.1, 16.9 / 18.2, 16.9 / 18.0 ms | 17.5 / 19.2, 17.4 / 19.0, 17.4 / 19.2 ms (worse) |
| Small chat, 8 runs: first text | 7.1 / 6.8 / 7.2 ms | 7.3 / 6.9 / 6.1 ms |
| One checkpoint save (`save_turn`), 2.2 MB chat of 2,000 text messages, p50 of 60, 3 runs | 4.16 / 4.16 / 4.17 ms | 2.14 / 2.14 / 2.15 ms |
| Same, 5.0 MB chat of 40 messages and 10 pictures | 4.76 / 4.50 / 4.50 ms | 4.33 / 4.03 / 4.03 ms |

Why: launch parsed every chat to find the few marked mid-reply; it now byte-searches for `"activeRun"` and parses only matches. Text and reasoning deltas within 16 ms of the last one sent are joined into one event of the same shape, so a fast stream costs a frame per window rather than per chunk; at 15 ms spacing almost nothing joins and each token can wait up to the window's remaining ~1 ms, which is the gap regression. A checkpoint save no longer re-parses the whole chat from disk (only the fields outside the transcript are read back) or clones it to serialize, which halves the save of a long text chat; a picture-heavy chat is mostly long strings that parse and copy cheaply, so its save moved less. The save now also runs without the turn's chat lock held and a `step` is published before its save, but in the 5 MB bench the save is a few ms of a turn dominated by other work, so first text and approve-to-result did not measurably move. Not measured: per-chat write locks (two chats saving at once), sharing frames across sockets, replay outside the hub lock, settings reads without a copy. The save rows come from a throwaway harness linking `nekko-store` from each revision (not committed); the rest from `bench-chat-turn.mjs --ready 8`, `--fanout 4 --tokens 400 --token-ms 1`, `--fanout 4 --tokens 200`, `--runs 8 --history 40 --history-images 10`, and `--runs 8`. A text history of 2,000 messages started a compaction instead (a different workload), so it was not used for turn timings. Source: branch `perf/nekkod-checkpoints`.
### Code mode: tool definitions per model call (2026-10-22)
Area: engine daemon
Result: improvement (definitions only; per-session savings not yet measured)
Conditions: Linux container; the built-in tool catalog as `turn_tools` offers it to a new chat with no MCP servers; sizes are the JSON of the offered tool specs at the app's ~4 characters a token (`estimateTokens`), not a provider tokenizer

| Metric | Tool list | Code mode |
|---|---|---|
| Online chat: tools offered | 18 | 8 (12 behind `run_code`, 6 direct) |
| Online chat: definitions, tokens per model call | ≈2,664 | ≈1,855 (808 fewer) |
| Offline / Local only: tools offered | 14 | 6 (10 behind `run_code`, 4 direct) |
| Offline / Local only: definitions, tokens per model call | ≈1,874 | ≈1,432 (442 fewer) |

Why: code mode replaces the wrapped tools' schemas with `search_tools` and `run_code`, whose description carries a one-line index. The saving grows with every MCP server's tools, since each adds its full schema to the list but one index line to code mode. Not measured yet: results kept out of context in real sessions, and whether models finish tasks in fewer calls (T194e). Source: this PR (T194).

### #817 agent-browser builds: no forced rebuilds, a dev profile, a per-machine cache (2026-10-19)
Area: dev build
Result: improvement
Conditions: one Windows machine, 32 threads; single runs, cold and warm as labelled

| Metric | Before | After |
|---|---|---|
| agent-browser, `npm run dev` with nothing changed | recompiled every time (about 3 min, one core) | 0.4 s (cache hit) or 0.38 s cargo no-op |
| agent-browser, cold, dev | 3 min 21 s (`release`: fat LTO, 1 codegen unit) | 79 s (`nekko-dev`) |
| agent-browser, a new worktree | a full cold build each time | the cached binary, 0.4 s |
| nekkod `dev-daemon`, cold / after a one-file change | 1 min 53 s / 14 s | unchanged |

Why: upstream's `build.rs` rewrote a file it watched, so cargo saw the crate as dirty on every run; the build now writes that file first with a fixed old mtime, builds a `nekko-dev` profile without fat LTO for dev and CI, and caches the binary in the common git directory so every worktree reuses it. Not improved: each worktree still compiles nekkod's ~400 crates once (about 2 min). Source: [#817](https://github.com/nekko-labs/nekko-agent/pull/817).

### Agent browser: snapshot and element refs (2026-10-18)
Area: browser driver / agent context
Result: mixed (half the bytes the model writes and no locating script; more to read unless scoped; no time effect)
Conditions: same machine, build and fixture as the full-flow entry below, hidden-frame wake on, native driver. Three scripted strategies for locating the form, alternated sample by sample: `selectors` (evaluate a script listing controls, then CSS), `snapshot` (whole-page snapshot, then refs), `snapshot-scoped` (snapshot of `main`, then refs). 12 fresh processes, then 20 fresh-chat and 20 warm-session rounds per arm. Nearest-rank percentiles. Reply text excludes screenshot pixels; request is the JSON of the tool inputs.

| Fresh chat, per flow | selectors | snapshot | snapshot-scoped |
|---|---|---|---|
| Tool calls / retries | 10 / 1 | 10 / 1 | 10 / 1 |
| Reply text p50 | 6889 B | 11193 B | 6935 B |
| Request p50 | 986 B | 462 B | 512 B |
| Locate step p50 / p95 | 2.79 / 3.24 ms | 21.1 / 21.89 ms | 22.03 / 32.43 ms |
| Whole flow p50 / p95 | 465.22 / 475.69 ms | 424.18 / 466 ms | 435.32 / 489.66 ms |

Warm session, whole flow p50 / p95: 378.32 / 394.93, 357.1 / 399.45 and 348.48 / 414.72 ms. Why: a snapshot replaces a DOM-listing script the model would otherwise write, but a whole-page one lists every link (2,584 bytes once the form is there, against 559 for the evaluate); scoped to `main` it is 435 bytes. The snapshot takes about 20 ms against about 3, absorbed by the fixture's form API wait, so the flow-time differences are not an effect. Not measured: pages without ids or with custom controls, where refs should matter most; a live model choosing actions. Source: this PR, [report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/snapshot-refs.md), [raw data](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/snapshot-refs.json).

### Agent browser: full-flow benchmark, startup phases, hidden-window frame wake (2026-10-18)
Area: perf harness / browser driver
Result: improvement (and a new measurement)
Conditions: Windows 11 10.0.26300, Ryzen 9 9950X3D (32 threads), Electron 44.7.0 / Chromium 152.0.7977.130, native agent-browser 0.39.1 (pinned), hidden 1100x760 window, synthetic signup app (`scripts/agent-browser-flow-fixture.mjs`). Each flow is navigate, locate (list controls, wait and retry once because the form renders after a 120 ms API call), fill twice, click submit, wait and extract the confirmation, screenshot: 10 tool calls through the real bridge, no model. Before and after are the same build with the wake off and on (`wakeFrames`), alternated sample by sample: 12 fresh processes (6 first flows each), then 20 fresh-chat and 20 warm-session rounds in one process. Nearest-rank percentiles.

| Metric (native) | Before | After |
|---|---|---|
| Whole flow p50 / p95, first flow in a new process | 3377.57 / 3418.12 ms | 484.72 / 612.5 ms |
| Whole flow p50 / p95, fresh chat | 3321.87 / 3345.81 ms | 466.29 / 489.61 ms |
| Whole flow p50 / p95, warm session | 3242.25 / 3260.74 ms | 388.44 / 404.39 ms |
| Click p50 / p95, fresh chat | 1001.11 / 1005.73 ms | 10.86 / 13.5 ms |
| Screenshot p50 / p95, fresh chat | 1905.49 / 1918.75 ms | 37.66 / 56.07 ms |
| Tool calls / retries per flow | 10 / 1 | 10 / 1 |

Startup on a fresh chat's first request, measured by the new `onTiming` phases (with wake, p50 / p95): window 35.54 / 37.22 ms, relay 1.01 / 1.18 ms, native spawn to ready 17.47 / 19.72 ms, CDP attach 6.45 / 7.82 ms, navigate 24.93 / 26.65 ms, summary 1.29 / 1.6 ms. Startup was never the problem. A warm session's navigate step was 17.14 ms p50 against 101.02 ms fresh (no window, relay, process or attach, and the HTTP cache served JS and CSS: 3 requests instead of 5); the rest of the flow cost the same either way.

Why: once a hidden window goes idle it renders about one frame a second, measured in a bare `BrowserWindow` with no driver; `backgroundThrottling: false` and Chromium's background/occlusion switches did not change it. A click's input is acknowledged on the next frame (about 1 s) and the native screenshot waits two frames (about 2 s). A frame subscription held only for a click or screenshot on a hidden tab keeps frames coming; the window stays hidden. Playwright cross-check (4 launches, 10 rounds): without the wake 0 of 24 flows finished (`page.screenshot: Timeout 10000ms exceeded.` every time, clicks 1008 to 2010 ms); with it 24 of 24, fresh-chat flow 628.84 / 709.81 ms. Native smoke screenshots before and after differ in 21 pixels, a 1x21 caret column. Not measured: macOS, Linux. Tool calls and reply bytes did not change; that is the snapshot/refs work. Source: this PR, [report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/flow-benchmark.md), [raw data](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/flow-benchmark.json).

### nekkod's real-binary tests split by domain, sleeps replaced by waits (2026-10-18)
Area: dev build
Result: no effect on wall time (the layout that would have split binaries: regression, not taken)
Conditions: Windows, local, Rust 1.96.0, debug test profile, worktree's own `target/`. Base `origin/main` ba6c006a (unchanged `daemon.rs`, run from a second worktree with its own target dir) vs this branch, same machine, back to back. "Clean package" is `cargo clean -p nekkod` then `cargo test -p nekkod --no-run` (dependencies stay built). Full run is `cargo test -p nekkod` with everything built, wall time from the shell.

| Metric | Before | After |
|---|---|---|
| `cargo test -p nekkod`, 3 runs (s) | 20.07, 19.26, 19.25 | 19.20, 19.12, 19.21 |
| `daemon` test binary's own time, 3 runs (s) | 8.60, 8.38, 8.44 | 8.31, 8.28, 8.34 |
| `--no-run` after `cargo clean -p nekkod`, 2 runs (s) | 24.32, 24.17 | 25.21, 25.45 |
| `--no-run` after touching one test file (s) | 7.11 (`daemon.rs`) | 2.74, 2.56 (`daemon/turns.rs`) |
| First split: 11 test binaries, `cargo test -p nekkod`, 1 run (s) | 19.3 (median above) | 32.0 |

Why: `cargo test` runs test binaries one after another, so eleven binaries added up each file's slowest test (`runs_the_model_server_itself` 7.4 s, a training run 4.4 s, the image turn 2.6 s, ...) instead of overlapping them; the split kept one binary (`tests/daemon/main.rs`) with a module per domain. The waits poll every 10 ms instead of sleeping 20 to 300 ms, which does not move the total because the slowest tests wait on product timers (engine health polls, the goal run's 4 s pause). Source: this PR.

### Slowest TypeScript unit tests made faster without losing assertions (2026-10-18)
Area: dev build
Result: improvement (server.test.ts: no effect, left alone)
Conditions: Windows, local, Node 24.1.0, Vitest 5.0.3, Git 2.51.0.windows.2. Per file: `npx vitest run <file> --reporter=json` from its package dir, 3 runs each, median of the file's start-to-end time from the JSON report. Whole package: one run each of `npx vitest run` in `packages/host` and `packages/core`, span from the JSON report. Base `origin/main` 75e8b29a vs this branch, same machine, back to back.

| File (median of 3, s) | Before | After |
|---|---|---|
| host `chat-worktrees.test.ts` | 12.38 | 9.16 |
| host `hooks.test.ts` | 10.43 | 2.93 |
| core `agent/loop-retry.test.ts` | 6.00 | 0.01 |
| host `workflows.test.ts` | 4.87 | 2.83 |
| host `engine/server.test.ts` (unchanged) | 10.47 | 10.50 |
| `packages/host` whole suite, 1 run | 19.2 | 15.9 |
| `packages/core` whole suite, 1 run | 7.2 | 5.1 |

Why: `loop-retry` waited out real 0.5 to 2 s backoffs; it now runs them on a fake `setTimeout` and still asserts the delays the loop reports. The hung hook slept 10 s against a 1 s limit; on Windows killing `cmd.exe` leaves the `node` grandchild holding the pipes, so the test lasted the full sleep. It now sleeps 2.5 s (the 1 s limit is the product's minimum and is unchanged). `chat-worktrees` builds one committed repository per file and copies it per test, turns off auto maintenance (44 `git maintenance run --auto` processes, 3.2 s in a trace2 profile), and commits in the merged-PR test's six worktrees in parallel. Workflow pass/fail steps are `exit 0`/`exit 1` instead of a `node -e` start. Under the full parallel host run, the merged-PR worktree test took 5548 ms (timed out at 5 s) before and 4721 ms after, so it keeps a 15 s timeout. `server.test.ts` is dominated by product constants (400 ms health poll, 800 ms progress sampling, a stub that listens after 2 s); changing them needs a product seam, so it is unchanged. Remaining question: the merged-PR test is still about 70 git processes, mostly in product code (`worktree add`, `status`). Source: this PR.

### Root `npm test`: one Vitest run over the eight workspaces (2026-10-17)
Area: dev build
Result: improvement
Conditions: Windows 11, 32 logical CPUs, Node 24.1.0, Vitest 5.0.3, warm (dists prebuilt, same worktree, back-to-back), 4 runs each with run 1 counted as warm-up. Measured twice: against base `origin/main` a47aa4c9, then again after rebasing onto ba6c006a (#758's faster unit tests, the entry above). Every segment of the old chain was run even when one failed (the known local env failures below would otherwise short-circuit `&&`).

| Metric | Before | After |
|---|---|---|
| Root `npm test` wall time, runs 2-4, base ba6c006a | 40.4 s / 40.5 s / 40.7 s | 24.7 s / 24.7 s / 25.0 s |
| Run 1 (warm-up), base ba6c006a | 40.5 s | 24.7 s |
| Root `npm test` wall time, runs 2-4, base a47aa4c9 | 45.5 s / 44.7 s / 45.5 s | 26.7 s / 26.9 s / 26.8 s |
| Vitest test files / passed / failed / skipped (both bases) | 441 / 3289 / 11 / 3 (sum of 8 runs) | 441 / 3289 / 11 / 3 (one run) |

Before, per segment (base ba6c006a, run 2): `node --test` 0.4 s, shared 1.5 s, core 5.7 s, desktop 6.7 s, cloud 2.6 s, host 15.4 s, server 2.5 s, relay 1.7 s, cli 3.8 s. Host's 18 s is mostly a handful of slow files, which the separate run left a mostly idle machine behind; in one pool the other seven packages fill the remaining workers. The 11 failures are the same files in both (host `session-clear.daemon` needs a built nekkod; desktop `bundleExternals` and `relay-bundle` need an electron-vite `out/`). On CI (`ubuntu-latest`, 4 vCPU), the `build` job's `npm test` step took 52 s and 77 s on this PR's two runs (39089216574, 39089690050; the second differs only in this docs file), against 68 s in merge-group run 39088658410, whose head 1846258f already includes #758. Shared-runner noise dominates at this sample size, so CI shows no clear win yet; the local result above is the measured one. In both PR runs, `perf` found `build`'s `web-dist` artifact (5.9 MB) in 1-2 s and downloaded it in 1-2 s instead of running `build:web` (30 s in full run 39087429992). Why: eight sequential `vitest run` processes (each starting Vite, transforming shared deps and spinning up its own pool) became one, with a root `vitest.config.ts` whose `test.projects` are the packages. Source: this PR.

### CI gates recalibrated from 115 runner reports; #544 closed (2026-10-17)
Area: perf harness
Result: measurement fix
Conditions: GitHub `ubuntu-latest` (AMD EPYC 7763, 4 threads), Chrome 155, `--attempts 3 --no-gpu`; the 115 `perf-report` artifacts still retained from 2026-10-15 to 17, almost all from PRs that did not touch the renderer

45 of the 115 reports failed after three attempts: warm switch 44 times, streaming frame work 23, cold-switch frame 18. Composer keypress never failed but came within 1 ms of its gate. A gate that fails 40% of healthy runs blocks unrelated PRs and tells their authors nothing, so each gate moved to the worst best-of-three p95 seen on these builds plus about 10% (Philip's call).

| Metric (best-of-3 p95, ms) | Median | p90 | Max | Gate before | Gate after |
|---|---|---|---|---|---|
| Composer keypress | 18.8 | 21.2 | 24.0 | 25 | 27 |
| Terminal keypress | 6.1 | 6.8 | 7.9 | 20.8 | 20.8 |
| Streaming frame work | 9.4 | 10.9 | 12.7 | 10.4 | 14 |
| Warm switch | 19.3 | 24.1 | 27.1 | 20.8 | 30 |
| Cold-switch frame | 24.4 | 26.4 | 30.7 | 26 | 33 |
| Cold-switch history | 24.4 | 26.4 | 30.7 | 250 | 250 |

Replayed against the same reports: 45 failures become 0, and runs needing a second attempt drop from 81 to 6. Product targets (8.3 ms, 4 ms, 100 ms) are unchanged; this moves the regression tripwire, not the goal. The streaming-frame hotspot work in #594/#595 stays open as a product problem, not a CI one. The job now runs in the merge queue for changes it can measure, so a regression stops before `main` rather than on every PR. Source: this PR; numbers from `scripts/perf/budgets.mjs`'s comment.

### Chat scroll bounce under reduced motion (2026-10-16)
Area: renderer
Result: improvement (scroll correctness; frame times unchanged within noise)
Conditions: Windows, local, hidden off-screen Electron window 1100x720, synthetic 120-turn chat (about 56,000 px tall), 60 wheel notches up then 140 down at 16 ms, positions sampled once per rendered frame; `prefers-reduced-motion: reduce` emulated via CDP. Base `main` 8137d54a vs this branch, one run each, dark / light.

| Metric (reduced motion) | Before | After |
|---|---|---|
| Frames where visible content moved against the wheel, up pass | 33 / 32 | 0 / 0 |
| Pixels moved against the wheel, up pass | 5534 / 5596 | 0 / 0 |
| Frames where visible content moved against the wheel, down pass | 30 / 29 | 0 / 0 |
| Distance left to the bottom after scrolling down | 245 px / 245 px | 1 px / 1 px |
| Frame p95, up pass | 8.4 ms / 4.3 ms | 4.3 ms / 4.3 ms |

With reduced motion off, both builds measured 0 backward frames and reached the bottom (1 px). Why: the global reduce-motion rule set `transition-duration: 0.01ms` on `*`, which transitioned every property including the transcript's spacer padding; it is now `0s`. Source: the PR that adds `apps/desktop/scripts/transcript-scroll-integration.cjs`.

### #597 Completion-status fix: continuing baseline frame investigation (2026-10-16)
Area: renderer
Result: no performance improvement established (correctness fix, baseline diagnostic failure)
Conditions: same CI runner for the paired three-second profiled diagnostics, Linux / AMD EPYC 9V74 (4 threads), Chrome 155.0.8059.39, no GPU, 1440x1000, 1,000-message chat, 300 tokens/s. These short diagnostic measurements are not interchangeable with the six-second unprofiled gate.

| Metric | Before (unchanged base) | After (#597 diagnostic) |
|---|---|---|
| Streaming frame p95, profiled diagnostic | 14.0 ms | 11.8 ms |

Full head gate best p95 was **11.3 ms** across **12.2 / 11.3 / 12.1 ms** attempts, still above **10.4 ms**; all other speed/memory rows and non-performance CI checks passed. This is not evidence that status reconciliation speeds up streaming: one sequential pair, instrumentation and runner variation prevent that attribution. The change fixes contradictory Done/interrupted notices, not the frame-cost root cause. No budget changed; #544 remains open.

Sources: [PR #597](https://github.com/nekko-labs/nekko-agent/pull/597), merge `8be677fa`, [CI run](https://github.com/nekko-labs/nekko-agent/actions/runs/38835173427), [reports/traces artifact](https://github.com/nekko-labs/nekko-agent/actions/runs/38835173427/artifacts/12019456830), [#544 follow-up](https://github.com/nekko-labs/nekko-agent/issues/544#issuecomment-6206132883).

### #595 Bound streaming activity excerpt scans (2026-10-16)
Area: renderer
Result: mixed (excerpt microbenchmark improvement, no whole-frame improvement established)
Conditions: Windows, Ryzen 9 9950X3D, Node 24.1.0; microbenchmark 100,000 long-text calls per lap after warmup, five laps. Browser: headless Chrome 153.0.8010.12, TS host, no GPU, 1440x1000, 1,000-message chat, 300 tokens/s, isolated production web builds of base d9c2f11a and optimized source. One unprofiled six-second trace and one profiled three-second diagnostic per build.

| Metric | Before | After |
|---|---|---|
| Excerpt benchmark, ms per 100,000 calls (five laps) | 557.13 / 567.28 / 560.85 / 552.2 / 583.76 | 106.51 / 97.79 / 94.12 / 93.13 / 93.37 |
| Streaming frame p95, six seconds | 5.2 ms (305 frames) | 5.6 ms (329 frames) |
| Streaming frame p95, three seconds with CPU profiling | 6.3 ms (148 frames) | 6.5 ms (152 frames) |

Why: scan only enough normalized text for the excerpt plus lookahead, instead of normalizing the entire 2,000-character tail per text event. Outputs match the previous algorithm in 10,000 seeded differential cases. Saved CI profiles from #594 show compactSentence as the top named application self-time, but this local frame comparison does not establish a frame win. No budget changed; #544 remains open. Source: `scripts/bench-compact-sentence.mjs`, local `.shots/perf-head`, `.shots/profile-head`, and matching `stream-activity-base` reports/traces. This behavior-preserving refactor has no visual change and does not change SPEC requirements.

Final Linux CI follow-up: AMD EPYC 9V74 (4 threads), Chrome 155.0.8059.39, no GPU, same-runner base/head three-second profiled streaming diagnostics, 1440x1000, 1,000-message chat, 300 tokens/s. Base is unchanged `d9c2f11a`; PR head is `6f908f34`, merged as `a8e64e88`.

| Metric | Before (base diagnostic) | After (head diagnostic) |
|---|---|---|
| Streaming frame p95 | 13.8 ms | 13.9 ms |
| compactSentence CPU self-time samples | 106 | 15 |

The named helper's sampled cost fell, consistent with the microbenchmark, but the frame result is effectively unchanged and both diagnostics fail **10.4 ms**. CPU sample counts are not elapsed milliseconds or a controlled total-CPU percentage. Full six-second head gate best p95 was **12.0 ms** across **12.1 / 12.0 / 13.2 ms** attempts; all other speed/memory rows and non-performance checks passed. There is no matching unprofiled full-gate base result in this run, so do not subtract its full result from either profiled diagnostic. The excerpt optimization landed; the frame-budget problem did not close.

Sources: [PR #595](https://github.com/nekko-labs/nekko-agent/pull/595), [CI run](https://github.com/nekko-labs/nekko-agent/actions/runs/38833610415), [matched reports/profiles artifact](https://github.com/nekko-labs/nekko-agent/actions/runs/38833610415/artifacts/12018727601), [#544 results](https://github.com/nekko-labs/nekko-agent/issues/544#issuecomment-6205949101). Local benchmark reproduction: `node scripts/bench-compact-sentence.mjs`. Next: attribute the remaining script/render/style/layout/paint cost in the saved frame traces, then verify any further candidate under the unchanged gate.

### #594 Streaming baseline failure identifies an excerpt hotspot (2026-10-15)
Area: renderer investigation
Result: baseline diagnostic failure; optimization candidate identified, no runtime improvement claimed
Conditions: same Linux runner/browser for matched three-second profiled diagnostics, AMD EPYC 7763 (4 threads), Chrome 155.0.8059.39, no GPU, 1440x1000, 1,000-message chat, 300 tokens/s. Unchanged base `7c71ff25`; head diagnostic `6b9cf5e3`.

| Metric | Before (base diagnostic) | After (head diagnostic) |
|---|---|---|
| Streaming frame p95 | 11.50 ms | 12.19 ms |

Full head best p95 was **10.6 ms** across **10.6 / 12.0 / 10.8 ms** attempts, over the unchanged **10.4 ms** limit. All other speed/memory rows passed. The baseline diagnostic also failed; this does not establish zero incremental impact from #594 or provide an unprofiled full-gate base comparison. Both saved CPU profiles identified `compactSentence` as the largest named application self-time hotspot, motivating #595. #594 itself changed nav wings and creation/Focus controls, not that helper. Keep the independent UI work distinct from the later optimization.

Sources: [PR #594](https://github.com/nekko-labs/nekko-agent/pull/594), merge `d9c2f11a`, [CI run](https://github.com/nekko-labs/nekko-agent/actions/runs/38780176028), [reports/traces artifact](https://github.com/nekko-labs/nekko-agent/actions/runs/38780176028/artifacts/11995992713), [#544 investigation](https://github.com/nekko-labs/nekko-agent/issues/544#issuecomment-6198906006).

### CI gates for streaming frame and cold-switch frame raised ~4% (2026-10-15)
Area: perf harness
Result: measurement fix (budget decision, no code speed change)
Conditions: GitHub `perf` job (Ubuntu, 4 vCPU, no GPU), the runs quoted below

| Metric | Before | After |
|---|---|---|
| Streaming frame-work CI gate (p95) | 10 ms | 10.4 ms |
| Cold-switch frame CI gate (p95) | 25 ms | 26 ms |

Why: Philip's decision. The streaming row failed on unchanged `main` at random: run 38710979506 (1dfe0e60) measured p50 7.6 / p95 10.1 / max 11.8 ms over 175 frames, while run 38706570615 (a88c1f9b) passed (#544 lists more). The cold-switch row: PR #578's run 38719225639 measured p95 per attempt 26.3 / 25.4 / 25.7 ms, while main runs 38704916823 and 38710979506 measured 23.1 / 23.5 / 23.2 and 22.7 / 22.8 / 23.4 ms. So the new gate admits #578's change without resolving whether it slows a cold switch by 2-3 ms; that comparison is still open on #578. Product targets (4 ms, 8.3 ms) are unchanged. Source: this PR.

### CI cache and stale-run optimization (2026-10-15)
Area: CI build. Result: baseline measured; post-change savings unverified.
Conditions: GitHub-hosted runners, one successful CI run [38608506782](https://github.com/nekko-labs/nekko-agent/actions/runs/38608506782), step timestamps from the Jobs API.

Baseline: required Linux build job 220 s, uncached debug daemon build 86 s; perf job 388 s, release daemon build 89 s, speed contract 250 s; Windows daemon job 450 s, cargo tests 232 s. These are observations from one run, not controlled before/after measurements.

Changes: cache the required debug Rust build; cancel superseded PR runs only; give the app and relay Docker builds distinct BuildKit cache scopes. Keep every test, platform and performance budget unchanged. npm caching and current Action major versions are already present. Cache-miss versus warm-cache timing and actual runner-minute savings remain to be measured after hosted runs. No visual or application behavior change.


### Android reconnect on network change (2026-10-14)
Area: mobile app
Result: improvement
Conditions: headless Android emulator (Pixel_10_Pro AVD, API 37.2) on an Apple Silicon Mac, debug sandbox build, local relay on the host, airplane mode toggled with `cmd connectivity airplane-mode`, time from airplane-off until the app's banner read "online" polled through uiautomator (adds ~0.5–1 s to every reading).

| Metric | Before | After |
|---|---|---|
| Back online after 8 s offline (3 runs) | 6.3 s, 6.3 s, 6.3 s | 4.1 s, 4.2 s, 4.2 s |
| Back online after 40 s offline | 21.5 s, 26.6 s | 4.4 s, 4.6 s, 4.7 s |

Why: a default-network callback now redials as soon as a network is back, instead of waiting out the client's exponential backoff (up to 30 s). Source: the Android background-connection PR.

### #514 Current-main gate and checkout attribution repair (2026-10-13)
Area: renderer, perf harness. Result: failed gate remains unresolved; measurement provenance fix, no measured runtime improvement.
Conditions: run 38382178477, job 115245050089, Ubuntu / AMD EPYC 7763 (4 threads), Chrome/154.0.8037.97, production web + optimized release nekkod, 1440x1000, no GPU, 1,000-message chat, 300 tokens/s. Logs establish actual head checkout `b4b976650cc99f9cef333fb5bea23794c879c76b` (07c18568 merged into bdd75023) and unchanged base `bdd75023c313f4cad206851c75f52136558f512a`. All reports inherited the merge GITHUB_SHA, including base. The harness now records actual APP_ROOT `git rev-parse HEAD` as `git` and inherited SHA separately as `workflowGit`, with source archives reported unknown and unit coverage. This changes attribution only, not sampling or budgets.

Full six-second gate: stream p95 **10.48 / 10.48 / 10.6 ms** across three attempts, all fail unchanged **10 ms**. Selected row: p50 **7.86 ms**, p95 **10.48 ms**, p99 **12.69 ms**, max **12.7 ms**, mean **8.03 ms**, **193 frames**, **26%** busy. Other selected p95 rows pass: composer **18 ms**, terminal **6.2 ms**, warm switch **15.6 ms**, cold frame/history **22.7 ms**. Memory passes: clipped-layer ratio **0**, tiles **189.7024688720703 MB**, heap **0.023772239685058594 MB/lap**, nodes/listeners **0/lap**. Selected rows are best per metric, not one common attempt; raw samples in the report are not necessarily the selected attempt.

Sequential head then base diagnostics use one three-second `--quick --only frames --profile --timeline` measurement each, required release daemon on both. The head additionally retains `--dump-trace`; unchanged base does not support that retained-trace option, but both contain profile traces. Exact JSON values (base -> head): p50 **9.38 -> 8.72 ms**, p95 **13.09 -> 12.02 ms**, max/p99 **102.67 -> 124.46 ms**, mean **10.48 -> 10.11 ms**, frames **87 -> 93**, busy **30% -> 30%**. Both fail. The head/base order is important: head is 12.02, not 13.09. These single profiled short samples prove a diagnostic miss on base, not an unprofiled full-gate baseline or causal improvement.

CrRendererMain trace duration totals in ms, base -> head (nested spans overlap): FunctionCall **206.850 -> 208.105**, FireAnimationFrame **98.044 -> 100.545**, Paint **143.881 -> 154.795**, UpdateLayoutTree **117.638 -> 122.032**, Layout **70.010 -> 71.693**, PrePaint **62.524 -> 65.781**, Layerize **65.119 -> 64.100**. Paint counts **1134 -> 1141**, layout **138 -> 148**, style **177 -> 198**, rAF **88 -> 94**. Largest renderer tasks **95.487 -> 116.576 ms** contain DevToolsSession receives **95.473 -> 116.565 ms**, consistent with instrumentation overhead; the command is not identified, so profiler-start attribution is not proven. No gate samples are excluded.

CPU self samples: idle **2025.384 -> 2013.009 ms**, program **955.207 -> 994.087 ms**, compactSentence **10.588 -> 12.771 ms**, ws.onmessage **7.158 -> 5.737 ms**. Shared script/render/layout/paint work persists on both. Avoidable excerpt compaction remains a candidate, not evidence that notification scope causes the miss or that removing it would pass. No speculative renderer fix, benchmark rerun or threshold relaxation was made. Next: matched full-duration timeline-only baseline/head measurements on a suitable runner to separate instrumentation from sustained work, then unit-backed causal optimization and the unchanged hosted gate.

Sources: [run](https://github.com/nekko-labs/nekko-agent/actions/runs/38382178477), [artifact 11803884737](https://github.com/nekko-labs/nekko-agent/actions/runs/38382178477/artifacts/11803884737), downloaded `.shots/perf-07/` JSON, traces and CPU profiles, `.shots/514-perf-latest.log` (untracked). No new before/after runtime measurement exists for the attribution repair.

### #514 Matched Linux release-daemon streaming attribution (2026-10-13)
Area: renderer, perf harness. Result: existing baseline diagnostic failure; full gate still failed, no improvement established.
Conditions: Actions run 38375945871, PR head `99ddc95a8648e3e8c9d9fbdf9c118684a8140e47`, Ubuntu shared runner, AMD EPYC 7763 (4 threads), Chrome/154.0.8037.97, 1440x1000, GPU disabled, 1,000-message chat, 300 tokens/s. Logs verify the full gate and head diagnostic actually checked out merge `34dcf477897f258cca86eeb0931c1be58eab4d6f` (head into base `76c2db7be45182e69b8ffd9cfd7838b3b641e770`). The base worktree log says `HEAD is now at 76c2db7 Fix composer overflow and compact live subagent activity (#515)`. Both builds finished the optimized release profile and both diagnostics logged `engine: nekkod`. The base JSON's `git: 34dcf477...` is inherited GITHUB_SHA, not its actual checkout.

Full gate: three 6s attempts, stream-frame-work p95 **10.35 / 10.85 / 11.22 ms**, all fail the unchanged **10 ms** gate. Best row p50 **7.8 ms**, p95 **10.35 ms**, max **13.53 ms**, mean **7.96 ms**, n **198**, main-thread busy **26%**. The Markdown rounds this p95 to 10.3 ms. Other final speed rows pass: composer p95 **20.8 ms** (attempts **20.8 / 25.5 / 25 ms**, so one attempt fails); terminal **6.1 ms** (6.1 / 6.5 / 6.6); warm switch **15.9 ms** (22.7 / 15.9 / 15.9, first attempt fails); cold first frame and history each **22.3 ms** (24.9 / 22.3 / 23.9). Memory rows all pass: worst clipped layer **0**, compositor tiles **197.31 MB**, retained heap **0.08 MB/lap**, DOM nodes **0/lap**, listeners **0/lap**. These final rows select the best attempt per metric, not a single all-passing attempt.

Matched diagnostics: head then base, one 3s `--quick --only frames --profile --timeline --dump-trace --no-gpu` run each, release daemon, all other contracts skipped. Exact JSON measurements:

| Metric | Base 76c2db7b | Merge head 34dcf477 |
|---|---|---|
| Stream frame work p50 | 9.66 ms | 9.1 ms |
| Stream frame work p95 | 14.8 ms | 13.2 ms |
| Stream frame work max | 108.18 ms | 105.37 ms |
| Stream frame work mean | 11.08 ms | 10.51 ms |
| Frames | 89 | 92 |
| Main-thread busy | 32% | 31% |

Both diagnostics fail. This proves a failure exists on the current base under diagnostic conditions, not that the unprofiled full-gate miss is entirely baseline or that head improved performance. Single sequential samples, profiling overhead, 3s versus 6s windows and different fixture history prevent causal subtraction; no base full-gate measurement is supplied.

Streaming trace main-thread duration totals, base -> head (ms, nested spans overlap and must not be summed): FunctionCall **226.541 -> 214.243**, FireAnimationFrame **100.165 -> 103.502**, Paint **160.962 -> 155.548**, UpdateLayoutTree **125.467 -> 122.904**, Layout **76.579 -> 77.041**, PrePaint **69.414 -> 66.857**, Layerize **82.252 -> 77.948**. Paint events **1154 -> 1125**, layout events **141 -> 146**, style events **186 -> 190**, rAF callbacks **90 -> 93**. Shared script/rAF and rendering work dominates the actionable categories, not a new head-only callback. Largest RunTask **100.604 -> 98.307 ms** contains a **100.593 -> 98.297 ms** `blink.mojom.DevToolsSession` receive; this is consistent with profiler/CDP overhead, but the trace does not identify the command, so attribution to Profiler.start/stop is not proven. Do not interpret the ~105-108 ms frame maxima as established product stalls.

CPU self samples are mostly `(program)` (**1071.275 -> 1007.955 ms**) and `(idle)` (**1923.729 -> 1973.734 ms**), not attributable JS functions. Largest named JS self sample is `compactSentence` (**6.382 -> 12.232 ms**), followed by `ws.onmessage` (**5.628 -> 6.608 ms**), with React traversal, streaming tick and stick-to-bottom/resize callbacks also present. `liveRuns.ts` folds subagent activity for every event, and `subagentActivity.ts` recompacts a bounded 2,000-character text tail on every text delta even for ordinary chats. That is avoidable candidate work, but already exists in this base (#515), is not the dominant total cost, and does not prove it causes the gate miss.

Why/attribution: comparing verified base to PR head shows no change to ChatPane, liveRuns, subagentActivity, store or daemon turn streaming. Notification visibility subscriptions are Electron-only; the browser policy is moved without a new streaming renderer loop. Grid/picker changes are outside this single-chat fixture. Usage-summary changes are not shown to run per text delta. The harness change retains an already collected trace after tracing ends and hides Windows server children; the full Linux gate sampling/budgets are unchanged. No measured head-specific causal regression is established, and the original gate remains a release blocker, not ready.

Cheapest next steps: fix report provenance to record actual `git rev-parse HEAD` separately from workflow GITHUB_SHA; analyze existing per-frame trace intervals to locate style/layout/paint roots and exclude identified DevTools tasks only in an explanatory diagnostic, never silently in the gate. A focused unit-backed candidate is avoiding repeated child-activity excerpt compaction for ordinary non-child streams while preserving child-event behavior. It cannot be claimed to resolve this miss without measurement. Before a broader renderer fix, an authorized later timeline-only matched full-duration base/head diagnostic would distinguish profiler artifacts from sustained rendering cost; no benchmark was rerun here, no budget changed, and no sensitive native desktop probe was touched.

Sources: [Actions run 38375945871](https://github.com/nekko-labs/nekko-agent/actions/runs/38375945871), full checkout/build/diagnostic job logs and local untracked `.shots/ci-99-failed.log`, `.shots/perf-99/perf-report.{json,md}`, `.shots/perf-99/profile-{base,head}/{perf-report.json,trace.json,streaming.cpuprofile}`. Read-only artifact analysis; no commits or push.

### #514 Background notifications and panels: failed gate investigation (2026-10-13)
Area: renderer, perf harness. Result: mixed (diagnostic latency comparison; stream failure attribution unresolved)
Conditions: same GitHub Actions `ubuntu-latest` perf job, AMD EPYC 7763
64-Core Processor (4 threads), Linux, 16 GB RAM, headless Chrome/154.0.8037.97,
web production build with release `nekkod` (confirmed in both diagnostic logs),
1440 x 1000 viewport at device scale 1. Base and head diagnostics used identical
`--quick --only latency --profile --timeline --no-gpu` options, one attempt each,
a scripted 300 tokens/s reply of 7,000 tokens, a 1,000-message chat and twelve
400-message chats, 40 composer keys at 45 ms spacing, 30 terminal keys, 10 warm
switches and one cold cycle (11 samples). Head ran first, then base after its
separate dependency install and production/release builds; these are sequential
profiled diagnostics, not simultaneous or unprofiled full-gate measurements.

Before is actual unchanged base `bf494d77a57655c51b4c32030c826e4acae837fc`.
After is CI merge `8d339052ba01d220341fce4ee767cdcb3676e018`, merging PR head
`7f19d0768b4353b272080b938af08ae80715f73d` into that base. Both diagnostic JSON
reports incorrectly label `git` with the merge SHA: `run.mjs` records inherited
`GITHUB_SHA`, not the worktree revision. The CI checkout/worktree logs establish
the actual base; its release daemon build succeeded, with no engine fallback.

| Metric (diagnostic latency) | Before (base) | After (head merge) |
|---|---|---|
| Composer keypress p50 / p95 / max, n=40 | 13.5 / 26.6 / 30.4 ms | 14.6 / 22.5 / 27.9 ms |
| Terminal keypress p50 / p95 / max, n=30 | 5.1 / 5.9 / 6.1 ms | 4.8 / 6.7 / 6.8 ms |
| Warm switch p50 / p95 / max, n=10 | 16.4 / 21.6 / 21.6 ms | 18.9 / 23.8 / 23.8 ms |
| Cold frame/history p50 / p95 / max, n=11 | 25.3 / 28.9 / 28.9 ms | 26.6 / 29.5 / 29.5 ms |
| Browser frame wake p50 / p95 | 0.2 / 0.5 ms | 0.3 / 0.6 ms |
| Stream main-thread frame work | Not measured (`--only latency`) | Not measured (`--only latency`) |

Why: #514 moves Electron native notification ownership into main and changes
wall picker/usage panels. The diagnostics are mixed: base composer p95 misses
25 ms; both warm-switch p95 values miss 20.8 ms and both cold-frame p95 values
miss 25 ms. Cold-history p95 passes its separate 250 ms gate. These misses on
unchanged base support pre-existing latency sensitivity, not a clean pass or
proof that the changed renderer has no regression. Matching CPU profiles and
timeline traces show common React/rendering work: typing `renderWithHooks` self
time is 19.2 ms on each; warm-switch Paint totals are 956.3 / 953.4 ms and
cold-switch Paint totals 1106.3 / 1110.6 ms (base/head). These are whole diagnostic
trace totals with nested events overlapping, not per-frame gate measurements.
No clear new changed-code hotspot was established. Electron main/preload paths
are not exercised by the web gate; the new picker is conditional on opening it,
while shared renderer/usage changes remain plausible indirect contributors.

The original full gate in run **38359023328 remains failed**. Its only failed
row is stream main-thread work at 300 tokens/s: p50 7.9 ms, p95 **11.0 ms**,
max 38.0 ms, n=189 over 6s, against a **10 ms CI gate** (4 ms SPEC target).
All three attempt p95 values miss: **11.5 / 11.2 / 11.0 ms**. Other full-gate
p95 values pass: composer 20.1 ms, terminal 6.2 ms, warm switch 16.8 ms,
cold frame/history 24.4 ms; all memory checks pass. The latency-only diagnostics
skip this failing metric and contain no dedicated streaming profile/trace, so
they cannot establish whether its overrun exists on unchanged base.

Later run **38360444132**, PR head `0f35af4c9187ccc0dbca7c597fd488357d4cd38a`
(CI merge `876c817` into the same base), has a **successful perf job**, not a
successful overall CI run (build and macOS daemon jobs failed). Its logs report
the same CPU/thread count, Linux, browser, daemon and full-gate command
`--attempts 3 --no-gpu`; it stopped after two measurements and reports each row's
best attempt. Stream p95 was **10.3 / 9.6 ms**, with selected p50 7.4 ms,
p95 9.6 ms, max 46.4 ms, n=193. Selected p95 values: composer 19.1 ms,
terminal 5.7 ms, warm switch 15.4 ms, cold frame/history 23.1 ms. The intervening
commit changes only native-notification verification/setup scripts, not runtime
renderer or perf code. This supports run variability as a plausible explanation,
not a measured causal improvement or retroactive pass for the earlier run.

Limitation / next action: attribution of the original stream overrun remains
unverified. If investigating further, measure the unchanged base and failed head
with matching full streaming conditions, including the vsync-paced browser,
and retain dedicated streaming traces/profiles for both. Do not substitute the
quick latency diagnostics, relax budgets, or rerun blindly to erase the failure.
No new benchmarks were run for this investigation.
Source: [#514](https://github.com/nekko-labs/nekko-agent/pull/514),
[failed run 38359023328](https://github.com/nekko-labs/nekko-agent/actions/runs/38359023328),
[latest perf job](https://github.com/nekko-labs/nekko-agent/actions/runs/38360444132/job/115173108735),
and its preceding run's saved `.shots/perf-prev/perf-report.{md,json}`,
`profile-base/` and `profile-head/` reports, CPU profiles and timeline traces.

### #516 Group drag fix: CI latency diagnostics (2026-10-13)
Area: renderer / perf harness. Result: inconclusive, mixed diagnostic results.
Conditions: GitHub Actions Ubuntu shared runner, CI run 38378954525 attempt 1. Same-run head/base diagnostics used `--quick --only latency --profile --timeline --no-gpu`; 40 composer samples, 10 warm switches, 11 cold switches. Profiling differs from the full gate, so these are not proof of a regression or improvement.

| Diagnostic p95 metric | Unchanged base | PR head |
|---|---|---|
| Composer keypress to paint | 22.0 ms | 25.1 ms |
| Warm chat switch | 26.8 ms | 22.3 ms |
| Cold chat frame painted | 28.4 ms | 26.4 ms |

The full head gate's best streaming frame-work p95 was 10.4 ms against a 10 ms gate (198 samples). The latency-only base diagnostic skips this metric, so no matched base number is available. Both base and head diagnostics missed warm/cold switch budgets. A single failed-job rerun was requested to distinguish runner variability; no budgets were relaxed. The group-drag change does not alter streaming logic, but causality remains unverified. Source: [PR #516](https://github.com/nekko-labs/nekko-agent/pull/516), [CI logs](https://github.com/nekko-labs/nekko-agent/actions/runs/38378954525/job/115234283340).

### #512 Transcript identity lookup and failed stream diagnostics (2026-10-13)
Area: renderer, perf harness. Result: improvement (projection), hosted failure unresolved
Conditions: Windows, Ryzen 9 9950X3D, Node 24.1.0; projection benchmark uses 1,000 alternating messages, 100 warm-up batches then 1,000 samples of ten folds each. Streaming uses HeadlessChrome/151.0.7922.34, mandatory release nekkod built from this branch (same daemon for all three renderer variants), 1440x1000, no GPU, 300 tokens/s, six seconds, one run per variant.

| Metric | Main base 76c2db7 | Original head a4e4fd1 | Set lookup |
|---|---|---|---|
| Projection p50 | 0.08179 ms | 0.18688 ms | 0.10798 ms |
| Projection p95 | 0.09720 ms | 0.21491 ms | 0.15754 ms |
| Streaming frame work p50 | 2.93 ms | 3.54 ms | 2.95 ms |
| Streaming frame work p95 | 4.68 ms | 5.36 ms | 5.19 ms |
| Streaming frames | 359 | 348 | 354 |

Why: the Q/A display-only classification scanned the entire history with `includes` for each row. One identity Set removes that quadratic work without changing rows or persisted/model history. Local streaming passes do not establish a hosted fix or statistical significance. No visual change; no spec update needed for this behavior-preserving optimization.

Hosted run 38376729418 on Linux EPYC 7763 / Chrome 154 recorded streaming p95 **10.98 ms**, attempts **10.98 / 11.17 / 11.14 ms**, against the unchanged **10 ms** gate (194 frames, p50 8.19 ms, p99 11.92 ms, max 11.99 ms). Its uploaded base/head diagnostics skipped streaming (`--only latency`), so no comparable hosted baseline exists. Those profiler-on latency figures are not the failing metric. Reuse #514's diagnostic approach: profile `--only frames` on head and unchanged base, require release nekkod on both, and preserve the original gate result. Do not attribute the whole failure to projection overhead without those profiles.

Sources: [#512](https://github.com/nekko-labs/nekko-agent/pull/512), [failed hosted job](https://github.com/nekko-labs/nekko-agent/actions/runs/38376729418/job/115226874290); local `.shots/bench-{base,before,after}.json` and `.shots/stream-{base,before,after}/perf-report.json` (untracked). Normal Playwright Chromium failed CDP startup locally; dedicated headless shell supplied the matched measurements. Owned failed-launch process trees and scratch profiles were cleaned up.

### #503 npm install at the start of npm run dev (2026-10-13)
Area: dev build. Result: regression (deliberate, small)
Conditions: Windows, warm npm cache, nothing to install

| Metric | Before | After |
|---|---|---|
| Added to every `npm run dev` | 0 s | 1.6 s ("up to date in 1s") |

Why: a pull that changed dependencies should never launch against stale
`node_modules`; the no-op cost was judged worth it.
Source: [#503](https://github.com/nekko-labs/nekko-agent/pull/503).

### #490 Faster npm run dev (2026-10-12)
Area: dev build. Result: improvement
Conditions: Windows, warm tree, RTX 5090 / Ryzen 9 9950X3D box

| Metric | Before | After |
|---|---|---|
| Pre-launch build, nothing changed | ~17 s | 3.9 s |
| `electron-vite build` (removed from dev) | 13.4 s | 0 s |
| Rebuild after a one-file `nekkod` change | 60 s | 8.8 s |
| First build of the new `dev-daemon` profile (one time) | n/a | ~75 s |

Why: dev ran a production `electron-vite build` that `electron-vite dev` then
redid, and compiled `nekkod` with thin LTO. Dev now skips the desktop bundle and
builds the daemon in a `dev-daemon` profile (no LTO, incremental, 256 codegen
units). Source: [#490](https://github.com/nekko-labs/nekko-agent/pull/490).

### #488 Smaller Windows installer (2026-10-12)
Area: packaging. Result: improvement

| Metric | Before | After |
|---|---|---|
| Raw size (DirectML.dll on demand) | +18 MB | 0 |
| Installer size | | about -8.8 MB |
| On-demand DirectML fetch | n/a | 18,527,776 bytes in 0.8 s (range requests) |

Rejected: `opt-level = "s"` took `nekkod` from 49 to 41 MB but saved only about
1.7 MB compressed and slowed the daemon. The "15-20% faster" CUDA claim is
explicitly unmeasured (T190).
Why: DirectML is delay-loaded and fetched when first needed.
Source: [#488](https://github.com/nekko-labs/nekko-agent/pull/488).

### #480 Engine and perf integration (2026-10-12)
Area: renderer, perf harness. Result: mixed

| Metric | Value |
|---|---|
| Local frame work p95 | 4.4 ms |
| Beam writes | 12 per second (from the 30 Hz tick) |
| Windows terminal p95 (budget 20.8 ms) | 58.1 ms; unchanged relay branch 61.9 ms |

The Windows/ConPTY overrun is a known, pre-existing limitation; the hosted Linux
gate passed. Source: [#480](https://github.com/nekko-labs/nekko-agent/pull/480).

### #475 Context panel into nekkod, PF14 (2026-10-12)
Area: engine daemon. Result: improvement

| Metric | Before | After |
|---|---|---|
| `context:preview` p50 | 1.73 ms | 0.75 ms |
| Previews served in the same time | 10,598 | 23,838 |

Source: [#475](https://github.com/nekko-labs/nekko-agent/pull/475).

### #468 Git status and design board into nekkod, PF14 (2026-10-12)
Area: engine daemon. Result: mixed

| Metric | Before | After |
|---|---|---|
| `design:get`, host busy | 315 ms | 1.0 ms |
| `gitStatus`, host busy (p95) | 758 ms (1455) | 298 ms (498) |
| `gitStatus`, idle | 27 ms | 35 ms (worse) |

Source: [#468](https://github.com/nekko-labs/nekko-agent/pull/468).

### #461 Decoration clock (2026-10-12)
Area: renderer. Result: mixed, mostly improvement
Conditions: Ubuntu 24.04 container, 4 CPUs, Chrome 155, no GPU; p95 per attempt

| Metric | Before | After |
|---|---|---|
| Stream | 7.0 / 7.3 ms | 6.3 / 7.0 ms |
| Composer | 11.3 / 15.1 ms | 9.2 / 11.6 ms |
| Terminal | 5.6 / 6.5 ms | 4.8 / 5.5 ms |
| Warm switch | 9.8 / 9.9 ms | 10.4 / 10.4 ms (slightly worse) |
| Cold switch | 14.8 / 20.7 ms | 13.0 / 18.5 ms |

Why: looping decorations step on a 30 Hz clock instead of every frame. An
earlier attempt, reverted by #438, had looked bad (warm 18-19 ms, terminal 25-36
ms), but that was the harness artifact fixed in #460. Source: commit `a5aca024`.

### #460 Perf harness frame pump (2026-10-12)
Area: perf harness. Result: measurement fix

| Metric | Without pump | With pump |
|---|---|---|
| Bare page, click to paint p50/p95 | 16.5 / 17.3 ms | 0.7 / 0.8 ms |
| Warm switch p95 (container, #438 clock) | 18.9 ms | 10.4 ms (22.5 in one slow burst) |
| Cold switch p95 | 18.7 ms | 13.0 / 19.9 ms |
| Terminal p95 | 37.2 ms | 4.8 / 5.1 ms |

Why: after an empty frame Chromium waits for the next 60 Hz tick, so a page with
nothing animating measured up to a full frame slower than it is. The harness now
runs a 1 px compositor animation while a sample is in flight. Lesson: part of the
long warm-switch fight was the ruler, not the app. Source: commits `c8de287b`,
`f8e00208`.

### #459 Files, memory and workspace index into nekkod, PF14 (2026-10-12)
Area: engine daemon. Result: improvement. Medians.

| Metric | Before (idle / busy) | After (idle / busy) |
|---|---|---|
| `file:read` | 1.3 / 264 ms | 0.6 / 0.7 ms |
| `dir:list`, busy | 263 ms | 1.7 ms |
| `workspace:files`, busy | 262 ms | 1.5 ms |
| `workspace:search` | 69.6 / 325 ms | 28.6 / 33.4 ms |
| `workspace:index` | 106 / 377 ms | 48.8 / 58.7 ms |

Source: commit `16ef4180` (numbers in `a2dc47f0`, `25cc07b5`).

### #451 GPU and system stats into nekkod, PF14 (2026-10-12)
Area: engine daemon. Result: improvement. Host busy, medians.

| Metric | Before | After |
|---|---|---|
| `gpu:stats` (p95) | 732 ms (981) | 55 ms (117) |
| `system:stats` | 249 ms | 1.8 ms |
| `machine:readiness` | 1103 ms | 423 ms |
| `machine:readiness`, idle | 442 ms | 391 ms |

Source: [#451](https://github.com/nekko-labs/nekko-agent/pull/451).

### #444 Auto-title and queue drain into nekkod, PF14 (2026-10-11)
Area: engine daemon. Result: improvement

| Metric | Before | After |
|---|---|---|
| Done to follow-up's first text, idle | 23 ms | 21 ms |
| Same, host busy | 1101 ms | 790 ms |

Source: [#444](https://github.com/nekko-labs/nekko-agent/pull/444).

### #442 Chat turns into nekkod, PF14 (2026-10-11)
Area: engine daemon. Result: mixed
Conditions: fake bench, 10 turns per route, host busy unless noted

| Metric | Before | After |
|---|---|---|
| Approve to result | 451 ms | 5.1-5.8 ms |
| Approve answered | 450-451 ms | 1.0-1.3 ms |
| First text | 1221-1480 ms | 1048-1268 ms |
| Approve to result, idle | 2.5 ms | 5.6-6.2 ms (about 3 ms slower) |

Source: [#442](https://github.com/nekko-labs/nekko-agent/pull/442).

### #439 Local Web UI behind nekkod (2026-10-11)
Area: engine daemon. Result: mixed

| Metric | Before | After |
|---|---|---|
| Windows terminal keypress to paint p50/p95 | 16.7 / 18.2 ms | 17.3 / 18.5 and 17.1 / 18.1 ms (no change) |
| Linux terminal p50/p95 | 4.9 / 5.7 ms | 4.1 / 4.9 ms |
| Linux echo | 2.4 ms | 1.4 ms |

First text 39-48 ms. The perf job was red (warm 27.9, cold 26.2 ms), as was
main. Source: [#439](https://github.com/nekko-labs/nekko-agent/pull/439).

### #438 Warm switch as a visibility flip (2026-10-11)
Area: renderer. Result: mixed, mostly improvement

CI, EPYC 9V74, p95 per attempt:

| Metric | Before | After |
|---|---|---|
| Warm switch | 26.5 / 25.3 / 24.5 (fail) | 15.1 / 13.1 ms |
| Cold frame | 25.4 / 23.8 / 24.4 | 19.6 / 19.7 ms |
| Composer | 23.1 / 25.9 / 25.2 | 22.8 / 23.1 ms |
| Stream frame work | 9.0 / 8.5 / 8.6 | 12.6 / 9.8 ms (worse) |
| Terminal | 6.2 / 6.3 / 5.7 | 7.7 / 6.4 ms |

On EPYC 7763 stream frame work failed its gate of 10 (11.0 / 10.8 / 10.5).
Locally (3 alternating runs, p50/p95): warm 11.3/15.1 to 7.1/8.6 ms, cold
11.0/13.5 to 10.2/11.6, composer 6.1/8.9 to 5.2/7.7, stream 4.1/5.6 to 3.8/5.1.
Tile memory 444-473 MB to 140-250 MB.
Why: settings-scoped subscriptions, and no slide animation leaving Focus.
Source: [#438](https://github.com/nekko-labs/nekko-agent/pull/438).

### #421 Memory contract in the perf job (2026-10-10)
Area: perf harness. Result: new gate

| Metric | Value | Gate |
|---|---|---|
| Worst animated layer | #419's beam 9.6x; current main 0x | 2x |
| Tile memory | ~160-245 MB | 320 MB |
| Leaks | ~0.1 MB / 0 / 0 | |

Cleanup also found 324 stale browser profiles (3 GB) in TEMP.
Source: [#421](https://github.com/nekko-labs/nekko-agent/pull/421).

### #419 Working beam GPU layer (2026-10-10)
Area: GPU/memory. Result: improvement
Conditions: CDP LayerTree, 150% scaling

| Metric | Before | After |
|---|---|---|
| Layer per working wall window | 4194x4194 device px (~70 MB) | 2100x1350 (~11 MB) |

Why: the beam rotated a square `2 * max(w, h)` on a side.
Source: [#419](https://github.com/nekko-labs/nekko-agent/pull/419).

### #406 Avoid workspace work on switch (2026-10-09)
Area: renderer. Result: no effect / regression
Conditions: M1 Max, headless Chrome 149, no GPU, quick run

| Metric | Before | After |
|---|---|---|
| Warm switch p95 | 11.5 ms | 14.9 ms (worse) |
| Cold switch p95 | 15.6 ms | 14.0 ms |

The shared CI failures it targeted (head warm/cold p95 on #394, #396, #399,
#400, #401: 28.9/28.1, 27.0/27.1, 28.2/26.7, 28.6/27.8, 26.8/25.7) were not
resolved; "no performance win" was established.
Source: [#406](https://github.com/nekko-labs/nekko-agent/pull/406),
`reports/shared-perf-gates.md`.

### #405 Stepped working animations (2026-10-09)
Area: renderer, GPU/energy. Result: improvement
Conditions: macOS Apple Silicon, average CPU over 6 s. Starting point: Energy
Impact 52, GPU near 66%.

| Scenario | GPU process before | after | Renderer before | after |
|---|---|---|---|---|
| Composer beam | 14.0% | 3.2% | 2.6% | 1.3% |
| 3 wall beams | 24.3% | 3.5% | 3.1% | 1.3% |
| 3 status rockets | 14.3% | 3.5% | 13.6% | 5.9% |
| Needs-you glow | 21.1% | 3.7% | 9.9% | 4.4% |
| Busy wall | 22.5% | 7.8% | 14.4% | 7.4% |
| Busy wall, app unfocused | 22.5% | 0.1% | 14.4% | 0.0% |

CI perf failed on EPYC 7763 (warm 27.0 vs 20.8, cold 25.8 vs 25).
Why: `steps()` timing and pausing animations when unfocused.
Source: [#405](https://github.com/nekko-labs/nekko-agent/pull/405).

### #399 Switch perf investigation (2026-10-09)
Area: renderer. Result: no effect (no fix found)

Head CI p95: warm 26.7 (gate 20.8), cold frame 26.4 (gate 25), stream 9.9 (gate
10). Profiled quick runs, head vs base: warm 29.3 vs 41.7, cold 33.2 vs 32.4 ms.
The slow tails were not attributed to the PR.
Source: `reports/pr399-switch-perf-investigation.md`.

### #395 Stop wall windows re-rendering (2026-10-08)
Area: renderer. Result: improvement
Conditions: local, Chrome for Testing 149, 40 warm switches; CI baseline was
~14 ms of script per switch (~9 ms React, ~3 ms commit)

| Metric | Before | After |
|---|---|---|
| `ChatPaneImpl` per switch | 0.73 ms | 0.17 ms |
| `CommandWall` | 0.57 ms | 0 ms |
| `McpMenu` | 0.18 ms | 0 ms |
| Cold switch script | 4.7 ms | 3.1 ms |

Local warm/cold p95 16.7/15.2 ms; CI not yet known to pass at merge.
Source: [#395](https://github.com/nekko-labs/nekko-agent/pull/395).

### #389 Warm-switch gate on shared runners (2026-10-08)
Area: perf harness. Result: no effect

The warm-switch gate (20.8 ms) "failed in 28 of the last 40 runs"; the runner
measured 18 to 25 ms. Budgets were deliberately not loosened.
Source: [#389](https://github.com/nekko-labs/nekko-agent/pull/389).

### #378 macOS memory accounting (2026-10-08)
Area: GPU/memory. Result: measurement fix

| Metric | Before | After |
|---|---|---|
| Memory used, same Mac | "roughly 59 GiB" (Activity Monitor: ~35 GB) | 34677 MiB of 65536 MiB |

Why: count anonymous minus purgeable, plus wired and compressor (vm_stat),
instead of total minus free. Source:
[#378](https://github.com/nekko-labs/nekko-agent/pull/378),
`reports/usage-memory-savings-investigation.md`.

### #370 Composer sizing layout work (2026-10-07)
Area: renderer. Result: unmeasured after

Motivated by the post-#367 CI misses: streaming 13.4 ms (gate 10), warm switch
35.1 ms (20.8), cold frame 33.4 ms (25), and warm `getBoundingClientRect` self
time 73.8 ms vs 3.0 ms on base. No after numbers were recorded.
Source: [#370](https://github.com/nekko-labs/nekko-agent/pull/370).

### #342 Faster renderer builds (2026-10-06)
Area: dev build. Result: improvement
Conditions: paired Windows renderer builds

| Metric | Before | After |
|---|---|---|
| Renderer build | 12.64 s | 10.30 s (18.5% faster) |
| Lazy ELK chunk | | +38,144 bytes (+1.1%) |

Why: stop tree-shaking ELK's prebundled layout engine.
Source: [#342](https://github.com/nekko-labs/nekko-agent/pull/342).

### #302 Command Center responsiveness (2026-10-04)
Area: renderer. Result: mixed (switches within noise)
Conditions: headless Edge, no GPU, 58 real sessions, medians of 8-9 switches

| Metric | Before | After |
|---|---|---|
| Open chat from the wall, idle / 4 streams | 40 / 56 ms | 40 / 64 ms |
| Newest reply in view | 87 ms | 53 ms |
| Back to the wall | 88 / 104 ms | 80 / 104 ms |
| Status on the first frame | 0 of 4 | 4 of 4 |

A reverted experiment made returning to the wall faster (88 to 48 ms) but the
newest reply slower (87 to 148 ms).
Source: [#302](https://github.com/nekko-labs/nekko-agent/pull/302).

### #285 Perf harness: a third attempt (2026-10-03)
Area: perf harness. Result: harness change

CI moved from two attempts to three because "a cold-switch budget was missed by
0.1 ms". Source: [#285](https://github.com/nekko-labs/nekko-agent/pull/285).

## 2026-09

### #239 File and shell tools in nekkod (2026-09-30)
Area: engine daemon. Result: mixed
Conditions: warm grep over 3,000 files, 3 runs

| Metric | TS host | Daemon |
|---|---|---|
| Grep, idle | 98 ms | 84-86 ms |
| Grep, host busy | 98-99 ms | 116-125 ms (worse) |
| Regex with no match | | 185 ms (still slower in Rust) |

The first Rust version was "2 to 3 times slower" than Node until a substring fast
path, one open per file and a whole-file UTF-16 regex.
Source: [#239](https://github.com/nekko-labs/nekko-agent/pull/239).

### #235 Chat replies on the Rust loop (2026-09-30)
Area: engine daemon. Result: no effect ("about the same"), 3 turns each

| Metric | TS | Daemon |
|---|---|---|
| First text p50, idle | 843 ms | 714 ms |
| First text p50, busy | 710 ms | 729 ms |
| Gap p50, busy | 7 ms | 4 ms |
| Gap max, idle | 42 ms | 39 ms |

Source: [#235](https://github.com/nekko-labs/nekko-agent/pull/235).

### #231 Providers in Rust (2026-09-30)
Area: local inference. Result: smoke test, no comparison

148 tok/s decode, 218 tokens, Gemma 4 12B on llama.cpp b11011.
Source: [#231](https://github.com/nekko-labs/nekko-agent/pull/231).

### #225 Session reads in nekkod (2026-09-30)
Area: engine daemon. Result: improvement
Conditions: 301 chats including a 7.1 MB image chat; busy = 8 concurrent TS jobs

| Metric | TS host | nekkod |
|---|---|---|
| Open image chat, idle | 28 ms | 14 ms |
| List chats, idle | 30 ms | 21 ms |
| Open image chat, busy | 403 ms | 13.6 ms |
| List chats, busy | 797 ms | 22 ms |

Source: [#225](https://github.com/nekko-labs/nekko-agent/pull/225).

### #222 Laya decision models (2026-09-30)
Area: local inference. Result: new feature (provider comparison)
Conditions: RTX 5090 / Ryzen 9 9950X3D, release build

| Provider | 1 question | 10 questions |
|---|---|---|
| DirectML fp16 | 8.6 ms | 81 ms |
| DirectML fp32 | 15 ms | 154 ms |
| CPU fp32 / fp16 / int8 | 94 / 106 / 68 ms | 733 / 707 / 731 ms |

DirectML with dynamic shapes cost 86 ms per call, so shapes are pinned. Release
`nekkod` was "~30 MB". Source: [#222](https://github.com/nekko-labs/nekko-agent/pull/222).

### #219 Model server router in nekkod (2026-09-30)
Area: engine daemon. Result: regression (negligible)

| Metric | Direct | Through the router |
|---|---|---|
| One-token request, median of 30, RTX 5090 | 27.29 ms | 27.39 ms |

Source: [#219](https://github.com/nekko-labs/nekko-agent/pull/219).

### #218 Faster local inference (2026-09-30)
Area: local inference. Result: mixed, mostly improvement
Conditions: RTX 5090, Gemma 4 12B Q4_K_M, median of 3

| Metric | Before | After |
|---|---|---|
| Decode | 127 tok/s | 154 tok/s |
| Code edit | 117 tok/s | 534 tok/s |
| 4 concurrent requests | 283 tok/s | 256 tok/s (worse; noisy, 256-343) |
| New 8k chat, first turn | 2.3 s | 1.7 s (Ollama: 1.3 s) |
| Revisit | 1.7 s | 0.8 s |
| TTFT, short prompt | 98 ms | 99 ms |
| Prefill | 5,968 tok/s | 5,832 tok/s |
| Agent later turns | 219 ms | 253 ms |
| Six turns end to end | 8.4 s | 7.9 s |
| Six-chat rotate | 32.0 s | 27.1 s |

An attached draft model drops decode from 155 to 74 tok/s, so it stays opt-in.
Why: n-gram speculative decoding, `--no-cache-idle-slots`, `--cache-reuse 256`.
Source: [#218](https://github.com/nekko-labs/nekko-agent/pull/218),
[benchmarks](benchmarks.md).

### #217 Speed contract, PF1-PF5 (2026-09-30)
Area: renderer. Result: improvement
Conditions: Ryzen 9 9950X3D, Edge 154, Windows, back to back vs main; p95 (p50)

| Metric | Before | After |
|---|---|---|
| Composer keypress to paint | 87.5 (75.2) ms | 6.3 (4.8) ms |
| Frame work at 300 tok/s | 52.2 (32.3) ms | 2.7 (1.5) ms |
| Warm chat switch | 1,564 (1,438) ms | 5.3 (4.8) ms |
| Cold switch, first frame | 36.4 (16.2) ms | 7.9 (7.2) ms |
| Cold switch, newest screenful | 1,442 (1,391) ms | 31.2 (26.1) ms |

`content-visibility: hidden` alone took warm switch "from ~7 to ~5 ms". The
first harness numbers were wrong and were redone. Last CI run vs the 2x gate:
composer 16.2/16.7, warm 14.1/16.7, cold frame 15.7/16.7, cold history 89.0/200.
Why: `useShallow` selectors, a windowed transcript, incremental markdown, a
`sessions:summaries` channel and an 8-chat LRU (~24 MB).
Source: [#217](https://github.com/nekko-labs/nekko-agent/pull/217).

### #215 nekkod and a terminal that keeps up (2026-09-30)
Area: engine daemon. Result: improvement (sub-ms idle cost)
Conditions: desktop app, Windows, RTX 5090 box

| Metric | Before | After |
|---|---|---|
| Keypress to frame while printing 40 MB, p95 / max | 7.6 / 10.9 ms | 7.1 / 7.4 ms |
| Longest frame during that flood | 20.9 ms | 4.4 ms |
| Idle echo (cmd) p50 | 0.5 ms | 0.8 ms (worse) |

ghostty-web measured 27.3 ms p95 under the same flood, so it stays experimental.
Why: 8 ms output coalescing and flow control in `nekko-term`, xterm on WebGL.
Source: [#215](https://github.com/nekko-labs/nekko-agent/pull/215).

### #196 The Nekko engine (2026-09-16)
Area: local inference. Result: new capability

Qwen3 4B Q4_K_M at 32k context: 7.94 GB measured vs 7.75 GB projected; 162-292
tok/s; cold load on demand 3.4 s.
Source: [#196](https://github.com/nekko-labs/nekko-agent/pull/196).

### #181 VRAM fit planner (2026-09-08)
Area: GPU/memory. Result: new capability

hermes-4-70b projected at 37.0 GB against 49.7 GB free (M1 Max 64 GB, LM Studio).
Source: [#181](https://github.com/nekko-labs/nekko-agent/pull/181).

## 2026-08

### #152 True tok/s (2026-08-28)
Area: local inference. Result: measurement fix
Conditions: M1 Max 64 GB, LM Studio, `qwen3.8-27b-uncensored-mlx`

| Metric | Before | After |
|---|---|---|
| Reported tok/s, same generation | 9 tok/s | 19 tok/s |

Why: tok/s was divided by the whole turn instead of generation time (1.80 s to
first token excluded). The model was never slow; we were reporting half its
speed. Source: [#152](https://github.com/nekko-labs/nekko-agent/pull/152).

## Unmeasured

- Grok imports: trim the end of a citation tag’s attribute list once instead of rescanning the same whitespace for every attribute. A parser test covers a long padded tag; end-to-end preview and import latency were not measured.

- Chat startup (#6265): show the first prompt before waiting for host admission. Verified ordering with a deliberately stalled host, not wall-clock latency or provider response time.

- Relay in several regions: a phone and computer near each other can meet on a relay machine near them instead of crossing an ocean twice. Nothing timed: production still runs one machine, and the before and after need a second one deployed.
- iPhone Library cards draw their own pictures (#5926): when a file's computer sent no picture, the phone makes one from the synced file, two web pages or diagrams and two others at a time, only for cards on screen, then keeps it as a small JPEG beside the file. A web page costs the most: a hidden 1440-wide web view for about a second, 28 s at the longest for one that is stuck. Unit tests check what is drawn for each kind of file; scroll frame times, memory and battery on a phone with a real account's Library are not measured.

- Internal dependency pilots: explicit, default-off requests for verified npm snapshots and local Rust warming. Module-level checks exercise behavior and denial, not a speed comparison. Still unmeasured: first passing workload versus scoped warm npm or no wrapper, repeat edits, and four-chat foreground contention.

- Phones and an offline computer (#5746): perceived-latency change, nothing timed on a device. The case: Philip opened a chat on his iPhone with his MacBook offline and it took about 15 s to sync. The wait was the handshake timeout (`handshakeTimeout`, 15 s), which calls sat out even after the relay had said `agent-offline`, plus up to 4 s per LAN or tailnet dial that hangs while the computer sleeps. Now the relay's offline word ends the wait, and the phone asks the hosted relay (`/room-presence`) while dialing direct addresses and moves to it when the computer is away. Unit tests (iPhone NekkoProtocol, Android protocol) check that a call fails within 1 s instead of the 10 s wait they configure, and that an offline answer moves to the relay without dialing the tailnet. Not measured: time from tapping a chat to its saved copy and *offline* on a real iPhone and Android phone against the deployed relay, before and after.

- Android Library cards (#5710): each card's picture is decoded off the main thread at the size the card shows it, into a 40 MB least-recently-used cache that empties when Android asks for memory back, and only as the lazy list comes near the card (half a screen ahead). Before, there was no capped cache: a row that came back on screen decoded its picture again. JVM tests check the decode size and the cache's cap and eviction; scroll frame times and memory on a phone with a real account's thumbnails were not measured.

- iPhone Library cards (#5709): each card's picture is read and decoded off the main thread at the size the card shows it (ImageIO thumbnail of just enough pixels to fill it), into a 40 MB least-recently-used cache that empties on a memory warning, and only as the lazy grid builds the card. Before, each row read its thumbnail on the main thread on every redraw and decoded it at full size. Unit tests check the decode size and the cache's cap and eviction; scroll frame times, main-thread time and memory on a device with a real account's thumbnails were not measured.

- iPhone typing (#5535): coalesce full-draft Markdown styling after a 150 ms pause; do not rewrite plain text attributes on every edit. Tests check immediate text, selection and stale update handling, not hardware key-to-display latency. Recheck sustained typing and IME on a physical iPhone.

- Agents panel (#5408): replaced animated blurred shadows and background fades on chat hover with a flat wash so scrolling past rows does not keep painting their transitions. Selection measures only on a switch. Frame times and GPU cost not measured.

- Storage inventory (#4877): overlapping previews share one scan, and automatic measurements reuse unchanged worktree samples for up to 30 minutes. Fixture tests exercise reuse and invalidation; real-project walk time, GitHub traffic, and memory footprint were not measured.

- Shell tool for local models (2026-12-12, #4760, #4761, #4763, #4765): token-efficiency change, nothing re-measured. The case, from one Qwen4 chat on Windows as recorded in the issues: 153 `bash` commands, 61 marked failed (35 searches that found nothing, 18 `| head` in cmd.exe), 131 commands starting with `cd /d <repo> &&`, and two outputs (82 KB and 170 KB) that put 32k and 36k tokens into the context. Searches that find nothing now read `(no matches)`, Git's POSIX helpers are on the Windows PATH, a `cd` carries over, and a local or small-context model's result is capped at 8,000 UTF-16 units with the whole output saved to a file. Checked only by unit and integration tests. Not measured: the same task on Qwen4 before and after (failed-command count, output tokens, context tokens, turn time).
- Idle build daemons stop by themselves (2026-12-06, #4243): memory freed, not measured end to end with a real build. The case that started it, read on Windows 11 from the Nekko daemon's `processes:list` (private working set) at 13:23, six minutes after the last of 12 Android builds in 21 minutes: a Gradle 9.8.1 daemon held 1711 MB and the Kotlin 2.4.21 compile daemon under it 2336 MB, both `-Xmx3g`, both idle; Gradle's own timeouts would have kept them 3 and 2 hours. Auto stop now ends such daemons after 15 idle minutes (the default), and quitting ends them on every OS. Checked only against a fake Gradle daemon in the Windows daemon integration test (stopped 1 to 2 minutes after a 1 minute setting). Not measured: memory before and after auto stop with a real Gradle build, and the cost the next build pays to start the daemons again (a cold Gradle plus Kotlin start against a warm one on the same project).
- Agents page frame before settings (2026-12-04, #4133): perceived-latency change, nothing timed. The Agents page no longer waits for `settings:get`, so its agent panel, toolbar and saved wall paint with the rest of the frame instead of a page-wide skeleton; the engine side of the same launch wait is #4132. Seen only in the hidden fixture (settings 3 s late): at 1.2 s the old build showed the generic skeleton, the new one the real wall with its chat window. Not measured: time to the frame on a real launch, or any change in the renderer's first-paint cost from mounting the wall earlier.
- iPhone Mermaid idle teardown and cache pruning (2026-11-26, #3389): the renderer's WKWebView is now released after 60 s with no diagram drawn (and on a memory warning when idle), the memory cache is bounded to 48 MB of pixels as well as 120 drawings, and the disk cache is pruned to 30 days and 64 MB. The idle timer and the prune plan are unit-tested (`IdleReleaseTests`, `CachePrunerTests`), but the memory a live WebKit process holds, its release on a device, and the cache folder size over weeks of use are not measured. An Instruments Allocations/Activity Monitor reading of the app after drawing one diagram and then idling 70 s, before and after, and the size of `Caches/mermaid` on a heavily used phone, would settle it.
- Nekko Cloud duplicate calls (2026-11-26, #3365): traffic-shape change. Counted against test stubs, not production: five `cloud:refresh` calls in a row made 2 stub calls (`/v1/auth/me`, `/v1/sync/state`) instead of 10, and six concurrent ones made 2 instead of 12; three overlapping iPhone `sync()` calls made 1 pull instead of 3, and a second sync 2 s after the first skipped `/v1/auth/me` and `/v1/sync/state` (the pull still ran). Wanted pictures are fetched 3 at a time (peak in-flight 3 in the unit test, with fake 15 ms fetches); the real wall-time effect is unmeasured. Not measured: how often real clients make these repeat calls.
- **Stock Qwen3.8-27B MLX DFlash2 preload stopped (#3541, 2026-11-27).** Apple M1 Max, 64 GiB unified memory, macOS 27.2.1; isolated `mlx-vlm` 0.8.1 / MLX 0.32.5 on Metal. Verified the public Apache-2.0 [LM Studio 8-bit target at `241ebb5`](https://huggingface.co/lmstudio-community/Qwen3.8-27B-MLX-8bit/tree/241ebb5f1d60b122fd653da658836a55feb9e2b0) and [official full BF16 head at `015e795`](https://huggingface.co/incoai/Qwen3.8-27B-DFlash2/tree/015e795645c74b1a0eeef3b570031fb62e769bc5) against their manifests (31.1 GiB combined). The installed LM Studio copy was not read. The target-only `mlx_vlm.server` bound to loopback, but at 11.07 s `/health` still reported `model_ready: false` while evaluating the remaining parameters. The watchdog stopped the load as macOS memory pressure went from normal to warning (`1` to `2`), with the system-wide free percentage down from 86% to 39%. Swap was zero at the warning and 628.25 MiB at cleanup; the process exited and its port closed. **Baseline decode: not measured. DFlash2 decode: not attempted.** There is no streamed text, acceptance count, or throughput comparison. The LM Studio basename is supported when the configs match, but no successful 8-bit run was observed. The separate [4-bit run](#stock-qwen38-27b-with-a-real-mlx-dflash2-head-3541-2026-11-27) measured streaming and nonzero acceptance, with slower decode and different greedy text.

- Nekko Cloud client retries (2026-11-26, #3363): traffic-shape change, nothing measured. By the code: a busy answer used to get 2 more attempts at 0.5 s and 2 s from every client (3 sends within 2.5 s); it now gets at most 2 more at 5 s and 10 s or the server's longer `Retry-After` (cap 60 s) plus 0-50% jitter, so 3 sends spread over at least 15 s; a 504 on `/v1/sync/push` and `/v1/sync/pull` is sent once instead of 3 times. Not measured: how often the live API answers busy, or its load while stalled. Unit tests check the schedule with injected sleeps only.
- Relay reconnect jitter (2026-11-26, #3385, iPhone): the backoff of 1, 2, 4 ... 30 s now gets 0 to 50% random extra, so clients that lose a relay together spread their redials. Tested for bounds and spread (200 draws at attempt 3 all fall in 8 s to under 12 s and more than 100 distinct values), but the effect on a relay restart is not measured. Counting dials per second at the relay after restarting it with many connected clients, before and after, would settle it.
- Visible-interval timers, hidden-pane animations and watch reads (2026-11-26): the ChatPane 500 ms and 4 s timers, the active-watch chips, `agentWatches`, the local-models monitor, `VoiceSettings` (1 s), `RemoteAccess` (5 s, several), `ConnectionsSettings`, `RunnerCard` and the limits clock (now one shared ticker) pause while the window is hidden or their pane is parked; the mascot and pixel animations hold their frame in a parked pane; a chat's next-wake read runs on `agent_watch` results and turn ends, with a 60 s fallback, not after every tool result and every 15 s. Unit tests show the pause and resume, but no CPU, wakeup or energy figure was measured, and neither was the count of `session:nextWatch` calls per turn. The idle-CPU-with-the-window-hidden probe being added to `scripts/perf` would settle the timers; a count of `nextAgentWatchAt` calls over one 20-tool-call turn on both revisions would settle the watch reads.
- Replies queued for one socket are bounded, and live `tool_result` frames drop their pictures (2026-11-26): `rpc_socket`'s per-socket reply queue (`out_tx`) was unbounded, and the hub's `tool_result` frames carried each screenshot as a base64 data URL (replayed to every window that connects mid-turn, queued for every socket, the relay and the API client). Now a socket whose writer holds more than 64 MiB of replies is dropped (as a send past 30 s already was; a lone reply is always queued), and a live `tool_result` event carries `nekko-blob:<sha256>.<ext>` references for pictures of 4 KB or more (the saved chat still has the data URLs). Only unit-level sizes were checked: a 20,000-byte PNG made the event's JSON about 26.7 KB as a data URL and under 300 bytes as a reference (asserted in `a_tool_results_pictures_leave_the_event_as_blob_references`). Not measured: the hub ring's resident bytes, the relay's bytes per tool result, or nekkod's memory with a stalled socket during a screenshot-heavy turn, before and after. A turn of 30 one-megabyte screenshots with one window deliberately not reading, `private bytes` sampled every second on both revisions, would settle it.
- Organization heartbeat off the fast path (2026-11-26, #3425): built but switched off, so no traffic change today. If turned on (API lease of at least 12 minutes, computer on the Relay account channel), by the code a sharing computer's heartbeat goes from every 30 s (2,880 a day) to every 10 minutes (144 a day), and the Computers list poll from 15 s to 60 s while the channel is up. Not measured.
- Idle Nekko Cloud sync pass (2026-11-26, #3404): traffic-shape change, not measured on a real computer. By the code, one idle signed-in computer, base intervals before jitter: before, each 60 s pass made 3 requests (`/v1/auth/me`, `/v1/sync/state`, `/v1/sync/pull`) = 4,320 a day. After, without the Relay channel: a 60 s pull (1,440 a day) plus a two-request full read about every 10 minutes (about 144 x 2 = 288) = about 1,730 a day. With the channel up: a 5 minute pull (288 a day) plus the full read on the first pass at least 10 minutes after the last, which is every 10 to 15 minutes (96 to 144 x 2 = 192 to 288) = about 480 to 580 a day, plus a pull per channel `ready`, wake and nudge. The stub-API unit tests assert the per-pass counts (first pass 1+1+1, then 1 each) and not these daily totals. Not measured: real nudge rates, Neon write or read counts, or whether the database now scales to zero. The 30 s organization heartbeat is unchanged here.
- Nekko Cloud timers, redial and nudges (2026-11-26, #3364): traffic-shape change, nothing measured. By the code: the 60 s sync loop and 30 s heartbeat keep their base intervals (average rate unchanged) but start spread over a quarter interval and vary +/-20% per wait; Relay redial goes from a fixed 5 s (session ended) or 60 s (failed) to 5 s doubling to 5 min with jitter; a redial inside the ticket's renew window makes 0 `/v1/relay/ticket` calls instead of 1; a burst of N nudges makes 1 pull pass instead of up to N, 0-3 s later. Not measured: real fleet request concurrency or Relay reconnect rate.
- Nekko Cloud API efficiency pass (2026-11-26, #3396, #3401, #3402, #3400): not measured, only reasoned from the statements saved. Reading a token instead of writing it on every request (one write an hour per token now): requests per second, pool wait time and whether Neon's compute can sleep when only idle clients poll. Shares without their blob: the bytes read by delete, restore, versions and edit checks for a 10 MB share, and a version restore's memory. The feature switches' 15 s cache: queries per hour. Push on Neon: round trips saved per push at real network latency, against the PGlite numbers in #3400. A `fly ssh` view of RSS and `pg_stat_statements` before and after a deploy, with a Mac syncing, would settle these.
- Exited process and agent-terminal buffers are freed (2026-11-26): an exited background process (`start_process`) kept up to 1,000,000 UTF-16 units each of unread and all-output buffers until something read it, and an exited agent terminal kept up to 256,000 units for as long as the daemon ran. Now the buffers are freed 10 minutes after exit (the saved command log still answers a terminal snapshot; a late `read_process` says the output was dropped) and an unread exited process is forgotten after an hour. Not measured: nekkod's private bytes over a long multi-chat session, before and after. A day of chats that each start a few `start_process` dev servers and builds, with private bytes sampled every minute on both revisions, would settle it.
- iOS protocol tests in Docker are bounded (2026-11-10, #2495): `apps/ios/scripts/linux-test.sh` ran `swift test` in `swift:6.1-noble` with no limits. On a 32-core Windows PC with no `.wslconfig`, a `swift:6.1-noble` test container showed 21.66 GiB / 23.04 GiB in `docker stats` while the machine had 1.5 GB of 76.7 GB commit left, and `vmmemWSL` held 19.63 GB private (`Get-Process`); the user's low-memory card had seen it at about 23.6 GB. Now the container runs with `--memory 6g --memory-swap 6g --cpus 4` and `swift test --jobs 4` by default (`SWIFT_MEMORY`, `SWIFT_CPUS`), since SwiftPM sizes its jobs from the host's cores, not the CPU cap. Not measured: the capped run's peak memory and its wall time against the uncapped one, or whether 6 GB is enough for a cold build (an out-of-memory kill shows as exit 137). A cold and a warm `linux-test.sh` on both revisions, with `docker stats` sampled every second, would settle it.
- Git status is read once per folder, pushed when the daemon changes git (2026-11-26): `useGitStatus` ran its own 15 s timer in every card, pane and subagent list that showed a chat or folder, so a chat shown in a card, its pane and its sub-agent list made three timers and three `workspace:gitStatus` calls per 15 s (the daemon coalesces them within its 5 s cache, but each is still a request, a chat-fields read and a cache lookup). Now one shared poller per key (`gitStatusPoller.ts`) re-reads every 30 s, when the window comes back from hidden, and on the daemon's new `git:changed` event (published when it stages, commits, pushes, switches or creates a PR, where it already invalidates its git cache). A commit made in the user's terminal or an agent's shell shows within 30 s instead of 15 s. Not measured: `workspace:gitStatus` calls per minute with a board of cards, before and after. Counting the calls at the daemon (or `git status` spawns) over five idle minutes with 30 cards, three of them also open as panes, on both revisions would settle it.
- nekkod memory and background load (2026-11-09): nekkod aborted out of memory (`std::alloc::rust_oom`, symbolized from the fault offset against `nekkod.pdb`) 71 minutes after starting at about 220 MB, with 5-10 GPT chats running. Changes: each turn checkpoint deep-copied the whole transcript onto an unbounded channel (tens of MB per copy in a long chat, one per quick tool call); one pending copy per turn is now kept and the newest saved. Every chunk of command output parsed the whole chat file to check for a sandbox chat; that is read once per chat from its fields. `read_file` read any file whole, even for a line range; above 16 MB a range is streamed and a whole read takes only the head, and `edit_file` refuses above 64 MB. The hourly merged-worktree sweep and Settings' chat worktree list parsed every chat with its transcript (547 MB across 1,035 chats here); they read the fields only. `workspace:gitStatus` (every 15 s per card) read the whole chat; it reads the fields only. The connectivity probe hit two endpoints every 5 s while agents ran (14,118 logged requests to each in 39 h); it now tries the second only when the first fails, and waits 20 s between passes once online. Renderer: git status and the resource meter skip polls while the window is hidden, git status never queues a read behind one in flight, and the session cache counts tool screenshots toward its budget. Not measured: nekkod's peak private bytes over a multi-chat session, and the request count per hour, before and after. A two-hour run of five GPT chats on each revision with private bytes sampled every 30 s, and the `connections.log` line count over that run, would settle it.
- Agent watch file pruning (2026-11-09): `agent-watches.json` was never pruned; one install held 686 watches, 685 of them finished, and the daemon re-read and parsed the whole file on every 15 s scheduler tick, every `sessions:summaries` listing and every `session:watches` poll, while each due watch's chat-exists check parsed the chat's full transcript (`SessionStore::get`). Now finished watches are pruned (7 days after they ended, at most 20 per chat, plus one carrier per chat and PR for the host's own PR watches) at engine start and when a watch finishes; the file is kept in memory and re-read only when its modified time or length changes; and the exists check and the resume check read only the chat's metadata (`SessionStore::meta`). Not measured: tick and listing CPU time, the file's size after the first prune, and engine memory, before and after. Timing `Watches::tick` and `sessions:summaries` against a copy of that 686-watch file on both revisions would settle it.
- Idle hidden agent browsers stop rendering (2026-11-09, branch `perf/agent-browser-idle`): on the user's machine the Electron GPU process held about 250 threads, 3,600 handles and 700-900 MB with agent browser tabs open (up to 8 per chat, each closed only after 10 minutes idle). Every never-shown agent window counted as visible to Chromium (backgroundThrottling off, default `paintWhenInitiallyHidden`), so it kept its layers rasterized and drew about one frame a second for its whole life. Windows now start with `paintWhenInitiallyHidden: false` and throttling allowed, so their render widget is really hidden; each action wakes the tab (`setBackgroundThrottling(true)` then `(false)`, again on any frame commit while awake), and it sleeps 15 s after its last action; idle tabs close after 3 minutes instead of 10. `stopPainting`/`setFrameRate` were not used: in Electron 45 they only act on offscreen-rendering windows. One synthetic run each on a Ryzen 9 9950X3D / RTX 5090 desktop, Windows 11, Electron 45.0.0, 8 hidden 1100x760 windows of a page with a rAF canvas, a CSS animation and 12 composited full-size layers (not the app itself, which GPU Electron picked was not recorded): GPU process private bytes went from 76 MB with no tabs to 758 MB with the 8 idle as before, against 77 MB to 113 MB idle with the new options; idle rAF went from 1/s to 0/s per tab and a 100 ms interval from 10/s to 1/s. Not settled: once a tab has painted, sleeping did not return the memory (820 MB with all 8 woken, still 820 MB 20 s after they slept, 815 MB after closing them; the old options showed 535 MB after closing), and GPU threads were 118 before and 121 after 8 tabs under both options, so the user's thread and handle counts likely come from more than these windows. What would settle it: the GPU process's threads, handles and private bytes in the packaged app on the user's machine, with the same agent workload (several chats with browser tabs, then 5 minutes idle), on this build and the one before it.

- Native iOS first-run suite across simulator clones (2026-11-05, #1825): on a VM with at least 4 vCPUs and 8 GB, the unit tests and launch-argument UI tests now run with `-parallel-testing-enabled YES` and one worker per 2 vCPUs and 4 GB, at most 4; a hosted 3-vCPU Mac still runs them serially. Not measured: the step's time before and after on a runner VM. One local run with 4 workers on a 10-core M-series Mac took 443 s for 141 tests, but the Mac's load average was over 200 from other work and there is no serial run under the same load, so it says nothing about the speedup. The first nightly or batch run on a 6-vCPU runner VM, against the previous one on the same VM size, would settle it.
- Completing a chat from its X (2026-11-04, #1662): the sidebar card's X played its exit animation (260 ms fold, then a 60 ms delay and 220 ms collapse, each awaited with a 50 ms fallback) before asking the engine to complete the chat, and the engine call then ran `chat:abort`, the archive write and the session refresh one after another. The engine call now starts when X is pressed and the animation plays over it, so the total should approach the longer of the two rather than their sum. Not measured: click-to-row-removed time before and after. A hidden fixture timing the X press to the row's unmount against a stubbed engine with fixed IPC latency, on both revisions, would settle it.
- iPhone chat streaming and outbox confirmation (2026-11-01, #1412): each streamed token used to recount every live block's characters for the context gauge, merge the whole saved transcript with the live turn twice per render (the list and the follow-scroll `onChange`), and regroup every row by purpose. Now `ChatModel` keeps a running character count and a stored merged transcript whose last block a token patches in place; the view keeps its rows and replaces only the last; the scroll follows a revision counter. The outbox re-read the whole chat (`session:get`) every 0.5 s for up to 45 s after each send; it now re-reads on the computer's first event for the chat, on the send's answer, or on a 0.5/1/2/4 s backoff, and `sendWaiting` no longer polls every 50 ms. Not measured: per-token main-actor time on a long transcript and `session:get` calls per send, before and after. An Instruments Time Profiler run of a long reply in a 500-message chat, and a count of `session:get` per outbox send in the itest, would settle it.
- nekkod router table (2026-10-28, #1335): `routes::route()` looked a channel up by walking a match of about 90 arms, many of them a linear `contains` over a channel list; it is now one `HashMap` lookup in a table built at startup. Done for structure (no `.expect("checked")`, no channel registered twice), not measured: per-call routing time before and after is unknown. A microbenchmark of `route()` for a late channel (`session:get`) on both revisions would settle it.
- Quiet beside full-screen games (2026-10-28): before, measured 2026-10-18 on a Core Ultra 9 285H / RTX 5070 Ti laptop with the dev build idle and Overwatch running: 93 new processes in 60 s from nekkod (`where.exe` about every 6 s, `nvidia-smi.exe` about every 6-12 s, each with a conhost; `nvidia-smi` about 96 ms wall / 62 ms CPU, `where` about 60 ms / 38 ms), and Overwatch at 60-90 FPS (normally 200-300) after Nekko took the foreground until a game restart. After: the tray's poll no longer runs `engine:status`, PATH lookups no longer spawn, hidden pages stop asking, and windows and notices wait while a full-screen app is in front. Neither the process count nor the game's FPS has been measured after the change. Repeat the 60 s process count with the same idle app and an FPS run with a turn finishing mid-game.
- CI scoped to what a change touches (2026-10-24): before, measured on #1023 (two Swift UI test files with `ci:macos`, CI run 40133900216, CodeQL run 40133900149): `daemon (macos-latest)` 274 s, `capture (macos-latest)` 289 s, `build` 147 s, CodeQL Rust 281 s, JS/TS 102 s, Python 42 s, Actions 43 s, Swift 799 s. After: per the scope rules and their tests, the same change runs only CodeQL Swift of these; no CI run of a native-only PR under the new rules has been measured yet. Update with that run's numbers.

- Focus surface refinement (2026-10-24): removed navigation SVG path/clip animation and ResizeObservers, retaining only width and text-opacity reveal. Focus corners reuse native CSS squircle with rounded fallback, without added masks or blur. CPU/GPU/frame times before and after: not measured. No zero-cost or smoothness claim; collect matched renderer traces to quantify the effect.

- Focused panel motion: navigation morph shortened to 180/160 ms and backdrop/text blur removed. These are configured durations, not measured frame times. Before and after CPU, GPU, energy and frame-time cost: not measured. Collect matched renderer traces before claiming a performance improvement.

- **Native agent-browser default feasibility (2026-10-17).** Candidate `agent-browser@0.39.1` (native Rust, Chrome), Nekko base `2f81bfc0`, Windows / Node `v24.1.0`. Migration blocked before runtime edits: the native command daemon accepts unauthenticated loopback JSON outside Nekko's approval bridge. Two diagnostic clients received `success: true` for `session_info` without credentials; these are security probes, not performance samples. No browser was launched. **Before: not measured. After: not measured.** No latency, memory, warm/cold distribution or speedup is established. Playwright remains explicitly required. [Exact provenance, raw outputs, reproduction and matched benchmark acceptance criteria](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/feasibility.md). Next: secure native command IPC, then collect at least 20 interleaved cold/warm samples with the same browser revision, viewport, theme and synthetic fixture before claiming any effect.

Performance-motivated changes with no recorded numbers. Measure them if they
are ever revisited.

- nekko/b1-run-policies (2026-10-23) the task scheduler holds a due task it will not fire (paused, or waiting for idle) until its next 15 s look, rather than picking it again on every turn of its loop: before, a task held by "Pause all automations" was re-read with the settings about every 50 ms (the loop's floor) for as long as the pause lasted. CPU and file reads before and after: not measured.
- fix/wire-parity-ci-cache (2026-10-15) pin `Swatinem/rust-cache` in the required `build` job to the v2.9.2 commit: no behavior change to the cache itself, so no number was taken; the two `build` runs after #555 (38690470032, 38691683502) both started from an empty `ci-build` cache (`No cache found`) at 234 s and 230 s, against 187 s and 220 s uncached before it, so the warm-hit saving is still unmeasured.
- #476 (2026-10-12) runtime control plane into nekkod: "No latency numbers".
- #463 (2026-10-12) voice into nekkod (PF14).
- #293 (2026-10-04) idle limits and retries: configuration only.
- #255 (2026-10-03) token-speed spikes fixed.
- #214 (2026-09-30) speed contract budgets (8 ms keypress to paint) written down.
- #102 (2026-07-25) CPU/memory/GPU/VRAM monitors: readings only.
- Commit `65a9d538` (2026-10-12) hidden perf browsers on Windows.

### #514 Current-head streaming diagnostic gap (2026-10-13)
Area: renderer, perf harness. Result: regression gate failure; attribution unresolved.
Conditions: Actions run 38363888450, PR head bdaa164c merged into bf494d77 as 9a22b4e, Ubuntu shared runner, headless Chrome/154.0.8037.97, release nekkod, three full attempts.

The full gate reports stream-frame-work p50 8.5 ms, p95 **10.7 ms**, max 14.0 ms, n=190 over 6s at 300 tokens/s (27% main-thread busy). All attempt p95 values **10.7 / 10.9 / 11.4 ms** miss the unchanged **10 ms** gate. Other full-gate rows pass. This is not a passing result.

Downloaded perf-report and profile-base/profile-head evidence confirm both followup diagnostics ran only latency, not streaming. Their warm/cold misses cannot attribute this stream failure. The diagnostic workflow now profiles frames on base and head and requires release nekkod without fallback; the original full-gate failure remains failed. No diagnostic rerun or measured improvement is claimed. Next: inspect the next pushed-head streaming profiles and compare base/head frame costs before proposing a renderer fix. Source: https://github.com/nekko-labs/nekko-agent/actions/runs/38363888450

### #514 Focused stream attribution and trace retention (2026-10-13)
Area: renderer, perf harness. Result: no renderer regression demonstrated locally; Linux daemon gate unresolved.

Conditions: exact archived renderer sources bf494d77 (base) and bdaa164c (head), same locally built eca9a8ad TS web backend and installed dependencies (React 19.3.0), Windows Ryzen 9 9950X3D, Playwright headless-shell HeadlessChrome/151.0.7922.34, 1440x1000, GPU disabled, fresh isolated data/profile per run, 1,000-message chat, 300 tokens/s, one 6s timeline-only run each, base then head. These are renderer-only comparisons, not matching release-daemon/Linux CI reproductions or evidence of an improvement.

Base -> head stream-frame-work: p50 **5.91 -> 5.33 ms**, p95 **8.62 -> 7.5 ms**, max **13.33 -> 9.41 ms**, n **360 -> 359**, mean **5.99 -> 5.39 ms**, main-thread busy **36% -> 32%**. Both local runs pass the unchanged 10 ms gate. Nested timeline totals (overlap, do not sum): PrePaint **710.361 -> 609.158 ms**, FunctionCall **652.865 -> 616.895 ms**, FireAnimationFrame **591.110 -> 559.302 ms**, Paint **269.503 -> 254.664 ms**, UpdateLayoutTree **142.965 -> 116.157 ms**, Layout **133.403 -> 122.311 ms**. Both exhibit the same pre-paint/script/rAF/paint/style/layout costs; no new head-only cost is identified. ChatPane, store and scripts/perf have no base-to-bdaa diff. Notification changes add no Electron visibility subscription in the web path; wall picker changes do not render in this chat fixture. This does not prove the original CI miss is baseline: its full run had 190 frames, Chrome 154, release nekkod and slower Linux runner.

Measurement fix: frames is a valid selector, but its existing trace was discarded unless --dump-trace was supplied; --timeline alone saved nothing. Save that already collected trace as streaming.trace.json for --timeline/--profile. Add --dump-trace to both CI diagnostics so the unchanged base harness also retains trace.json. Keep full-gate command, sampling, budgets and failure intact. Hide the perf server child on Windows. An initial full Chromium launch failed with an exited launcher and replacement processes; cleaned up only those owned scratch-profile trees, then used the installed headless shell. No samples from that failed attempt. No foreground app or user data used.

Evidence (local, untracked): .shots/perf-stream-local/{base,head}-timeline/perf-report.json and streaming.trace.json, comparison.json and build/run logs. Next: matched Linux release-daemon base/head stream traces with this retained attribution before claiming baseline or fixing product code.
PR #516 follow-up: run 38378954525 attempt 2 passed Ubuntu daemon tests but streaming frame-work p95 remained 10.32 ms (three attempts: 10.32 / 10.44 / 11.01 ms), against 10 ms. The gap spacer was replaced with animated group padding, removing the idle DOM element entirely while retaining the insertion geometry. This is a cost-removal candidate, not a measured improvement; new-head CI must verify it.

PR #516 padding candidate (a6c8d43f), run 38385871207, Linux EPYC7763/Chrome154: full-head streaming p95 **10.20 ms**, attempts **10.20 / 11.11 / 10.95 ms** (198 frames, p50 7.84 ms). Matched profiled 3-second streaming diagnostics: head p95 **11.54 ms**, base **13.02 ms** (93/96 frames, p50 9.05/9.01 ms). Both fail the unchanged 10 ms gate. CPU profiles are dominated by unattributed/native program time (987.761/990.768 ms); named/anonymous JS self time is99.475/103.749 ms. These diagnostics do not establish causality or a fix. Add --dump-trace to existing head/base diagnostics because CPU profiles alone cannot attribute style/layout/paint; --timeline did not save a streaming trace. No budgets changed.

PR #516 trace follow-up, CI38388615665: profiled head/base streaming p95 11.6/12.4 ms,93/95frames,3seconds300tok/s, Intel Xeon Platinum8573C/Linux/Chrome154. Saved traces show document-root non-partial layout with1203 objects on both. Head/base trace duration sums: Paint152.724/151.262 ms, UpdateLayoutTree116.003/118.212 ms, Layout77.419/76.672 ms. Nested trace sums are not disjoint CPU totals. Shared baseline rendering work confirmed; invalidation cause and corrective optimization remain unverified. Gate unchanged.

### Explicit wall vacancy marker (2026-10-14)
Area: renderer. Result: removed observed unnecessary selector invalidation; overall performance inconclusive.
Conditions: Ryzen9 9950X3D32threads,Windows,HeadlessChrome151.0.7922.34,release nekkod,1000-message chat,300tok/s,6seconds,no GPU. Current-main a4d0039b plus experimental build. Unprofiled disabled/enabled transcript size-layout containment p95 5.9/6.5ms (342/321frames); rejected. Disable beam attribution probe4.9ms,ring paint containment5.7ms,transcript layer promotion5.1ms: single runs,not retained,not demonstrated optimizations.
Matched invalidation-tracked base/explicit vacancy-marker p95 6.8/6.1ms (341/357frames),p50 4.5/4.4ms,max19.5/20.2ms. Affected-by-:has invalidations134/0. Instrumentation adds overhead; single samples do not prove Linux-gate improvement. Marker replaces the exact empty-wall descendant selectors while retaining state semantics. No containment or beam change retained. Saved reports/traces .shots/stream-containment/{invalidation,explicit-empty}; expected static appearance unchanged,20matching Electron capture pairs byte-identical. Full gate pending.

Full local candidate gate (same hardware/browser/release daemon,no GPU): all budgets pass. Composer p95 7.8ms,terminal18.9ms,streaming5.4ms347frames,warm8.0ms,cold10.9ms. Layer ratio0.15x,tile memory206.61MB,heap slope0.06MB/lap,DOM/listener slopes0.00. This build predates the latest unrelated main visual refinements; final Linux CI remains the release criterion.

### Empty-agent dot texture and steady working cat (2026-10-25)

Issue: [#1157](https://github.com/nekko-labs/nekko-agent/issues/1157). Base `1935c659`. Removed the full-app canvas wave and composer/window border beams. Empty agents use a fixed 720×360 precomputed SVG image moved by stepped CSS transform; inactive windows/panels pause it. The aggregate working cat has a steady accent fill with no animation.

Matched diagnostic full-App fixture: macOS arm64, Electron 45, 1440×900 DIP, default dark chrome with supplemental Lilac wave, four synthetic empty agents (one visible Focus pane), hidden non-focusable isolated window, network blocked. Before/after sequential six-second CPU deltas, no full test/build running concurrently. The focused condition overrides `document.hasFocus` and dispatches a synthetic renderer focus event; no real desktop focus is taken. Raw `app.getAppMetrics().cpu.cumulativeCPUUsage` deltas:

| Condition | GPU-process CPU before → after (%) | Renderer CPU before → after (%) |
| --- | --- | --- |
| Unfocused empty | 2.8794867522079652 → 1.0229385307346324 | 1.8395434094317615 → 1.731884057971014 |
| Synthetic focused empty | 8.872568287808127 → 3.2341605596269134 | 8.273600932711526 → 8.454946702198532 |

These short single samples suggest lower GPU-process CPU overhead, **not measured GPU utilization, energy, or battery savings**. Renderer CPU did not improve in the synthetic focused case. No distribution, live user-profile A/B, or cross-platform performance claim is established. Earlier blank cross-worktree captures were rejected: the harness now aliases React consistently across the fixture and alternate source tree. Stub `getAppInfo` and installed/external skills lists are defined so final before/after runs have no console errors. Reproduce via `NEKKO_TEST_LABEL=<label> NEKKO_LAYOUT_SANDBOX=empty-agent-wave-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs`, with `NEKKO_TEST_SOURCE=<base-worktree>` for base and `NEKKO_EXPECT_WAVE_NEW=1` for assertions on head. Local JSON reports and PNG/GIF frames are under ignored `.shots/layout-evidence/`; published media belongs in the PR, never git. A second sequential sample after texture edge fading (after first, then base; same six-second conditions) recorded GPU-process CPU unfocused 2.8918693768743755 → 0.7673163418290863%, focused 6.20781406197934 → 2.7728135932033955%; renderer CPU unfocused 2.4742919026991013 → 1.2345827086456764%, focused 5.300233255581473 → 7.023354989172079%. The focused renderer increase reinforces that this is not an across-the-board CPU win. These are separate diagnostic samples, not a statistical distribution.


After merging concurrent main changes (base `974ad4e8`, which already scopes the old canvas to clean-start), repeated against that newer base: unfocused GPU-process CPU 2.1987173080126605 → 0.8032784157097687%, renderer 2.3422955189072123 → 1.8271759028124495%; synthetic-focused GPU-process CPU 4.680159920039981 → 2.5662389601733047%, renderer 4.137214725970347 → 7.275287452091319%. Thus not all of the original global-wave reduction belongs to this PR alone. A `will-change: transform` experiment then recorded unfocused GPU-process/renderer CPU 0.6353882039320237/1.7538820393202272%, focused 2.8200766411196265/7.11802732422526%: no persuasive focused improvement, so the explicit promotion was reverted rather than retaining extra layer memory. Focused renderer overhead remains a verification limitation to profile with longer traces; no budget has been loosened.


Final scheduling refinement: keep the CSS transform animation paused and advance its Web Animations timeline only on a dot-step boundary (625 ms for Lilac), stopping the timer on blur, hidden document/pane, or reduced motion. No per-frame canvas draw or JS animation dependency. On the current merged renderer, the same six-second fixture measured unfocused GPU-process/renderer CPU 0.7196434521826046/1.7811896034655113%, focused 2.752915694768412/5.78202265911363%. This reduced the previous candidate's 7.275287452091319% focused renderer overhead, but is still not a controlled improvement over the 4.137214725970347% newer-base sample (the intervening main merge also changed monitor styling). Treat performance attribution as diagnostic, not a guaranteed win. The acceptance assertions additionally check that the paused timeline actually advances while focused and stays frozen while offscreen/unfocused, not just its CSS play-state.

## 2026-11-06 — reject cold-pane containment; compare browser versions (#1998)

Source `bdd59fa3870f52e5dff3884308a782b14e372db6`, Apple M1 Max, HeadlessChrome156.0.8078.4, full six-zone `--only latency --no-gpu` workload. Diagnostic `.command-wall-window .command-wall-content { contain: layout paint; }` measured cold-frame p95 **18.4 ms**. The traced base initially measured20.2ms, but the matched uninstrumented base control measured **17.3 ms**. Reject containment: the apparent gain was instrumentation noise, not a demonstrated repair. Other uninstrumented rows: base/diagnostic history39.1/37.7ms, warm10.1/9.0ms, typing4.8/5.5ms. Terminal skipped (no pty from the reused debug host); memory and streaming-frame phases not requested. This local debug-daemon result is not Linux/release proof. No production CSS or budget changed.

A hidden, network-blocked synthetic Electron fixture passed six checks for zone replacement, board cardinality, newest message, separate editor/draft, outgoing draft restoration, and narrow horizontal fit; baseline PNGs were captured/inspected, motion frames captured but not yet reviewed. No after-state exists. [Same-runner unchanged-source Chrome155/156/155 diagnostic](https://github.com/nekko-labs/nekko-agent/actions/runs/42230357748) is pending; report its result before accepting the browser-version hypothesis or choosing another renderer candidate. Initial dispatch42230171853 failed before samples because checkout interpreted a short SHA as a branch; corrected input uses the full SHA. No blind gate retry or budget increase.

## 2026-11-06 — matched Linux browser control and SVG attribution (#1998)

Result: Chrome 156 slowdown not supported; SVG clock candidate under test, not gate clearance.
Conditions: exact `bdd59fa3870f52e5dff3884308a782b14e372db6`, single Linux AMD EPYC 9V74 runner, release daemon, unchanged full six-zone latency workload, headless no-GPU, one attempt, 33 cold samples per phase. Official Chrome shells 155.0.8035.0 / 156.0.8078.4.

| Phase | Cold-frame p95 | Newest-history p95 | Warm p95 | Composer p95 |
|---|---|---|---|---|
| 155 before | 32.9 ms | 50.2 ms | 10.6 ms | 5.9 ms |
| 156 middle | 29.6 ms | 50.1 ms | 10.0 ms | 5.9 ms |
| 155 after | 31.1 ms | 50.1 ms | 9.7 ms | 5.9 ms |
| 155 traced | 32.1 ms | 50.0 ms | 11.6 ms | 6.6 ms |
| 156 traced | 34.5 ms | 50.0 ms | 11.2 ms | 7.0 ms |

All raw-sample p95s recomputed. The report-only job passed despite traced 156 exceeding the unchanged **33 ms** gate. Do not infer gate clearance or pin a browser from these data. The first dispatch failed abbreviated-SHA checkout and collected no samples; corrected run: [42230357748](https://github.com/nekko-labs/nekko-agent/actions/runs/42230357748). The temporary workflow-only branch must not merge.

A separate local Apple M1 Max / Chrome 156 CPU-profiled baseline (same debug daemon and full workload as above) attributed 78.7 ms across cold switches to SVG `setCurrentTime` under icon mount/unmount layout effects. Cold-frame p95 16.5 ms, history 33.7 ms, warm 7.6 ms, composer 4.1 ms. This is attribution with instrumentation, not an uninstrumented before/after result. The candidate removes redundant initial/discarded-clock seeks, leaving actual playback/reset unchanged; paired uninstrumented and Linux candidate validation remain pending. Reports and provenance: [investigation](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/cold-chat-paint-investigation.md), ignored `.shots/cold-mount/{linux-browser-compare,base-cpu}/`.


## 2026-11-06 — SVG clock candidate local checkpoint (#1998)

Same M1 Max / Chrome156.0.8078.4 / debug daemon, full six-zone latency workload, immutable base/head renderer builds, uninstrumented, one attempt and33 cold samples each. No concurrent tests or builds. All p95s recomputed from raw samples. Milliseconds:

| Phase | Cold p50 | Cold p95 | History p95 | Warm p95 | Composer p95 |
|---|---|---|---|---|---|
| base-1 | 16 | 20.3 | 33.5 | 11.8 | 3.9 |
| head-1 | 13.4 | 20.2 | 29.7 | 12.7 | 4.3 |
| head-2 | 12.6 | 17.9 | 31.9 | 10.4 | 3.5 |
| base-2 | 15.2 | 22 | 33.7 | 11.6 | 4.1 |

The median improved in both pairs; p95 was nearly unchanged in the first pair and lower in the reverse pair. Promising but insufficient for a Linux repair claim. Raw data: `.shots/cold-mount/icon-paired/`; base/head bundles in `icon-builds/`.

Candidate-only five-lap memory check: heap12.4→12.8MB (0.10MB/lap), DOM2401→2401, listeners2252→2252; six/six windows working, tile memory197.80MB. Worst animated-layer/clip ratio unavailable, not a measured zero; no native GPU claim. Raw report inspected, not accepted from report-only exit status.

65 focused tests pass (10 lifecycle,5 artwork,36 CommandWall,6 composer,8 drafts). No VirtualTranscript test file exists at this revision; none counted. Desktop typecheck, web builds, sandbox syntax, spec-index and diff checks pass. Enhanced hidden Electron baseline/candidate each pass11 checks, including replacing an actively playing icon and waiting past its unmounted timer deadline. The six-zone fixture passes6 isolation/history/horizontal-fit checks.

Resting/reduced-motion native PNGs are byte-identical. Inspected baseline/candidate resting artwork,8 sampled native motion frames each, and matching dark wide/narrow full-chat screenshots. Both narrow screenshots share the existing absence of a visibly accessible composer at this fixture size; the fit check verifies horizontal bounds only. Native keyboard focus, light theme, real-device motion and native GPU remain unverified. Review browser/server closed; no further screenshot replays needed to decide this candidate.

Matched Linux base/head/head/base plus CPU profiles: [run42243393085](https://github.com/nekko-labs/nekko-agent/actions/runs/42243393085), only the candidate icon file applied to exact bdd59fa source. Pending actual results inspection. The33ms gate and full harness are unchanged.


## 2026-11-06 — Linux SVG candidate evidence-upload failure (#1998)

Area: renderer / diagnostic workflow. Result: promising log-only comparison, not gate clearance; artifact retention failure.
Conditions: exact base `bdd59fa3870f52e5dff3884308a782b14e372db6`, only `gentleface-icons.tsx` from candidate `806629f807b9006f6ca16f966c70fc83cdbecd7c`, single Linux runner, same release daemon, official Chrome156.0.8078.4, full six-zone latency workload, 33 cold samples per phase, one attempt, no GPU. Job-log values only:

| Cold frame | base-1 | head-1 | head-2 | base-2 |
|---|---|---|---|---|
| p50 | 27.2 ms | 25.3 ms | 25.6 ms | 27.9 ms |
| p95 | 36.9 ms | 33.7 ms | 32.9 ms | 36.1 ms |

Separate profiled base/head p95: 43.9/40.8 ms, not interchangeable with plain runs. Head-1 still fails the original 33 ms acceptance budget. [Run 42243393085](https://github.com/nekko-labs/nekko-agent/actions/runs/42243393085) was report-only green, but upload-artifact excluded its hidden output folder and retained **zero artifacts** (confirmed by API). Raw percentile recomputation and Linux CPU attribution are therefore unavailable for this run. Diagnostic commit `fd869553b` fixes retention and makes missing evidence fail; [recovery 42251252142](https://github.com/nekko-labs/nekko-agent/actions/runs/42251252142) repeats the exact comparison once to recover raw data, not to select a green timing. No app/budget/harness changes; do not merge the diagnostic workflow. Source: [investigation](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/cold-chat-paint-investigation.md).


### #1998 Full local candidate contract checkpoint (2026-11-06)
Area: renderer. Result: all measured local rows pass; no Linux repair or before/after speedup claim.
Conditions: M1 Max, macOS, Chrome156.0.8078.4, reused debug nekkod, candidate `a3a7df7bd`, full workload (not quick), one attempt, no GPU. Cold33 samples, warm40, composer150, streaming359 frames over6s.

| Metric | Candidate p95 |
|---|---|
| Cold frame / history | 22.9 / 35.1 ms |
| Warm / composer | 10.6 / 4.1 ms |
| Streaming main-thread frame work | 3.44 ms |

Five-lap retention: heap12.5056→12.9589MB (0.11334MB/lap), DOM2579→2579, listeners2275→2275; all six windows working, software tile memory184.359375MB. Missing clip-layer attribution is unavailable, not zero overdraw. Terminal keypress skipped (no pane opened). Exit zero and raw samples inspected, but this does not prove Linux release-daemon or native GPU performance. Source: `.shots/cold-mount/candidate-full-contract/`, [investigation](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/cold-chat-paint-investigation.md).


## 2026-11-06 — Linux SVG lifecycle attribution confirmed; cold p95 mixed (#1998)

Area: renderer. Result: redundant synchronous SVG seeks eliminated; partial mount-cost reduction, not a reliable33ms repair or a claimed p95 speedup.
Conditions: Linux AMD EPYC9V74 (4 threads), Chrome156.0.8078.4, Node22.23.4, one release daemon, full six-zone latency workload,1440×1000, no GPU, one attempt and33 cold samples per phase. Exact base `bdd59fa3870f52e5dff3884308a782b14e372db6` with only icon source from `806629f807b9006f6ca16f966c70fc83cdbecd7c`. Raw nearest-rank values independently recomputed, milliseconds:

| Phase | Base first | Head first | Head second | Base last |
|---|---:|---:|---:|---:|
| Cold frame p50 |23.5|23.7|23.3|25.3|
| Cold frame p95 |30.9|32.2|29.2|33.0|
| Cold frame max |31.6|32.4|29.8|42.1|
| Cold history p95 |58.1|46.7|46.8|50.1|

Separate profiled base/head cold p95:39.6/36.3ms, not gate-equivalent. Sampled `setCurrentTime` self-time fell175.837→0ms (113.407ms mount,62.430ms deletion across33 base switches). In-click style-recalculation total fell156.822→0ms; click duration median18.459→12.457ms. Whole-profile style/layout/paint still present; do not sum overlapping trace totals or infer a per-frame gain from cumulative CPU samples.

Why: pause fresh SVGs without redundant zero-time seeks; cancel timers/listeners without seeking discarded SVGs; replace motion SVG by icon identity. Playback/reset and synchronous first-frame requirements unchanged. Both recovered head p95s meet33ms but first pair is slower; prior log-only head33.7ms misses. #1998 stays open; no budget reduction or increase in this PR. Main's separate48ms gate is not acceptance of this repair. Terminal skipped; Linux streaming/memory not requested. Source: [run42251252142](https://github.com/nekko-labs/nekko-agent/actions/runs/42251252142), artifact13521343207 ZIP SHA256 `0910a63aad23d1dfd6945c6cb37e224cb733147a64851de8e0bbfeb7f45add46`, [detailed provenance/limitations](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/cold-chat-paint-investigation.md). Diagnostic branch must never merge.
- Android send confirmation (2026-11-26, #3411): not measured on a phone: bytes and frames per send over the relay, and the engine-side cost of the chat reads that no longer happen. A relay-side frame count of one send from a paired Android phone, before and after, would settle it.
- Android chat open (2026-11-26, #3415): the 300-message `session:get` per open and re-read, and the `chat:pending` and `context:preview` reads that still follow each re-read, are unchanged and unmeasured. They wait on the engine contract in #3439. Bytes per open and decode time on Main for a 300-message chat, before and after the paged open, would settle it.
- Android idle costs (2026-11-26, #3412): the computer page's 30 s poll and a chat's 15 s watch tick now stop while the screen is not started; the Keystore key is opened once per process instead of once per secure-store read; an agent event that changes no activity returns the same computers state; relay redials add 0 to 50% jitter. Not measured: calls made in the background and battery over a 30 minute idle with the app backgrounded (Energy Profiler or `adb shell dumpsys batterystats` plus Perfetto, before and after), the milliseconds a Keystore `getEntry` costs per read on a mid-range phone (a `Trace.beginSection` around `AndroidSecureStore.get` on cold start), and the allocation rate per streamed token in the repository. JVM unit tests cover the behaviour only.
- Android streaming (2026-11-26, #3410): not measured on a phone or emulator: dropped frames and P90/P99 frame time while streaming into a 300-message chat, the recomposition count of the visible rows, the effect of the per-frame word join on frames, and battery over a long run. A Macrobenchmark `FrameTimingMetric` run streaming `android/scripts/fake-model.mjs` output into a 300-message chat, before and after on the same emulator or device, would settle it.
- Context gauge connector reads (2026-12-04, #4125): the gauge's `context:preview`, refreshed up to every 1.5 s during a turn, read every connected connector live each time (GitHub `/user/repos` in the connections log 4 to 20 s apart during a working turn); it now reuses those snippets for 5 minutes (60 s after an empty read). Not measured: GitHub requests per minute during a long turn and the preview's round-trip time, before and after. Counting `/user/repos` lines in `logs/connections.log` over a 10 minute agent turn on each build would settle it.
