---
title: "Build storage maintenance"
area: platform
split-from: SPEC.md (2026-10-22)
---

# Build storage maintenance

Implemented maintenance command (Windows cleanup validation in progress): `npm run clean:builds` previews reproducible outputs across registered worktrees and known shared Rust pools; `-- --apply` explicitly deletes eligible outputs older than 14 days by default. `--older-than=0` permits an immediate approved cleanup. `--global` includes known download caches, not model downloads, user app data, toolchain installations, source, branches or evidence. Tracked files, junction targets and primary development app dependencies/runtime/output/dev-daemon are protected. Git ownership/access failures skip the affected checkout rather than changing trust settings. Windows checks active build/install processes and runtime executable paths; Unix apply requires explicit idle confirmation because automatic ownership detection is not implemented. Extra active paths can be protected with `--protect=<path>`. No automatic worktree removal or background deletion. Transient capture/performance CI artifacts now expire after 14 days; durable PR evidence follows the existing publication policy.
 Cloud (paid, hosted)

- **Cloud foundation** `[shipped]`, multi-account hosted edition wrapping the same engine + renderer per account; email+password auth, bearer tokens, per-account data isolation, entitlements (free/pro/team) gated server-side. The OSS app never license-checks.
- **Phone↔local-model relay** `[shipped]`, see "Phone remote control" above: relay v2 + device registry + revocation + managed instance on Fly.io. The relay carries an **entitlement gate** (`NEKKO_RELAY_AUTHZ_URL` → the cloud's `/api/relay/authorize`, which checks the account and returns the plan's device allowance) so the managed relay becomes a paid Cloud perk at launch while self-hosting stays free; the gate is off during beta.
- **Payments (Stripe)** `[shipped]`, Checkout (upgrade to Pro/Enterprise) + Customer Portal (manage/cancel) + signature-verified webhooks that drive an account's plan (and therefore its entitlements). Hand-rolled against the Stripe REST API (no SDK dependency) and gated on `STRIPE_SECRET_KEY`, so the cloud server runs fully without a Stripe account; real charges light up once keys are configured.
- **ZDR + cloud history/files** `[planned]`, retention modes, ZDR badges + audit log. Cloud history is end-to-end encrypted, not just encrypted at rest (see "End-to-end encrypted sync for Pro and Enterprise"; foundation implemented 2026-10-22).
- **Managed connectors** `[planned]`, pre-registered OAuth apps for Gmail/Drive/Slack/Discord.
- **Relay tiers + free push + fair-share limiter** `[planned]`, see "Hosted relay tiers, free notifications and what the server may know" under phone remote control: free content-free push for all, a limited and fair-queued free traffic tier, Cloud lifts the limits, self-hosting gets everything for free.
- **PII-free server analytics** `[planned]`, aggregate counters only (platforms, versions, coarse region, content-free event names, tier and limit hits), daily-salted identifiers, 24-hour raw-log rotation, a visible opt-out on both apps.

## Opt-in Cargo target pool

Developers can opt into a fixed number of reusable Cargo target slots without
changing existing build commands. A warm build prepares a slot for the same
checkout and build settings; leases prevent concurrent writers and protect
active slots from cleanup. When a lease cannot be granted, normal Cargo still
works. Disk accounting is an admission budget, not a hard quota. Reclaiming
space is per-invocation opt-in and limited to idle, wrapper-owned build output;
existing targets, checkouts and user data are not eviction candidates.

Implemented for unprivileged macOS and Linux with Python 3.11+. Verified locally
on macOS with disposable concurrency, ownership and eviction fixtures and an
offline Cargo build. Linux runtime verification and full-workspace performance
measurements remain open. See the [usage guide](../../docs/build-storage.md).

## Managed dependency-cache storage

Daemon foundation implemented; not wired to setup, settings, or a user-facing
cleanup action. An authorized local cache namespace can account for logical
bytes, estimated allocated bytes, and outstanding writer reservations without
listing other scopes or disclosing volume free space. An optional write must
fit the namespace budget and pass a disk reserve check. Over-budget or
age-based cleanup may reclaim only idle slots the daemon created; it never
adopts unmanaged stores. Cleanup and admission refuse unsafe links, substituted
paths, and ambiguous ownership. Interrupted slots stay unavailable until their
previous users have stopped and the daemon can safely discard them.

