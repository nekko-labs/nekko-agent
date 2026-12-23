#!/usr/bin/env bash
# Start a disposable phone test stack: the real relay, a headless agent in
# relay-agent mode and the fake OpenAI-compatible model, on free loopback
# ports with a fresh room, key and data dir. Writes NEKKO_ITEST_* (and the
# pairing link) to the env file given as $1, plus the PIDs to stop it:
#   apps/ios/scripts/itest-stack.sh /tmp/stack.env && . /tmp/stack.env
#   ... kill $NEKKO_ITEST_PIDS
# NEKKO_ITEST_RELAY_HOST binds the relay elsewhere, e.g. this computer's Tailscale
# address, and NEKKO_ITEST_RELAY_NAME is the name clients dial (its MagicDNS
# name), so a phone or Mac on the tailnet can run the tests against it (IO-19).
# A route proxy (route-proxy.mjs) is a second address of the same relay: the
# pairing link carries it as `alt`, and NEKKO_ITEST_ROUTE_CTL takes it down and
# up again for the failover test (IO-20).
# NEKKO_ITEST_EFFORT=1 adds a second provider whose model has effort levels, which
# an OpenAI-compatible server never reports, for the model picker's slider.
# The link carries the computer's host key, read from the agent's own printed link.
# Needs Node and a root build of shared, core, host, cli, server and relay.
set -euo pipefail
out="${1:?usage: itest-stack.sh <env-file>}"
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"
for f in apps/relay-server/dist/index.js apps/local-web-ui/dist/index.js; do
  [ -f "$f" ] || { echo "missing $f: build the workspaces first" >&2; exit 1; }
done
free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
relay_port="${NEKKO_ITEST_RELAY_PORT:-$(free_port)}"
relay_host="${NEKKO_ITEST_RELAY_HOST:-127.0.0.1}"
relay_url="ws://${NEKKO_ITEST_RELAY_NAME:-$relay_host}:$relay_port"
model_port="$(free_port)"
ctl_port="$(free_port)"
room="$(node -e 'console.log(require("crypto").randomBytes(8).toString("hex"))')"
key="$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')"
data="$(mktemp -d)"
logs="${NEKKO_ITEST_LOGS:-$(mktemp -d)}"
mkdir -p "$logs"

nohup node apps/android/scripts/fake-model.mjs "$model_port" >"$logs/model.log" 2>&1 &
model_pid=$!
# Under relay-ctl.mjs, so a test can kill the relay mid-send and start it again (NEKKO_ITEST_RELAY_CTL).
NEKKO_RELAY_PORT="$relay_port" NEKKO_RELAY_HOST="$relay_host" NEKKO_RELAY_ALLOW_UNAUTHENTICATED=1 \
  nohup node apps/ios/scripts/relay-ctl.mjs "$ctl_port" >"$logs/relay.log" 2>&1 &
relay_pid=$!
# A second route to the same relay that a test can take down (IO-20 failover).
route_port="$(free_port)"
route_ctl_port="$(free_port)"
nohup node apps/ios/scripts/route-proxy.mjs "$route_port" "$relay_port" "$route_ctl_port" >"$logs/route.log" 2>&1 &
route_pid=$!
sleep 1
effort_provider=""
if [ "${NEKKO_ITEST_EFFORT:-}" = 1 ]; then
  effort_provider=",{\"id\":\"fake-effort\",\"kind\":\"anthropic\",\"label\":\"Fake effort\",\"baseUrl\":\"http://127.0.0.1:$model_port\",\"apiKey\":\"sk-should-never-reach-the-phone\",\"enabled\":true}"
fi
cat >"$data/settings.json" <<JSON
{"providers":[{"id":"fake","kind":"openai-compat","label":"Fake","baseUrl":"http://127.0.0.1:$model_port/v1","apiKey":"sk-should-never-reach-the-phone","enabled":true}$effort_provider],
 "defaultProviderId":"fake","defaultModelId":"fake-model","phoneChanges":true,
 "prompts":[{"id":"hello","name":"hello","body":"Say hello"}]}
