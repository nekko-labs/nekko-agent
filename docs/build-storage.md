# Keeping development storage bounded

Use `npm run clean:builds` periodically to preview reproducible outputs older than 14 days. Review the JSON before running `npm run clean:builds -- --apply`. Add `--global` for recognized user-level download caches; add `--protect=<absolute-path>` for other consumers. Immediate cleanup requires `--older-than=0`.

The command never removes worktrees, source, tracked files, .shots evidence, app data, model directories or installed Rust toolchains. It skips junctions, protects primary dev dependencies/runtime/output/dev-daemon and skips checkouts whose tracked files cannot be verified. Windows refuses active build/install processes and protects processes referencing secondary checkouts. On Unix, stop builds/apps and pass `--idle-confirmed` before applying; automatic process checks are not implemented there.

Deletion is irreversible; rebuilding/refetching needs tools, network and time. Preserve diagnostic/release evidence independently before retiring a checkout. A failed deletion can be partial and is reported; don't blindly retry while another process uses the directory.

## Managed dependency-cache storage

The daemon storage module is not connected to setup or exposed in Settings.
It is separate from the development scripts in this guide. To integrate it:

1. Derive an authorized namespace from the profile and cache-sharing policy.
   Pass a dedicated absolute directory below the profile's `data_dir/dependency-cache/v1`
   to `DependencyStorage::open`. Provision its trusted parent directories first;
   leave the final namespace for the module to create. Do not pass a workspace,
   an existing package-manager directory, or a path from a caller. Keep namespace
   control files outside workers' writable roots.
2. Use one shared handle per namespace. Call `lease_existing` for reads or
   `reserve_write` with a nonzero upper bound on additional charged bytes,
   including staging. Use `Lease::path` just before handoff and hold the lease
   through all users and descendants. Only run cooperating bounded writers;
   admission is not an OS quota and does not limit an external process. Cache
   content validation and any write or network authorization remain with the caller.
3. After all workers have stopped, call `finish` for reusable contents or
   `invalidate` to quarantine uncertain results. `discard_interrupted` is
   safe to request only after the supervisor proves previous users have exited.
   The module will still refuse to remove a slot it cannot verify.
4. `status` reports the authorized namespace only. It separates logical and
   estimated allocated usage from reserved growth and flags incomplete
   accounting. `set_budget` affects future admissions; `evict_idle` trims to
   budget, removes slots at or beyond a specified age, or clears all safe idle
   slots. The charge removed is not a promise of disk space returned. Run this
   synchronous API on a blocking worker.

Only the module's indexed payloads are eligible. An unsafe or interrupted slot
blocks new write admission until resolved but does not authorize deleting it.
The free-space floor is a point-in-time check, not a shared-volume guarantee
across independent namespaces or other processes. The module is intended for
local filesystems on macOS and Linux; Linux needs `openat2` and filesystem birth
metadata. Do not enable unverified platforms or treat cache paths as a sandbox.

## Report storage pressure and growth (#4883)

From a source checkout with Node 22.12 or newer on macOS or Linux, pass only
roots you want to measure. Keep report files **outside** measured roots so the
reports do not inflate their own measurements. For example, with explicit
`$artifacts` and `$builds` paths:

```sh
node scripts/storage-pressure.mjs report \
  --root "artifacts=$artifacts" --root "builds=$builds" \
  --budget artifacts=1073741824 --budget builds=4294967296 \
  --min-free-bytes 5368709120 > before.json
# Run the same report command after the batch, redirecting to after.json.
node scripts/storage-pressure.mjs compare before.json after.json --max-growth-bytes 104857600
node scripts/storage-pressure-bench.mjs
```

