---
title: "Nekko Cloud API: a standby machine"
area: platform
status: shipped
---

# Nekko Cloud API: a standby machine

**What it is.** The Nekko Cloud API can run on two machines in two regions. One leads and does all the work; the other stands by and takes over if the first stops, so sign-in, sync, shares and live editing come back without anyone restarting a server.

**How it behaves**

- One machine leads at a time, decided by a 30 second lease in the database. The standby passes requests and sockets to the leader, so it does not matter which one a person reaches.
- A planned stop (a deploy) hands over within about 5 seconds; a crash within about 35. During that gap requests answer 503 and ask to be tried again, and open sockets reconnect.
- Scheduled jobs (retention, machine hours, digests) run only on the leader.
- After a deploy or an outage the standby may lead. The machine in the main region (Virginia, next to the database) takes the lead back once it has run for a minute.
- With one machine, nothing changes.

**Limits.** It is for uptime, not speed or capacity: the leader does all the work, and both machines need the one database.

**Why not both at once.** Live editing rooms, fleet presence and the Hypergate bridge live in one process's memory. They stay in the API rather than the relay because the bridge carries readable tool traffic and live editing checks permissions in the database, while the relay never sees content.

**Status**

- Implemented (2026-12-26, [#5916](https://github.com/nekko-labs/nekko-agent/issues/5916)): `apps/nekko-agent-api/src/leader.ts`. Tested with two servers in one process on in-memory Postgres.
- Live (2026-12-28): API v21 in Virginia with a standby in San Jose. Restarting the leader while asking twice a second near each region failed 3 of 614 requests; San Jose led for about a minute, then Virginia again. Crash, stuck, frozen and database-outage tests ran on a throwaway copy ([#5962](https://github.com/nekko-labs/nekko-agent/pull/5962)).
- Not checked: a real live-editing session moving between machines; live editing is off.