JSON
# An automation the phone can run but never edit (IO-26); its schedule is far off, so only Run now fires it.
cat >"$data/tasks.json" <<JSON
[{"id":"itest-task","title":"Say hello nightly","kind":"recurring","prompt":"Say hello","providerId":"fake","modelId":"fake-model",
  "intervalMs":86400000,"status":"active","createdAt":1760000000000,"nextRunAt":4102444800000,"runCount":0}]
JSON
# The agent runs in its data dir, so files the fake model writes land there, not in the repo.
(cd "$data" && NEKKO_RELAY_URL="$relay_url" NEKKO_ROOM="$room" NEKKO_PAIR_KEY="$key" NEKKO_DATA_DIR="$data" \
  exec nohup node "$root/apps/local-web-ui/dist/index.js" >"$logs/agent.log" 2>&1) &
agent_pid=$!
pair=""
host=""
started=$SECONDS
# A hosted runner's first start of a debug nekkod can take well over 15 s; wait up to 60 s (#4694).
for _ in $(seq 600); do
  pair="$(grep -oE 'pairing code \(10 min\): [A-Z2-9]+' "$logs/agent.log" | head -n1 | awk '{print $NF}' || true)"
  host="$(grep -oE 'pairing link: .*[?&]host=[^&]+' "$logs/agent.log" | head -n1 | sed 's/.*host=//' || true)"
  [ -n "$pair" ] && [ -n "$host" ] && break
  sleep 0.1
done
wait_s=$((SECONDS - started))
if [ -z "$pair" ] || [ -z "$host" ]; then
  echo "agent printed no pairing code and host key (waited ${wait_s}s):" >&2
  # Why, not just that (#4694): is the agent alive or did it exit with what status, what nekkod
  # logged to its own file, where its threads are stuck, and what else holds the ports.
  if kill -0 "$agent_pid" 2>/dev/null; then
    echo "--- agent (pid $agent_pid) is still running; processes:" >&2
    ps -o pid,ppid,etime,stat,command -p "$agent_pid,$(pgrep -P "$agent_pid" 2>/dev/null | tr '\n' , )$relay_pid" >&2 2>&1 || true
    for p in $(pgrep -P "$agent_pid" 2>/dev/null || true); do
      echo "--- sample of child $p (3s)" >&2
      sample "$p" 3 -mayDie 2>&1 | head -n 120 >&2 || true
    done
  else
    wait "$agent_pid" 2>/dev/null && echo "--- agent exited with status 0" >&2 || echo "--- agent exited with status $?" >&2
  fi
  echo "--- agent.log" >&2
  cat "$logs/agent.log" >&2
  echo "--- data dir" >&2
  ls -laR "$data" 2>&1 | head -n 60 >&2 || true
  for f in "$data"/logs/*.log; do [ -f "$f" ] && { echo "--- $f"; tail -n 80 "$f"; } >&2; done
  echo "--- relay.log" >&2
  tail -n 20 "$logs/relay.log" >&2 || true
  kill "$model_pid" "$relay_pid" "$route_pid" "$agent_pid" 2>/dev/null || true
  exit 1
fi
cat >"$out" <<ENV
export NEKKO_ITEST_RELAY="$relay_url"
export NEKKO_ITEST_ROOM="$room"
export NEKKO_ITEST_KEY="$key"
export NEKKO_ITEST_PAIR="$pair"
export NEKKO_ITEST_HOST="$host"
export NEKKO_ITEST_LINK="nekko-agent-pair:?relay=ws%3A%2F%2Flocalhost%3A$relay_port&room=$room&key=$key&host=$host&pair=$pair&alt=ws%3A%2F%2F127.0.0.1%3A$route_port"
export NEKKO_ITEST_RELAY_CTL="http://127.0.0.1:$ctl_port"
export NEKKO_ITEST_ROUTE="ws://127.0.0.1:$route_port"
export NEKKO_ITEST_ROUTE_CTL="http://127.0.0.1:$route_ctl_port"
export NEKKO_ITEST_PIDS="$model_pid $relay_pid $route_pid $agent_pid"
export NEKKO_ITEST_LOGDIR="$logs"
ENV
echo "agent ready after ${wait_s}s"
echo "stack up: relay :$relay_port, model :$model_port, logs $logs"