`report` emits JSON even when a threshold is breached. Exit 0 means within
limits, 1 means any logical budget, free-space floor, or logical growth limit
was breached, and 2 means invalid input or failed measurement. Budgets and
growth limits are inclusive maxima; the free-space floor is an inclusive
minimum. Budget and floor flags are optional. `compare` requires the same
names and canonical paths in both snapshots and takes an explicit per-root
maximum increase; one root shrinking never masks another growing. Compare
reports from the same machine and workload; snapshots are not taken atomically.

- `logicalBytes`: file lengths summed per path, including each hardlink name.
- `allocatedEstimateBytes`: regular-file `st_blocks × 512`, with hardlinks
  counted once **within each root**. Not exclusive physical usage or a prediction
  of reclaimed bytes: copy-on-write extents, filesystem compression, snapshots,
  external links, directory metadata and other filesystem overhead may differ.
- `volumeAvailableBytes`: filesystem blocks available to the caller, not a
  root's usage or a quota; roots on a volume may report the same free space.

The report reads metadata only, rejects overlapping roots and final-component
symlink roots, and counts but skips symlinks, special entries and other devices
under a root. Scan trusted, idle roots: this is not a security boundary against
concurrent path changes and it cannot detect every in-place file update. A
traversal or permission error fails the command instead of returning a partial
success. Reports reveal the canonical root paths; review before sharing.

The benchmark takes no paths and creates a fresh private directory under
`/tmp`, removed on normal completion or a handled error. It replays the same
100 tasks per mode, measuring growth every 10 tasks. Dedup stores SHA-256
addressed blobs plus per-task references; cold gzip compresses artifacts after
10 subsequent tasks; both compare with independent files and verify all 100
restores. A separate baseline vs. predictive replay uses only past transitions,
stages at most one synthetic build result, and counts hits, misses, discarded
work and time spent in the foreground vs. prewarming. Timing is observational,
not a production speedup claim. An interrupted process can leave its disposable
directory; remove only that run's `nekko-storage-pressure-*` directory when idle.
There is no cache integration, automatic prewarming, cleanup or quota enforcement.

## Working habits

- Run a dry-run before/after large development batches. Keep a small number of active verification sandboxes.
- Retire merged, clean worktrees through Git only after confirming no active processes or unpublished work. This command deliberately does not delete checkouts or branches.
- Avoid permanent per-task Rust pools; use a few explicitly owned toolchain/profile-compatible pools, with protection for current consumers.
- Never point two checkouts at the same writable dependency install. Use a private copy-on-write snapshot for disposable verification checkouts only (see below).
- Do not blanket-delete `.cache`: model downloads live there.
- CI capture and performance artifacts have explicit 14-day retention. Published PR evidence has separate durable storage. Changing retention does not retroactively delete old artifacts.

## Internal dependency pilot requests

These daemon requests are disabled unless the local operator starts the daemon
with `NEKKO_INTERNAL_DEPENDENCY_PILOT` set to an operator-owned JSON pin. This
is not a chat setting, a UI rollout, or an isolation claim. Restart without the
pin to disable all experiments; omit `node` or `rust` to disable either path
independently. The daemon does not search `PATH`, fetch binaries, or install a
toolchain for the experiments.

The pin contains `profile`, `project`, the canonical saved primary repository
`source`, and the exact trusted `revision` commit ID. Optional `node` contains
canonical `binary`, `npmCli`, `nodeVersion`, `npmVersion`, `abi`, `distribution`,
`libraries` (exact additional local dylibs needed, if any), and separate
`allowSeed` and `allowRestore` booleans. Optional `rust` contains native
`toolchain`, `clang`, `linker`, `sdk`, `sccache` and `buildIdentity` pins. All tool
paths refer to an already provisioned, operator-trusted distribution, independent
of the checkout or its scripts. Use synthetic fixtures and keep the tool pins
current; the caller must not offer one as an input to the daemon request.
The Node probe and seed share the same isolated startup: the loader may open
`/` itself, not its subtree, and `OPENSSL_CONF` is pinned to `/dev/null` instead
of reading a host config. npm's update notifier is disabled as well. This does
not grant network, live checkout, cache write, or additional executable access.

