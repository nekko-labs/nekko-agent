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
measured results](../reports/storage-checkout-benchmark.md).