Acceptance before enabling: retain leases through worker and descendant exit,
verify bounded growth, preserve neighboring domains and unmanaged files under
pressure, and keep unsupported or interrupted caches unavailable. Usage for
active slots is a baseline plus reservations, not a live size or a filesystem
quota. See the [daemon integration contract](../../docs/build-storage.md#managed-dependency-cache-storage).

## Opt-in storage budgets and growth checks (#4883)

Developers can measure explicitly named local roots, set per-root logical byte
budgets and a free-space floor, and compare two matching snapshots with a
per-root growth allowance. A breached threshold must be distinguishable from
an invalid or incomplete scan. Logical sizes, estimated allocated blocks and
volume free space are separate measures, not interchangeable disk savings.

The CLI reads metadata only, discovers no roots, and never manages or deletes
real data. A separate deterministic 100-task experiment runs deduplication,
cold compression and causal one-slot prewarming on fresh disposable fixtures.
Acceptance includes byte-for-byte restores and comparison with untreated
baselines. See [usage and limits](../../docs/build-storage.md#report-storage-pressure-and-growth-4883).
This is developer tooling, not a Settings feature, quota, retention policy, or
production cache change. Verification is fixture-only; production impact is unknown.

## Disposable verification installs (#4879)

Implemented and checked on a macOS APFS fixture: a developer can explicitly opt
in to a local npm snapshot instead of downloading and expanding the same locked
install for each disposable verification checkout. An eligible hit produces
independently writable root and workspace dependency trees, with workspace
links resolving only to the current checkout. Reuse requires compatible
manifest, lockfile, install policy and runtime inputs and checks snapshot
integrity. A miss or unavailable snapshot uses an isolated scripts-disabled
install for supported inputs. Existing dependency trees are not replaced.
The local snapshot store is age-, count- and size-bounded and never cleaned in
the background. No new default install behavior, lifecycle support, shared
writable dependency directory, or cloud cache. Linux reflink verification is
pending; Windows is out of scope. See [the workflow](../../docs/build-storage.md#reuse-node-installs-for-disposable-verification-4879).

## Verified Node snapshots for managed worktrees

An experimental daemon adapter is available for integration, not enabled in
setup. The pilot is for trusted, explicitly opted-in worktrees in the same
project, using a locked public npm install with scripts disabled. It restores
one independently writable dependency tree only after checking the stored and
staged trees, including file contents, permissions and checkout-local links.
Existing installs are never replaced. An unsupported layout, unavailable
store or failed verification leaves the checkout unmodified; an already
approved local install is a separate operation. Reuse grants no network,
script, native build or runtime permissions. Read-only work should not call
it. See the [daemon integration contract](../../docs/build-storage.md#verified-node-snapshot-adapter).

## Deferred Git checkout experiment (#4882)

Implemented as an opt-in developer CLI, fixture-verified on macOS. Read-only
work can list and read committed Git objects without allocating another
checkout. When a tool needs physical files, create a new standalone disposable
checkout at that exact commit, then add directories without dropping the
previous selection. Expansion must refuse normal worktrees and preserve dirty
or unpublished content; the source's checkout, index, refs and configuration
must not change. No implicit network fetch, no shared writable dependency tree,
and no default behavior change in Nekko Agent. Virtual reads do not offer a
filesystem mount, and partial object transfer and product integration are not
implemented. See [the workflow](../../docs/build-storage.md#deferred-git-checkout-experiment-4882).

A one-shot verifier runs a trusted command in a fresh pinned checkout with
private home/temp/cache paths and removes it on normal success or failure.
Its exit status is preserved. This does not restrict OS permissions or network
access. Verified on disposable macOS fixtures; Linux has not been exercised,
and Windows is outside this experiment. APFS copy-on-write is measured only
on a plain-file fixture and is not part of the verification runner.