On the local app wire, use `chat:prepareDependencies` with one object:

- `{sessionId, workspaceId, action: "pilotStatus"}` → `{recipeId, options}`. An
  eligible option does not promise a cache hit or build success.
- `{sessionId, workspaceId, action: "pilot", option, recipeId, confirm: true}`
  starts only `restore`, `seed`, or `warmRust` as selected. Each is a separate
  explicit confirmation. `{sessionId, workspaceId, action: "cancel", recipeId}`
  cancels a matching active request, even if its revision changed meanwhile.

Only a daemon-owned, trusted group checkout at the exact pinned commit qualifies.
Seed and warm materialize plain tracked blobs in a bounded, leased export. They
never look to the live checkout for credentials or copied dependencies. The seed
uses only its scope's read-only offline npm cache (empty unless provisioned
independently); Rust does not fetch or use host Cargo sources. A restore compares
tracked inputs to the pinned tree and never replaces an existing install. Neither
success changes the saved setup recipe's readiness.

Admission charges both retained pilot stores in the active profile, including
older pins, before reserving space for the export and conservative stage
headroom. The Node and Rust adapters enforce stricter limits on their own stores.
The npm seed's live scan still charges an entry that vanishes while npm is
renaming temporary files, and a strict scan must pass after npm exits and
before publication. These checks are not filesystem quotas or a user-facing
cache inventory. There is no user-facing cleanup
or adoption of interrupted temporary exports. In this narrow pilot, the daemon
runs at most one action at a time, stops it when foreground work arrives, and
releases authorization, process and storage guards before admitting overlapping
work. There is no automatic fallback, retry, or reuse by ordinary commands.

Local verification on Apple Silicon macOS 27.2.1: the ignored
`dependency_pilot_seed_and_restore_through_daemon_wire` test passed with an
operator-pinned, already installed Homebrew Node 26.8.1/npm 11.19.0 and an empty
cache (local workspace fixture only). The ignored
`node_bootstrap_keeps_seed_permissions_scoped` test uses the same
`NEKKO_TEST_DEPENDENCY_NODE` pin to check the sandbox directly. A separate
confirmed `warmRust` smoke run compiled a path-only two-crate fixture twice with
sccache 0.23.0 and no live checkout target; the fresh export on the repeat
produced a different cache artifact. Neither test establishes a speedup.

## Internal managed Rust compiler pilot

This is an internal daemon component, not a product setting. It does not
change the Cargo target pool below, global Cargo settings, or normal builds.

Integration lives in `crates/nekkod/src/dependency_warm.rs`:

1. Resolve the authenticated **local** owner, profile, canonical repo identity,
   managed checkout and its saved project marker, trusted revision and vetted
   source context on the daemon. Read the active profile's
   `dependencyProjects: [{id, name, boundary: "group", reuse: "private" | "project", workspaceIds}]`.
   Call `Scope::for_group(&settings, Membership { principal, profile,
   managed_project, workspace, repo, trust, sources })`. No client-supplied
   scope or path, no guessing a repo from its name, and no isolated-domain or
   remote route. A private or ambiguous group is rejected before tool launch.
2. Create `Service::new(owned_root, Tools { build_identity, rust_toolchain,
   clang, linker, sdk, sccache }, Arc<dyn Policy>)` once per daemon. Use a new
   child of a canonical daemon-owned data directory. Use exact trusted native
   tools (not shims), with a version identity covering Rust, linker and SDK.
   Set `sccache` only for a tested local Unix-socket-capable install; the runner
   does not install it or look it up on `PATH`.
