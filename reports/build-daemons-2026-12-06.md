# Build daemons agents leave running (2026-12-06)

Issue [#4243](https://github.com/nekko-labs/nekko-agent/issues/4243). Spec: [Running](../spec/desktop/running-monitor.md).

## What was seen

Task Manager showed Java at about 4 GB. The Nekko daemon's `processes:list` (private working set), read at 13:23 on Windows 11:

| Process | Memory | What it was | Where Running put it |
|---|---|---|---|
| `java` 53340 | 1711 MB | Gradle 9.8.1 daemon, `-Xmx3g`, started 12:56 | under a finished chat, as `java` |
| `java` 47696 | 2336 MB | Kotlin 2.4.21 compile daemon, `-Xmx3g`, `--daemon-autoshutdownIdleSeconds=7200` | **Nekko Agent Service** |
| `adb` 38848 | 2 MB | adb server (`fork-server`) | **Nekko Agent Service** |

Both JVMs belonged to an agent's Android work in `.worktrees/phone-compose-refresh/apps/android`: 12 builds in 21 minutes, the last at 13:17 (from the Gradle daemon's log, `~/.gradle/daemon/9.8.1/daemon-53340.out.log`).

## Why

1. **Attribution.** The daemon ties a process to a chat through the nearest noted root above it. The Gradle client (a child of the agent's shell) starts the Gradle daemon and exits when the build ends, so the daemon's parent is gone. The Gradle daemon kept its chat only because a listing had happened to see it while the client ran. The Kotlin daemon, started by the Gradle daemon, had no root in reach and no remembered owner, so it fell to the service: Nekko looked 2.3 GB bigger than it is.
2. **Lifetime.** Gradle keeps an idle daemon 3 hours (`org.gradle.daemon.idletimeout`) and the Kotlin daemon idles 2 hours. Neither JVM hands its heap back to the OS while idle (the Kotlin daemon runs ParallelGC).
3. **macOS and Linux.** The Gradle daemon calls `setsid`, so it leaves Nekko's process group and session: it was never one of Nekko's processes there. It was not listed, and it outlived the app. On Windows the job object holds it and ends it when Nekko quits.

## Options considered

| Option | Verdict |
|---|---|
| A different build system for Android (Bazel, Buck2) | No. Gradle is the only practical Android build, and projects decide it, not Nekko. |
| `--no-daemon` / `GRADLE_OPTS=-Dorg.gradle.daemon=false` for agents | No. Every build would start cold. Agents build in bursts (12 in 21 minutes here), where the daemon earns its keep. |
| Shorter Gradle timeout through `GRADLE_OPTS` (`-Dorg.gradle.daemon.idletimeout`) | Not done. It reaches Gradle only. It would also override a project's own setting without a word, and the Kotlin daemon's lifetime would be unchanged. Nekko stopping idle daemons itself covers every tool and is visible. |
| `kotlin.compiler.execution.strategy=in-process` | Not done. It saves the second JVM but changes how the user's project compiles. It is worth suggesting per project, not forcing. |
| Free memory without stopping (working-set trim, a forced GC) | No. A trimmed JVM pages back in on the next GC; a GC with ParallelGC does not return the heap to the OS. Stopping is the only reliable release, and the next build restarts the daemon. |
| **Recognize build daemons, show them, auto stop the idle ones, stop them on quit** | **Shipped.** |

## What shipped

- Every process a chat's agent starts carries `NEKKO_CHAT_ID`, and a terminal's carries `NEKKO_TERMINAL_ID`. An orphan is traced by the chat its environment names. A Gradle daemon takes on each build client's environment, so it names the chat that built last. A process with no root in reach takes its parent's owner.
- Build daemons are recognized by their command lines:
  - Android: Gradle, Gradle workers, Kotlin, aapt2, adb.
  - .NET: MSBuild nodes, VBCSCompiler.
  - Bazel: its server.
- Each daemon's idle time is tracked.
- **Running → Builds**, grouped by family. Each row shows what the daemon is, the chat that built last, how long it has idled, its memory, and Stop.
- **Auto stop**: 15 minutes by default, or 5, 30 or 60, or never. It never stops a daemon while a Gradle client runs, never the adb server, and never one Nekko did not start.
- Quitting stops the build daemons agents started. On macOS and Linux, Nekko now tracks the descendants that leave its session.

## Not yet verified

- A real Gradle build under the packaged app: the memory freed, and how much slower the restarted build is.
- macOS and Linux: the session-leaving Gradle daemon is unit-tested only.
- Visual captures of the Builds section.
