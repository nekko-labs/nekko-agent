# Projects and dependencies

Group related repositories without changing what your agents can access. If you use a managed Git worktree, you can read code before preparing dependencies. Keeping writable installs in each checkout can take more disk space, but prevents one checkout's install from changing another's.

**Separate security domain is unavailable.** A repository group, a profile and a private dependency cache are not project-wide security boundaries. Managed placement and dependency preparation are local pilots. Same-project reuse and the setup, cache and pilot controls described below are experimental, not generally available.

## Choose how to group your repositories

In **Settings > Git > Repository projects > New project**, choose **Group repositories**, name the project and select folders already saved in the active profile. A profile keeps your settings and sign-ins and can contain several groups. A group records which folders belong together. Before you select **Create repository group**, check that you can start new chats with those folders in a local macOS worktree using Nekko’s built-in tools. External agents and interactive terminals are not supported. Cancel and leave those folders ungrouped if you need those routes; Settings cannot edit or remove a group yet. It does not grant new access, restrict tools or code that already have access to other files, move existing checkouts, or change your sign-ins or connected computers.

**Separate security domain** is a different design, not a stronger setting you can turn on today. It would require a compatible runner that separates repository storage, chat and tool activity, execution, credentials and network access. Keeping separate copies and rebuilding without a shared cache can make setup slower and use more disk space. No computer or tool combination qualifies today, including Docker hosts. Nekko refuses to create the domain rather than substituting a group. If enforcement becomes available in the future, a route that loses it must stop rather than run with wider access.

**Private to each worktree** is the default for managed dependencies. **Reuse within this project** records explicit trust in the selected repositories and package registries. It does not authorize downloads, scripts, builds or background jobs, and it cannot make an ineligible checkout reusable. Keep unknown or untrusted inputs private; if you need to run untrusted code, use an execution environment that enforces the boundary you need. See [tool permissions and sandbox limits](../context-memory-safety.md), [Privacy Shield](../privacy-shield.md) and [network controls](../connections.md) for separate protections. Cache scope does not control what chat context goes to a model or connector.

## Company and personal data

A repository group is an organizational choice. It does not partition your chat history, model context, search results, notifications or connected accounts. For example, putting company repositories in one group and personal repositories in another does not stop a tool with access to both from reading both. A private cache changes where package data goes, not which files code can read.

If company policy requires an enforced boundary, **do not use a group as a substitute**. Keep that work in an environment approved by your organization. Check which folders, model providers and connectors are authorized before opening the chat. Linked worktrees share Git history and refs. Never put secrets into a dependency snapshot.

## How managed worktrees are prepared

The local daemon’s dependency manager checks the saved project, cache policy, checkout and supported route before managed setup. All folders in a managed chat must belong to one project. An eligible new worktree can live on the same volume outside the primary repository. The daemon checks the destination and its ancestors on creation and restore so Node cannot silently pick up the primary checkout's `node_modules`. If the location or managed launch cannot be verified, it stops instead of using an ordinary host checkout or shell. Existing legacy checkouts keep their paths and setup behavior. See [Git settings and worktrees](../git-panel.md#git-settings-and-worktrees).

<svg viewBox="0 0 360 344" width="360" height="344" role="img" aria-labelledby="dependency-flow-title" aria-describedby="dependency-flow-desc" style="display:block;width:100%;max-width:30rem;height:auto;margin:20px auto;">
  <title id="dependency-flow-title">Managed worktree dependency flow</title>
  <desc id="dependency-flow-desc">A profile's repository group goes through the local daemon's checkout and runner checks. If the checks pass, each worktree has its own writable install and outputs. An experimental same-project cache can supply verified copies to eligible worktrees; it is not a shared install or a security domain.</desc>
  <path d="M180 43v22m-4-4 4 4 4-4 M180 118v18H90v22m-4-4 4 4 4-4 M180 136h90v22m-4-4 4 4 4-4" fill="none" stroke="var(--muted)" stroke-width="1.5" />
  <g fill="none" stroke="var(--muted)" stroke-width="1.25" stroke-dasharray="3 4">
    <path d="M180 282v-20H90v-25 M180 262h90v-25" />
  </g>
  <path d="m86 241 4-4 4 4m172 0 4-4 4 4" fill="none" stroke="var(--muted)" stroke-width="1.25" />
  <g text-anchor="middle" fill="var(--ink)" font-size="15" font-weight="650">
    <text x="180" y="22">Profile → repository group</text>
    <text x="180" y="88">Local daemon checks</text>
    <text x="90" y="180">Worktree A</text>
    <text x="270" y="180">Worktree B</text>
    <text x="180" y="303">Same-project cache</text>
  </g>
  <g text-anchor="middle" fill="var(--muted)" font-size="13">
    <text x="180" y="108">Membership · checkout · runner</text>
    <text x="90" y="201">Private install and outputs</text>
    <text x="270" y="201">Private install and outputs</text>
    <text x="180" y="323">Experimental · verified copies only</text>
  </g>