3. After the person approves the exact operation, call `start(Request { scope,
   checkout, revision, approval, source, vendor, purpose, cache })`. Bind the
   grant to the recipe and exact materialization, not just a branch name. The
   source is a leased, immutable, canonical export (never a live worktree or
   a copy of ignored/local inputs); `vendor` is an optional approved relative
   Cargo vendor directory within it. Keep the lease until the returned `Job`
   reaches a terminal state. `Purpose::Warm` requires `Cache::Local` and an
   idle daemon; `Purpose::Compile` is an explicitly approved foreground run
   of the same fixed recipe and can use `Cache::Off`. Neither returns an
   executable or a mutable target tree.
4. Implement `Policy::approved(&Request)` as a fast current check of local
   authorization, membership, trust, source lease, revision, toolchain and all
   relevant grants. Revoke it immediately on any change; do not capture a
   stale boolean. `Policy::idle()` is the foreground/pressure gate. Call
   `preempt_warm()` when foreground work arrives; for shutdown call
   `cancel_active()` and await its `Job::wait()`. `Job::cancel()` is shared by
   deduplicated handles. `Job::state()` reports progress. `Busy` is an internal
   result with no job, scope details, or automatic retry. Do not expose other
   projects' activity or global disk information.

The macOS runner allows only pinned tools, approved files, scratch writes and
one private Unix socket for a job's local sccache server. It uses clean process
environments, frozen Cargo resolution and `cargo test --no-run` with one Cargo
job. It rejects build scripts and proc macros in resolved Cargo metadata,
checkout/ancestor Cargo overrides, missing lockfiles and missing dependencies.
Compiler caching never turns incremental compilation off. Job wall time is
120 seconds, with per-process CPU/file limits and reduced warm priority. The
runner reserves free space before starting and rechecks volume and owned-tree
usage while running: 1 GiB free-space floor, 2 GiB store ceiling, 512 MiB scratch
ceiling and a 256 MiB sccache disk target. These are admission and cancellation
checks, not synchronous disk quotas. Contents of job outputs are discarded at
completion; completed sccache entries may remain. An interrupted scratch tree
is not adopted. Crash recovery, idle cache reclamation, and tool/runner rollout
aren't implemented here. No credentialed source setup, custom build recipes,
cross-checkout hit guarantee or path normalization is provided.

## Opt-in Cargo target pool

On macOS or Linux with Python 3.11+ and Cargo, choose a **new** absolute, canonical
pool directory on a local filesystem, outside all checkouts and `CARGO_HOME`.
For example, from the checkout where you want to build:

```sh
export NEKKO_STORAGE_POOL="$HOME/.nekko-cargo-pool"
scripts/storage-pool.py init --slots 3 --budget-bytes 21474836480
scripts/storage-pool.py warm -- build -p nekkod --locked
scripts/storage-pool.py run -- build -p nekkod --locked
scripts/storage-pool.py status
# Optional: consent to idle pool eviction on this invocation only.
scripts/storage-pool.py run --evict -- check -p nekkod --locked
```

`warm` runs Cargo now to populate the cache. It uses the same scheduler as
`run`: an idle compatible slot wins over an empty one. Use exactly the same
arguments and working directory to reuse it. Slots are shared capacity, not
shared artifacts across worktrees: the key includes the physical checkout,
Cargo and Rust versions, Cargo arguments (including profile, target and
features), config contents and common compiler environment settings. Cargo
remains responsible for invalidating inputs such as changed source and lockfiles
within that checkout. No background builds are started.

A kernel lease follows Cargo for the build. If its slot or the scheduler is
busy, capacity is exhausted, the pool is unavailable, or options are not
supported, the wrapper logs the reason and runs ordinary Cargo with the original
arguments and environment. Explicit Cargo output paths always take precedence.
Pool only `build`, `check` and `test --no-run`; other commands use ordinary Cargo.
Use the pool for trusted builds only. Do not point ordinary Cargo, another
cleanup tool, a long-running app, or unpublished evidence at a pool slot: those
consumers don't participate in the lease protocol.

