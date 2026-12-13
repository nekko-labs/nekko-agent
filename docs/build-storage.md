# Keeping development storage bounded

Use `npm run clean:builds` periodically to preview reproducible outputs older than 14 days. Review the JSON before running `npm run clean:builds -- --apply`. Add `--global` for recognized user-level download caches; add `--protect=<absolute-path>` for other consumers. Immediate cleanup requires `--older-than=0`.

The command never removes worktrees, source, tracked files, .shots evidence, app data, model directories or installed Rust toolchains. It skips junctions, protects primary dev dependencies/runtime/output/dev-daemon and skips checkouts whose tracked files cannot be verified. Windows refuses active build/install processes and protects processes referencing secondary checkouts. On Unix, stop builds/apps and pass `--idle-confirmed` before applying; automatic process checks are not implemented there.

Deletion is irreversible; rebuilding/refetching needs tools, network and time. Preserve diagnostic/release evidence independently before retiring a checkout. A failed deletion can be partial and is reported; don't blindly retry while another process uses the directory.

## Working habits

- Run a dry-run before/after large development batches. Keep a small number of active verification sandboxes.
- Retire merged, clean worktrees through Git only after confirming no active processes or unpublished work. This command deliberately does not delete checkouts or branches.
- Avoid permanent per-task Rust pools; use a few explicitly owned toolchain/profile-compatible pools, with protection for current consumers.
- Never point two checkouts at the same writable dependency install. Use a private copy-on-write snapshot for disposable verification checkouts only (see below).
- Do not blanket-delete `.cache`: model downloads live there.
- CI capture and performance artifacts have explicit 14-day retention. Published PR evidence has separate durable storage. Changing retention does not retroactively delete old artifacts.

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
