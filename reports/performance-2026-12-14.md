# Nekko Agent performance: keep the shell decision separate from the renderer

**Recommendation:** keep Electron for now. Minifying production JavaScript removed 2,781,752 startup-sample bytes and reduced median time to the shared renderer's board marker by 42 ms on one machine. This does not tell us how long Electron takes to start. No alternative shell has been benchmarked here.

## What changed

[Build config](../apps/desktop/electron.vite.config.ts) opts the renderer into the existing Vite minifier. Main, preload, CSS, the dev server, prompts, model defaults and the Rust engine are unchanged. Both desktop and Local Web UI ship this renderer. Smaller code is cheaper to load and parse; production stack traces can be harder to read. The total output is not the amount downloaded at launch.

## Measurements

Windows, Ryzen 9 9950X3D, Chrome 156 headless, base a2f58908d. Same prebuilt Windows dev daemon (feae1fd6bc80b83f28bdfac2), scratch data and scripted model. Run npm run build:web in each revision and point NEKKOD_PATH at the same daemon. Use node scripts/perf/run.mjs --only startup --report-only and repeat with --only latency. [Harness](../scripts/perf/run.mjs). No change to CI budgets.

| Metric | Before | After |
| --- | ---: | ---: |
| Startup sample, raw JS bytes | 6,306,169 | 3,524,417 |
| Entire renderer, raw JS bytes | 20,179,383 | 11,423,539 |
| CSS bytes | 489,084 | 489,084 |
| Median navigation to rail + panel frame/task | 343.5 ms | 301.5 ms |
| Streaming composer p95, 150 keys | 9.6 ms | 9.6 ms |
| Warm switch p95, 40 switches | 10.6 ms | 10.9 ms |
| Cold frame p95, 33 switches | 30.0 ms | 45.7 ms |
| Cold history p95, 33 switches | 39.3 ms | 49.2 ms |

Three alternating startup batches of five fresh browser profiles each. Before medians 476.9, 325.4, 336.9 ms; after 301.7, 296.8, 299.8 ms. The first baseline was unusually slow. The marker can precede first contentful paint; it is not a demonstrated click or packaged app launch. Resources are sampled one second later. The server is already up. Chat latency is a separate run per build. Terminal skipped on both, no pane opened. No claim of a chat speedup.

Reverse-order quick check (optimized first): baseline to optimized p95, warm 9.9 to 13.4 ms (10), cold frame 32.9 to 47.6 ms and history 57.8 to 48.0 ms (11), typing 8.7 to 6.1 ms (40). Cold frame medians improved in both runs (22.7 to 19.7 ms full and 24.3 to 23.4 ms quick), but both tails worsened. Profile slow remounts before attributing the difference to minification.

**Page diagnostic, optimized only.** In one additional isolated startup profile after four seconds, activate Settings, Models and Agents in sequence six times. Measure DOM click to a laid-out destination plus one animation frame (settings-page, models-navigation, main panel). Wait 250 ms between clicks. Settings: 326/32/23/26/22/24 ms. Models: 316/12/11/13/9/10 ms. Agents: 164/153/133/131/132/133 ms. This includes view transitions, not completion of provider queries. Check lazy suspension and board remount before attributing it to network or shell.

**Engine diagnostic, not A/B.** [Chat-turn harness](../scripts/bench-chat-turn.mjs), --fake --spawn --runs 5, one warmup, timed session:create around the call in newSession. Median create 1.85 ms, first streamed text 50.95 ms, approval to child result 791.08 ms (includes scripted generation). These are not click-to-chat, bare spawn overhead, GPU throughput or real model latency.

## Where to spend the next performance pass

1. **Launch.** Add monotonic marks from external process start through Electron ready, browser service ready, window created, daemon handshake, first paint and first successful composer input. [Main](../apps/desktop/src/main/index.ts) awaits the browser service ahead of window creation; measure that wait before considering moving it. Compare installed builds with isolated new and returning profiles, identical seeded chats and no network. Separate tray restore from process start and machine-cold from warm disk caches. Record p50/p95 plus the whole process tree's memory at idle. Never count a splash screen as readiness.
2. **Chats and navigation.** The cold remount misses the 8.3 ms frame target even though history is under 100 ms. Profile the six-zone board's commits, layout and markdown work before increasing the warm set. [View loaders](../apps/desktop/src/renderer/lazyViews.ts) prefetch 13 views sequentially on idle starting after 1.5 seconds. Compare intent-based prefetch against that policy on first click, repeat visits and idle CPU. The baseline startup sample includes a 1,316,096-byte highlight.js chunk on the seeded code-heavy board; measure visible code versus plain chat before changing its lazy loader.
3. **New agent.** [newChat](../apps/desktop/src/renderer/store.ts) waits on provider refresh and, for an empty catalog, potentially a network model lookup before creating a session. Instrument click to composer and provider readiness independently. Test a slow or offline provider before reusing a known-good catalog or coalescing requests. Keep first-run setup and stale-credential handling intact.
4. **First useful reply.** Split send into context assembly, queue/model load, prefill, first visible text and first successful tool. Replay identical tasks warm and cold on the same model. Compare cache hits, input tokens, tool accuracy, completion time and cost, not tokens/second alone. Preserve default code mode and stable prompt prefixes. [Prior #4764 measurements](../docs/perf-history.md#4764-local-models-start-in-code-mode-and-new-chats-share-the-cached-prompt-prefix-2026-12-12) counted 38,108 versus 12,886 tokens with a 150-tool list versus code mode on a Qwen3.8 tokenizer, not a timed Qwen4 run. Check [#4800](https://github.com/nekko-labs/nekko-agent/issues/4800) for auxiliary requests evicting the main cache. Evaluate deferring optional context only with task and policy tests; never drop mandatory project instructions, tool permissions or safety rules for speed.

## Desktop options

The [current architecture](../docs/hub/architecture.md) already separates a shared React renderer and Rust daemon from the desktop host. Replacing Electron does not remove React layout or model prefill.

| Option | What it can change | Main cost or risk |
| --- | --- | --- |
| Tune Electron | Keep Chromium behavior and desktop features. Defer measured main-process work and reduce the shared bundle. | Still distributes Chromium and Node. |
| Existing Local Web UI in an installed browser | Lowest-cost comparison with a running browser and daemon. | Not an equivalent desktop launch or replacement for tray, window and embedded-browser behavior. |
| [Tauri 2](https://v2.tauri.app/concept/architecture/) | Best first alternate-shell prototype. Reuse React and the daemon with a Rust host and system webview. Potentially smaller installer. | Port the preload bridge, process lifecycle, updater, notifications, deep links, permissions and embedded browser. Test WebView2, WKWebView and WebKitGTK separately. Smaller is not necessarily faster. |
| [Wry](https://github.com/tauri-apps/wry) directly | Lean Rust host with explicit webview control. | Same webview variations plus more custom integration work. Only if Tauri is limiting. |
| Native UI (e.g. SwiftUI and WinUI) | Most control over window startup, layout and platform integration. | Rebuild the chat surface, terminal, accessibility and interactions per OS while keeping web parity. Highest maintenance cost. |

**Decision test:** run the same board and daemon in packaged Electron and a minimal Tauri prototype, including actual bridge calls, typing, chat switches, streaming and quit/restart. Alternate builds for at least 30 launches per profile per target OS. Compare p50/p95 usable launch, installer size, process-tree RSS, idle CPU and feature gaps. Only budget a migration for a repeatable gain large enough to justify porting the host. No migration decision or new dependency is part of this change.