The 1–16 slot limit is fixed at initialization. The byte budget measures
logical file sizes at admission, not a disk quota: a running build may grow
past it, and fallback builds don't count. `status` reports a best-effort
snapshot. Nothing is deleted by default. `--evict` allows the scheduler to
remove only verified, idle targets it created, oldest admission first, when
needed to admit a build. It never adopts existing directories or follows
symlinks during removal. An interrupted deletion or damaged pool can require
manual inspection; switch to a fresh path instead of trying to force reuse.

Run `node --test scripts/storage-pool.test.mjs` for disposable fixtures. The
routine script test inventory also discovers this test. Production builds,
`package.json`, and the existing cleanup command are unchanged.

## Current limitations

File sizes are logical bytes, not NTFS allocated sizes. Newest modification is used conservatively instead of access time (reads need not update timestamps). No background scheduler or automatic disk quota is installed. Existing model/runtime/toolchain installations and hosted historical artifacts require separate inventory and consent, not silent deletion.

## Reuse Node installs for disposable verification (#4879)

This helper is **opt-in and scripts-disabled**. It needs a supported Node
version (see `engines`), standard npm 11 on `PATH`, and macOS or Linux. For
APFS snapshots, install Apple Command Line Tools or Xcode. Linux attempts
forced reflinks where the filesystem supports them. Keep the disposable
checkouts and cache on the same volume. For example, from the repository:

```sh
fixtures=$(mktemp -d)
mkdir "$fixtures/first" "$fixtures/second"
mkdir -m 700 "$fixtures/cache"
for name in first second; do
  git archive HEAD | tar -xf - -C "$fixtures/$name"
  node scripts/storage-installs.mjs "$fixtures/$name" --disposable --cache "$fixtures/cache"
done
```

The first run reports `isolated-install`. If a compatible snapshot can be
published and cloned, the second reports `snapshot-hit`. Omit `--cache` for
an isolated install without reuse. From a successful target, continue with the
build and resolution checks in [the isolated typecheck runbook](runbooks/worktree-typecheck.md).
To benchmark your own setup, time the two invocations separately and compare
against `npm ci --ignore-scripts --no-audit --no-fund` in a third fresh export
with its own empty npm cache. Record the reported mode, not just elapsed time.

- The helper never invokes npm in the target or touches an existing dependency
  tree. It installs from copies of the lockfile and workspace manifests in
  private temporary storage, then moves only the verified `node_modules` trees
  into the disposable checkout. Do not run other writers there during install.
  Paths inside another checkout's `node_modules` resolution scope are refused.
- Only lockfile v3, literal workspace paths, unbuilt workspace bins, and
  integrity-pinned public npm packages are supported. Project `.npmrc`, local
  file or Git dependencies, source symlinks and existing dependency trees are
  refused rather than silently using different semantics. The npm subprocess
  has no inherited credentials, proxies, user config or lifecycle overrides.
  Use the normal development recipe instead if you need any of those inputs,
  native/Electron installs, or package lifecycle scripts.
- The cache key covers lockfile and workspace manifest bytes, npm and Node
  identity, install policy, platform/architecture/ABI, OS/libc and local volume.
  Restore verifies the file bytes, tree shape, modes and links. Workspace links
  are relative and point into the receiving checkout. Hardlinks, escaping links
  and special files are rejected. There is no writable sharing across targets.
- A busy, incompatible or corrupt cache, failed clone or oversized snapshot
  falls back to an isolated `npm ci` for supported project inputs. A result
  missing a compatible optional dependency is not published. Cache publication
  is atomic; in-use installs never depend on a retained snapshot.
- The tool-owned `storage-installs-v1` cache keeps at most three snapshots and
  2 GiB of logical bytes plus per-entry overhead within that budget. It evicts
  least-recently-used entries and discards entries not used in 14 days, on use
  only. This is not a physical disk quota and does not cover temporary npm
  downloads or installed checkouts. Backups or network shares are not supported.
  If interrupted, discard the disposable target; an abandoned cache `.lock`
  can be removed after confirming no installer is using that cache. Likewise,
  remove the dedicated cache and disposable exports only when idle.