</svg>

The managed setup pilot is for local daemon-managed macOS worktrees using built-in tools. The managed shell starts offline with its own home and npm, pnpm, uv, pip and Cargo caches. Writable `node_modules`, `.venv`, Cargo `target` and incremental outputs stay with the checkout. This path does not inherit host package caches or registry credentials. It needs tools already installed, and an offline miss does not authorize a download. External agent adapters and interactive terminals are outside this pilot.

Read-only work does not run saved setup when a chat opens, a checkout is restored or a manifest is found. Where the experimental desktop **Dependencies** control is available, select the checkout, review its saved commands and working directories, then confirm **Run saved setup**. The daemon runs the commands in saved order and stops on failure or cancellation. A command that explicitly needs setup stops until setup succeeds; read-only work can continue. Success applies to the reviewed recipe and revision in this daemon, not to the integrity of everything installed. Review a changed recipe again; inspect command output and partial files before retrying after a failure or cancellation.

## What can be reused, and what it costs

The experimental paths are independent. None is required for read-only work, and none shares a writable install, uses a remote cache or falls back to host caches.

- **Verified npm packages:** The narrow same-project experiment reuses checked package tarballs, not `node_modules`. It is scoped to the local user, profile, project, canonical repository, trusted revision and registry context. Only a compatible, clean checkout with pinned public npm inputs qualifies; private worktrees, private registries and other package managers do not participate. Approved setup still runs against checkout-local copies. A cold cache needs approved offline inputs; it does not widen access.
- **Verified Node snapshots:** Separate, explicitly approved seed and restore actions require an operator-enabled Apple Silicon pilot and trusted, pinned public npm inputs with install scripts disabled. A restore checks both the stored and staged trees, including contents, modes and workspace links, before activating an independent writable install. It never replaces an existing install. If it cannot verify the snapshot, it stops; any local install requires its own authorization. A verified tree is not proof that a workload needing native builds or lifecycle scripts will run.
- **Local Rust compilation and warming:** A separately approved Apple Silicon macOS experiment compiles tests without running them from a pinned source export. Eligible compiler artifacts can be reused through a local `sccache` server; Cargo sources, targets and incremental state are not shared by that server. Warming needs its own approval, runs only while idle, and can be canceled or give way to foreground work. There is no automatic prewarming, host fallback or change to ordinary Cargo builds.

Cold scoped caches may be slower than a warm host cache. Copying, verification and unused warm work have costs, and a fast copy does not make a first passing test faster by itself. Compare cold and warm runs at the same revision and toolchain through the first passing test and a repeat edit. Include preparation, verification, cancellation, disk growth and foreground responsiveness. These pilots are not a measured speedup or a cross-platform support promise.

## Storage and cleanup

The daemon accounts for space in the npm project cache and reserves room before publishing entries. A budget and free-space check can refuse optional writes; they are not hard filesystem quotas. Only verified idle entries are eligible for reclamation. Active leases, worktree files, user data and unmanaged caches are not cleanup targets. The experimental **Manage cache** controls apply to owned npm project entries, not the whole computer or private checkout installations. Budget changes and cleanup both require confirmation. Saving a lower budget can evict idle entries. Logical bytes removed need not equal physical disk space reclaimed.

For the tools available outside the pilot, see [Storage](../storage.md). For where chats and settings live, see [Architecture](architecture.md#where-data-lives).
