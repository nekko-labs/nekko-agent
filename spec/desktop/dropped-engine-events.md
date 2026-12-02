---
title: "Recovering from dropped engine events (2026-12-02)"
area: desktop
---

# Recovering from dropped engine events (#2269)

`[implemented 2026-12-02; unit-tested in nekkod (a real hub ring overflowed) and the desktop renderer; not seen live]`

## User intent

A chat should never stay on "Thinking…" after its reply ended, nor show a running reply with pieces missing, because the app fell behind the engine's event stream for a moment.

## What happens

The engine keeps the last 4,096 event frames for each socket (`HUB_FRAMES` in `crates/nekkod/src/hub.rs`). A socket that falls further behind (a busy window, several agents streaming at once, tool results with screenshots) loses the frames it had not read, and is told `daemon:lagged` instead.

- **The engine sends the running turns again.** Right after `daemon:lagged`, each chat the socket shows (every chat, when it is not narrowed) gets its running turn again from the start as an `agent:replay`, and the live events that replay already holds are skipped, as for a chat just opened mid-turn. A narrowed socket is also named the running turns of the chats it does not show, as when it connects. A socket that asked for a single channel (`?only=`) gets the notice only.
- **The app ends the turns that finished in the gap.** A turn whose `done` was among the dropped frames has nothing to replay. On `daemon:lagged` the app asks `chat:running` at once and ends every run the engine no longer lists and that has heard nothing since. Without a gap, a run still needs to be missing twice (30 s apart), or 20 minutes for one never confirmed, before it is ended. The chat then reads its reply back from disk, as it does after an engine restart.
- **The chat list is read again**, since titles, statuses and ends may be among the dropped frames.

Desktop app and Local Web UI both listen (`onEngineLagged`). The public API socket (`api_server.rs`) only gets the notice.

## Verification

- `crates/nekkod/src/wire.rs`:
  - `a_lagged_socket_gets_its_running_turns_again_whole` overflows a real hub ring past `HUB_FRAMES`. It checks the replay holds the dropped start of the turn, that a turn which ended in the gap is not replayed, that another chat's running turn is named, and that no queued live event is shown twice.
  - `a_lagged_socket_taking_every_chat_gets_every_running_turn_again` covers a socket that is not narrowed.
- `apps/desktop/src/renderer/liveRuns-orphan.test.ts`: after a gap, an unlisted run ends at once, confirmed or not, and a run that heard an event after the list was asked for stays.
- Not seen in the packaged app with a real overflow.