Only use the helper and cache with trusted input and tools under the same local
user. The digest detects corruption, not replacement of both the data and the
metadata by a same-user writer. APFS was exercised locally; Linux reflink and
Windows support were not verified (Windows is not supported by the helper).

## Verified Node snapshot adapter

This is an internal, default-off adapter in `crates/nekkod/src/dependency_snapshots.rs`,
not a new setup setting or a call to the disposable CLI above. It does not run
on worktree creation, restore of a chat, or read-only admission. There is no
change to the normal npm workflow.

### Daemon integration contract

1. Before explicitly requested dependency preparation, resolve the authenticated
   principal and the current profile, domain, project, repository membership,
   trust epoch and registry context into a `Scope`. Supply `Context` with that
   scope, the canonical daemon-managed storage root, and a pinned `Toolchain`
   from the trusted runtime resolver (canonical `node` and `npm-cli.js`, Node and
   npm versions, Node ABI and architecture, platform release, distribution ID).
   Set `reuse_allowed` only for a trusted ref, explicit same-project reuse,
   and a supported execution boundary. Never derive authority or the toolchain
   from checkout paths, environment variables, project helpers or request IDs.
2. The provisioner owns the `0700` path returned by
   `scope_storage_root(managed_root, scope)` and its `npm-cache` child (only
   required for seeding). Neither the store nor its parents may be controlled
   by worktree code or exposed to tools that can write there. This is a
   corruption check against a trusted receipt, not protection from a writer
   who can replace both the receipt and the tree. Use the caller's enforced
   boundary and storage budgets; mode bits alone are not a same-user sandbox.
3. Run `restore(&context, reserved_checkout, still_authorized)` on a blocking
   worker. Keep the checkout, its ancestors and the storage root stable under
   daemon ownership and hold an exclusive checkout reservation until the call
   returns. Revalidate the policy or lease via `still_authorized`; the final
   policy check and rename must be covered by the same admission reservation.
   A hit verifies the receipt, full seed and full APFS clone before atomically
   activating a single `node_modules`, without overwriting an existing entry.
   `Ok(())` means files are present, not that lifecycle scripts, native modules,
   any build, or the first workload are ready. Do not run `npm ci` over a hit.
4. `Err(Unavailable)` leaves the checkout unmodified by restore and starts no
   process. Map a miss, busy or corrupt entry to an already-approved **separate**
   local install only after rechecking checkout placement, policy, scope,
   and the install's own permissions. For revoked authorization or unsafe input,
   do not treat the reuse request as approval to proceed. Refuse any fallback
   that requires broader permissions or cannot be enforced in the same boundary.
5. Seeding is a separate explicit action:
   `publish_offline_seed(&context, clean_export, seed_approved, still_authorized, run_offline)`.
   `clean_export` must be a fresh, reviewed, trusted commit export created and
   reserved by the daemon, not a worktree, `.worktreeinclude` output, dirty copy,
   user-provided tree or installed checkout. The adapter stages only manifest
   and lockfile bytes, and calls the daemon's synchronous `run_offline(Command)`
   with the fixed scripts-disabled npm invocation. The runner must preserve
   arguments, environment and umask, restrict the child and descendants to the
   same boundary and authorized paths, enforce offline operation, honor
   cancellation and return only after all descendants stop. No host cache,
   credentials, shell, project helper, implicit download, source build or
   lifecycle execution is needed. A successful seed does not modify the export.

The pilot accepts Apple Silicon macOS on the same local APFS volume, npm 11,
lockfile v3, integrity-pinned public registry tarballs and literal, unbuilt
workspace links. Multiple workspace `node_modules` roots, custom npm config,
unsupported manifest semantics, existing installs, source symlinks, and ancestor
`node_modules` are refused. The store takes a nonwaiting scope lease and retains
at most three entries and 2 GiB of logical bytes plus accounted per-file overhead
within that limit. Entries older than 14 days are misses. It does not delete
stale, corrupt or interrupted entries; a future managed, lease-aware cleanup
must do that. The limit is not a physical disk reserve or a staging quota.
No platform or runtime beyond this fixture is verified. Keep the adapter off
until admission, fallback, budgets, recovery, and workload gates are verified.

