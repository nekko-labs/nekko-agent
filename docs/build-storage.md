# Keeping development storage bounded

Use `npm run clean:builds` periodically to preview reproducible outputs older than 14 days. Review the JSON before running `npm run clean:builds -- --apply`. Add `--global` for recognized user-level download caches; add `--protect=<absolute-path>` for other consumers. Immediate cleanup requires `--older-than=0`.

The command never removes worktrees, source, tracked files, .shots evidence, app data, model directories or installed Rust toolchains. It skips junctions, protects primary dev dependencies/runtime/output/dev-daemon and skips checkouts whose tracked files cannot be verified. Windows refuses active build/install processes and protects processes referencing secondary checkouts. On Unix, stop builds/apps and pass `--idle-confirmed` before applying; automatic process checks are not implemented there.

Deletion is irreversible; rebuilding/refetching needs tools, network and time. Preserve diagnostic/release evidence independently before retiring a checkout. A failed deletion can be partial and is reported; don't blindly retry while another process uses the directory.

## Working habits

- Run a dry-run before/after large development batches. Keep a small number of active verification sandboxes.
- Retire merged, clean worktrees through Git only after confirming no active processes or unpublished work. This command deliberately does not delete checkouts or branches.
- Avoid permanent per-task Rust pools; use a few explicitly owned toolchain/profile-compatible pools, with protection for current consumers.
- Share dependency installs only when lockfile, platform and runtime match. Avoid cross-worktree mutation of a shared install.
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
