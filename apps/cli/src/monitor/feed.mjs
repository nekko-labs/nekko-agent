// The monitor's side of the monitor feed: a folder the app's main process
// fills while a monitor is watching (apps/desktop/src/main/monitorFeed.ts
// writes it; keep the names below in step with MONITOR_FEED there).
//
//   attached     touched by the monitor once a second; the app writes the
//                feed only while it is fresh, so nobody watching costs nothing
//   status.json  the app's heartbeat: what runs, where, who is connected,
//                the local models, the agents' activity (rewritten each second)
//   log.ndjson   tagged log lines, one JSON object per line, appended
//   cmd-*.json   a request from the monitor (unload a model, update), which the
//                app picks up, deletes and answers in the log
//
// No address or token is ever written here: the app does the work itself.

import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, utimesSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const FEED = { attached: 'attached', status: 'status.json', log: 'log.ndjson', cmdPrefix: 'cmd-' };
/** The app stops writing the feed once `attached` is older than this. */
export const ATTACH_FRESH_MS = 5000;
/** Lines the monitor keeps in memory for scrolling back. */
export const KEEP_LINES = 2000;

/**
 * @param {string} dir
 */
export function openFeed(dir) {
  mkdirSync(dir, { recursive: true });
  const attachedPath = join(dir, FEED.attached);
  const logPath = join(dir, FEED.log);
  let offset = 0;
  let partial = '';
  return {
    dir,
    /** Say a monitor is still watching. */
    touch() {
      const now = new Date();
      try { utimesSync(attachedPath, now, now); }
      catch { try { writeFileSync(attachedPath, '', { mode: 0o600 }); } catch { /* the folder went away */ } }
    },
    /** @returns {import('./screen.mjs').FeedStatus | null} */
    readStatus() {
      try { return JSON.parse(readFileSync(join(dir, FEED.status), 'utf8')); } catch { return null; }
    },
    /**
     * Lines appended since the last read. `reset` is true when the app started
     * the log again (a new attach, or it trimmed it): drop what is on screen.
     * @returns {{ reset: boolean, entries: import('./screen.mjs').LogEntry[] }}
     */
    readNewLogs() {
      let size = 0;
      try { size = statSync(logPath).size; } catch { return { reset: false, entries: [] }; }
      let reset = false;
      if (size < offset) { offset = 0; partial = ''; reset = true; }
      if (size === offset) return { reset, entries: [] };
      const fd = openSync(logPath, 'r');
      try {
        const buf = Buffer.alloc(Math.min(size - offset, 4 * 1024 * 1024));
        const n = readSync(fd, buf, 0, buf.length, offset);
        offset += n;
        const text = partial + buf.subarray(0, n).toString('utf8');
        const lines = text.split('\n');
        partial = lines.pop() ?? '';
        const entries = [];
        for (const line of lines) {
          if (!line) continue;
          try { const e = JSON.parse(line); if (e && typeof e.text === 'string') entries.push(e); } catch { /* a torn line */ }
        }
        return { reset, entries };
      } finally { closeSync(fd); }
    },
    /** Ask the app to do something. */
    send(cmd) {
      const name = `${FEED.cmdPrefix}${Date.now()}-${randomUUID().slice(0, 8)}.json`;
      const tmp = join(dir, `.${name}.tmp`);
      writeFileSync(tmp, JSON.stringify(cmd), { mode: 0o600 });
      renameSync(tmp, join(dir, name));
    },
  };
}
