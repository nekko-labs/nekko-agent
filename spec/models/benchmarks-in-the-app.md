---
title: "Benchmarks in the app"
area: models
---

# Benchmarks in the app

**Why:** Philip asked (#3987) for the app to show benchmarks next to run
options so people can see Nekko's measured numbers for each combination. The
numbers come from the `nekko-labs/nekko-bench` repo, cached locally, so the
app never stalls on a network fetch.

**Contract:** The feed schema is `nekko-bench/results/1`, published at
`https://raw.githubusercontent.com/nekko-labs/nekko-bench/main/results/index.json`.
Combo ids are `<model>/<engine>/<drafter>` (e.g. `qwen3.8-27b/flyx/dspine`).
Hardware classes are lowercase slugs: "NVIDIA GeForce RTX 5090" becomes
`nvidia-rtx-5090`, Apple chips become `apple-m5-max`. A pick's
`hardwareClass` is a prefix matched against the machine's class; the longest
prefix wins.

**Channel:** `bench:results(refresh?)` returns `{ source, fetchedAt, feed, hardwareClass }`.
- `source` is `"live"`, `"cached"`, or `"bundled"`.
- `hardwareClass` is computed from the machine's first GPU.
- Calling with `refresh = true` triggers a live fetch (guarded by the
  Benchmarks connection and the 6-hour refresh throttle).

**Offline-first behavior (`implemented 2026-12-03; Rust unit tests`):**
1. No network call without `refresh = true`.
2. With `refresh = true` and the Benchmarks connection on: fetch, validate
   schema (`nekko-bench/results/1`) and size (512 KB max), write to cache,
   return `source: "live"`.
3. On any failure (blocked connection, network error, schema mismatch): return
   the cache (`source: "cached"`), or the bundled snapshot if no cache exists
   (`source: "bundled"`).
4. The bundled snapshot ships from `crates/nekko-workspace/src/benchmarks-snapshot.json`
   and covers Qwen3.8-27B on the RTX 5090 from the 2026-12-03 bench runs.

**Connections switch:** The `benchmarks` connection id controls live fetches.
Default on. When all connections are off, or this connection is blocked, the
app serves cache or snapshot only.

**Helpers (`packages/shared/src/benchmarks.ts`):**
- `hardwareClassOf(gpuName)`: GPU display name to slug.
- `picksFor(feed, modelKey, hardwareClass)`: best pick, model-specific before
  wildcard, longest prefix wins.
- `resultsFor(feed, comboId, hardwareClass)`: exact class first, then
  longest-prefix fallback.

**Data files:** `benchmarks.json` in the data directory; listed in
`WIPE_OWNED` (Rust) and the user-data wipe list (TS profile package).

**Not in this PR:**
- UI that shows the numbers (the model page and first-model question, a
  separate PR).
- The 6-hour background refresh scheduler (a follow-up once the model page
  lands, so it can emit `bench:updated` when the feed changes).
- Signing the feed.
- The public nekko-bench repo publishing the real index.json (another agent
  is setting it up; until it goes live the bundled snapshot is served).

**iOS/Android:** The `bench:results` channel is exposed through the daemon's
standard wire; a separate issue will surface it in the phone app's model page
when the UI lands.