To repeat the offline synthetic fixture on an APFS Mac, point the benchmark at
managed Node/npm executables (the npm symlink must resolve to `npm-cli.js`):

```sh
NEKKO_BENCH_NODE=/absolute/path/to/node NEKKO_BENCH_NPM=/absolute/path/to/npm \
  cargo test --locked -p nekkod --bin nekkod --profile dev-daemon \
    verified_restore_vs_warm_npm -- --ignored --nocapture
```

## Deferred Git checkout experiment (#4882)

Use Node.js and a Git version that supports `git --no-lazy-fetch` (verified
with Git 2.55) on macOS/Linux. This developer CLI is opt-in;
Nekko Agent still opens and creates normal worktrees by default. Start by
pinning a **local, trusted repository** to a commit:

```sh
source=/absolute/path/to/repository
commit=$(node scripts/storage-checkout.mjs pin "$source" HEAD)
node scripts/storage-checkout.mjs ls "$source" "$commit"
node scripts/storage-checkout.mjs read "$source" "$commit" README.md

checkout=$(node scripts/storage-checkout.mjs checkout --disposable "$source" "$commit" scripts)
node scripts/storage-checkout.mjs expand "$checkout" docs
```

`ls` emits NUL-delimited `git ls-tree` records (mode, type, OID, tab, path).
`read` emits raw blob bytes, including a symlink's stored target text rather
than following the link. Neither opens mutable source files, installs Git
hooks, or fetches missing objects. Commands buffer up to 64 MiB of Git output;
use plain Git for larger queries. This is not a virtual filesystem mount.

Only `checkout --disposable` writes files, into a newly generated private
`/tmp/nekko-checkout-*/checkout`. It uses a standalone detached shallow Git
repository with no remote, hardlinks, or object-store dependency on the source.
The shallow transfer still copies the pinned tree's objects: sparsity saves
working files, not the pinned tree's blob transfer. Cone mode includes files at
the top level and alongside ancestor directories. Omit directories for root
files only, or use `--full` for all tracked files. `expand` adds directories to
an existing cone and refuses ordinary worktrees, moved HEADs, and dirty,
untracked, or ignored files. Do not run other writers during materialization
or expansion. There is no implicit submodule checkout or smudge/LFS filter;
projects that depend on those need the standard checkout workflow.

Manually retire only the private parent of the exact path printed by `checkout`,
after checking that no process uses it and saving anything you intend to keep.
No source branches, worktrees, or files are deleted. A commit that still needs
virtual access must remain available in the source object store.

For a one-shot verification command, use the runner instead of managing a
checkout yourself:

```sh
node scripts/storage-checkout-verify.mjs --disposable "$source" "$commit" --full -- node --test path/to/test.mjs
```

Use `--full` when the test runner resolves files outside a small explicit
cone. The command receives private `HOME`, `TMPDIR` and XDG paths and does
not inherit credentials or other shell variables except `PATH`. It runs
without a shell or stdin. The runner removes its private directory after
success or command failure and propagates the exit status. Export any evidence
you intend to keep before it exits. This is a filesystem workflow, **not** an
OS permission or network sandbox: run only trusted commands and avoid
background processes. A forcibly interrupted runner can leave its temp area.

Run `node scripts/storage-checkout-bench.mjs` to repeat the fixture-only
benchmark. Native APFS `clonefile` is a benchmark-only experiment on a warmed
plain-file seed, not a checkout mode, shared cache or app behavior. See [the
measured results](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/storage-checkout-benchmark.md).
