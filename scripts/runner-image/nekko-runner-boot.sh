#!/bin/bash
# Guest boot: run one CI job from the NEKKOSEED volume as the runner user, then power off.
# Runs as root from dev.nekkolabs.runner-boot. The seed is untrusted input and holds a credential:
# never log or eval its contents. No `set -e`: the guest must always shut down once a seed was found.
set -u

NEKKO_SEED_DIR="${NEKKO_SEED_DIR:-/Volumes/NEKKOSEED}"
NEKKO_RUNNER_USER="${NEKKO_RUNNER_USER:-runner}"
NEKKO_RUNNER_HOME="${NEKKO_RUNNER_HOME:-/Users/runner}"
NEKKO_SEED_WAIT="${NEKKO_SEED_WAIT:-120}"
# Counts, not seconds: nekkod pauses a VM it is about to save while the Mac is busy, and the clock may jump.
NEKKO_LOGIN_POLLS="${NEKKO_LOGIN_POLLS:-150}"
NEKKO_POLL="${NEKKO_POLL:-2}"
NEKKO_DEV_DIR="${NEKKO_DEV_DIR:-/dev}"
NEKKO_STATS_EVERY="${NEKKO_STATS_EVERY:-5}"
NEKKO_SETTLE_SAMPLES="${NEKKO_SETTLE_SAMPLES:-180}"
NEKKO_RANDOM="${NEKKO_RANDOM:-/dev/random}"
MAX_SEED_BYTES=65536
# sudo swaps the caller's PATH for its secure_path, which leaves out Homebrew. Jobs expect `brew`
# on the PATH, as on GitHub's hosted Macs.
RUNNER_PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

conf_dir="$NEKKO_RUNNER_HOME/.nekko"
stay_up=0
# The seed copy to remove on exit. Cleared before the job starts: after that the path is the
# job's to control, and root must not delete through it.
seed_copy=""

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

# The raw disk nekkod attached whose first bytes are $1: a whole disk, never a partition.
# Only root can open a raw disk, so the job cannot touch it.
disk_with() {
  local d
  for d in "$NEKKO_DEV_DIR"/disk[0-9]*; do
    case "${d##*/}" in *s[0-9]*) continue ;; esac
    if [ "$(dd if="$d" bs=512 count=1 2>/dev/null | head -c "${#1}" | tr -d '\0')" = "$1" ]; then
      echo "$d"
      return
    fi
  done
}

# $3 blocks of 4 KiB from block $2 of the disk $1, past the block cache: nekkod swaps this disk's
# contents while the VM is saved, so a cached block would be the old one.
raw_blocks() {
  dd if="${1%/*}/r${1##*/}" bs=4096 skip="$2" count="$3" 2>/dev/null
}

# One sample over NEKKO_STATS_EVERY seconds: `<unix secs> <idle %> <used MB> <compressed MB>
# <swapped-out MB so far>`. Used is wired + app + compressed memory; file cache is given back.
sample() {
  local idle
  idle="$(top -l 2 -s "$NEKKO_STATS_EVERY" -n 0 | awk '/^CPU usage/ {v=$7} END {sub("%", "", v); print v}')"
  [ -n "$idle" ] || return 0
  vm_stat | awk -v t="$(date +%s)" -v idle="$idle" '
    /page size of/ {ps = $8}
    /^Pages wired down/ {w = $4}
    /^Anonymous pages/ {a = $3}
    /^Pages occupied by compressor/ {c = $5}
    /^Swapouts/ {s = $2}
    END {if (ps > 0) {mb = ps / 1048576; printf "%d %s %d %d %d\n", t, idle, (w + a + c) * mb, c * mb, s * mb}}'
}

# Appends a sample, then writes every sample so far after the header block; nekkod reads them
# after the VM stops. A full disk only stops new samples from landing.
stats_loop() {
  while :; do
    sample >> "$2"
    dd if="$2" of="$1" bs=512 seek=1 conv=sync,notrunc 2>/dev/null
  done
}
# Everything below, the runner's output included, also goes to the host's VM log through the
# virtio console when the helper attached one. Only what this log already holds: never the seed.
for console in /dev/cu.virtio*; do
  if [ -c "$console" ] && [ -w "$console" ]; then
    exec > >(tee -a "$console") 2>&1
    break
  fi
done

# GitHub's runner writes each step's output to _diag/pages while the step runs (masked, as on
# github.com), then uploads and deletes the page. Following each page onto the console gives the
# host a live log of the job. Read as the runner user, and never through a symlink: the job owns
# that folder, and root must not read a file for it.
follow_pages() {
  local pages="$1" seen="|" f
  while :; do
    for f in "$pages"/*.log; do
      if [ ! -f "$f" ] || [ -L "$f" ]; then continue; fi
      case "$seen" in *"|$f|"*) continue ;; esac
      seen="$seen$f|"
      # tail -f keeps the descriptor, so a page the runner deletes just goes quiet.
      sudo -u "$NEKKO_RUNNER_USER" -H -- tail -n +1 -f "$f" 2>/dev/null &
    done
    sleep "$NEKKO_POLL"
  done
}

as_runner() {
  launchctl asuser "$uid" sudo -u "$NEKKO_RUNNER_USER" -H -- /usr/bin/env PATH="$RUNNER_PATH" "$@"
}

wait_for_login() {
  local polls=0
  until [ "$(stat -f %Su /dev/console 2>/dev/null)" = "$NEKKO_RUNNER_USER" ]; do
    if [ "$((polls += 1))" -gt "$NEKKO_LOGIN_POLLS" ]; then
      log "runner user never logged in"
      exit 1
    fi
    sleep "$NEKKO_POLL"
  done
}

# What every job otherwise waits for on a fresh boot: the runner's first start and the first
# simulator boot. The simulator is shut down again, so a job finds none running, as on a cold VM.
# Then waits until the guest is quiet: one saved while busy is slow in every job it is restored for.
warm_up() {
  local sim quiet=0 samples=0
  log "warming up"
  as_runner "$NEKKO_RUNNER_HOME/actions-runner/bin/Runner.Listener" --version >/dev/null 2>&1
  if xcode-select -p >/dev/null 2>&1; then
    # The newest iPhone Pro: the list can start with the iPhone Duo, which has an iOS runtime of its own.
    sim="$(as_runner xcrun simctl list devices available 2>/dev/null | grep -E '^ *iPhone [0-9]+ Pro \(' | tail -n 1 | grep -oE '[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}')"
    if [ -n "$sim" ]; then
      as_runner xcrun simctl bootstatus "$sim" -b >/dev/null 2>&1
      as_runner xcrun simctl shutdown "$sim" >/dev/null 2>&1
    fi
  fi
  while [ "$quiet" -lt 6 ] && [ "$samples" -lt "$NEKKO_SETTLE_SAMPLES" ]; do
    samples=$((samples + 1))
    if sample | awk '{ok = ($2 >= 90)} END {exit !ok}'; then quiet=$((quiet + 1)); else quiet=0; fi
  done
  sync
}

# nekkod saves this VM when it reads the first line below on the console, and restores a copy of it
# for each job with that job's seed in place of the disk $1:
#   block 0: `NEKKOSEED1 <file name> <bytes> <unix seconds>`; block 1: random bytes; then the file.
# Sets `candidate` and `size`.
wait_for_job() {
  local head at
  log "ready to be saved"
  until
    head="$(raw_blocks "$1" 0 1 | head -c 200 | tr -d '\0' | head -n 1)"
    [ "${head%% *}" = NEKKOSEED1 ]
  do
    sleep 0.5
  done
  # Every VM restored from one save has the same random state until this is mixed in, so it comes
  # before anything that could make a key or a nonce.
  raw_blocks "$1" 1 1 > "$NEKKO_RANDOM"
  read -r _ candidate size at <<< "$head"
  if ! [[ "$size" =~ ^[0-9]{1,6}$ ]]; then size=0; fi
  # The clock still shows the time of the save, which would fail the runner's sign-in.
  if [[ "$at" =~ ^[0-9]{10}$ ]] && [ "$(date +%s)" -lt "$at" ]; then
    date -u "$(date -u -r "$at" +%m%d%H%M%Y.%S)" >/dev/null
  fi
}

finish() {
  if [ -n "$seed_copy" ]; then rm -f "$seed_copy"; fi
  if [ "$stay_up" != 1 ]; then
    log "shutting down"
    shutdown -h now
  fi
}
trap finish EXIT

# 1. Wait for the seed volume, or the disk that says this VM is to be saved. macOS makes its mount point seconds before mounting it, so an
# empty folder is not the seed yet.
deadline=$((SECONDS + NEKKO_SEED_WAIT))
until [ -n "$(ls -A "$NEKKO_SEED_DIR" 2>/dev/null)" ]; do
  wait_disk="$(disk_with NEKKOWAIT1)"
  if [ -n "$wait_disk" ]; then break; fi
  # Always try a mount, even if the first probe crossed the whole-second deadline.
  # A volume mounted by that attempt must be checked before declaring no seed.
  diskutil mount readOnly NEKKOSEED >/dev/null 2>&1
  if [ -n "$(ls -A "$NEKKO_SEED_DIR" 2>/dev/null)" ]; then break; fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    log "no seed: no runner, staying up"
    stay_up=1
    exit 0
  fi
  sleep "$NEKKO_POLL"
done

uid="$(id -u "$NEKKO_RUNNER_USER")"

# 2. Exactly one regular file (not a symlink) with a known name, 1 to 64 KiB.
name=""
candidate=""
size=0
if [ -n "${wait_disk:-}" ]; then
  wait_for_login
  warm_up
  wait_for_job "$wait_disk"
else
  shopt -s nullglob dotglob
  entries=("$NEKKO_SEED_DIR"/*)
  shopt -u nullglob dotglob
  if [ "${#entries[@]}" -eq 1 ] && [ -f "${entries[0]}" ] && [ ! -L "${entries[0]}" ]; then
    candidate="$(basename "${entries[0]}" | tr '[:upper:]' '[:lower:]')"
    size="$(wc -c < "${entries[0]}" | tr -d ' ')"
  fi
fi
case "$candidate" in
  jit-config | gitlab-runner.toml)
    if [ "$size" -ge 1 ] && [ "$size" -le "$MAX_SEED_BYTES" ]; then name="$candidate"; fi
    ;;
esac
if [ -z "$name" ]; then
  log "unexpected seed contents"
  exit 1
fi

# 3. Copy it where only the runner user can read it, then let go of the seed.
rm -rf "$conf_dir"
seed_copy="$conf_dir/$name"
umask 077
mkdir -p "$conf_dir"
if [ -n "${wait_disk:-}" ]; then
  raw_blocks "$wait_disk" 2 16 | head -c "$size" > "$conf_dir/$name"
else
  cp "${entries[0]}" "$conf_dir/$name"
fi
umask 022
chmod 700 "$conf_dir"
chmod 600 "$conf_dir/$name"
chown -R "$NEKKO_RUNNER_USER" "$conf_dir"
diskutil unmount force "$NEKKO_SEED_DIR" >/dev/null 2>&1
if [ ! -s "$conf_dir/$name" ]; then
  log "cannot copy the seed"
  exit 1
fi

# 4. Wait for the auto-login session.
wait_for_login

# 5. Run one job as the runner user in its session, sampling its usage. Provider-specific parts stay
# in the case.
stats_pid=""
stats_dev="$(disk_with NEKKOSTATS1)"
if [ -n "$stats_dev" ]; then
  stats_file="$(mktemp "${TMPDIR:-/tmp}/nekko-stats.XXXXXX")"
  stats_loop "$stats_dev" "$stats_file" &
  stats_pid=$!
fi
case "$name" in
  jit-config)
    jit="$(cat "$conf_dir/jit-config")"
    rm -f "$conf_dir/jit-config"
    seed_copy=""
    log "starting the GitHub Actions runner"
    follow_pages "$NEKKO_RUNNER_HOME/actions-runner/_diag/pages" &
    pages_pid=$!
    # The JIT config on argv shows in ps inside this single-tenant guest; it is single-use, so that is intended.
    as_runner "$NEKKO_RUNNER_HOME/actions-runner/run.sh" --jitconfig "$jit"
    rc=$?
    unset jit
    # The tails it started end with the guest, which powers off next.
    kill "$pages_pid" 2>/dev/null
    ;;
  gitlab-runner.toml)
    seed_copy=""
    log "starting the GitLab runner"
    as_runner /usr/local/bin/gitlab-runner run-single -c "$conf_dir/gitlab-runner.toml" -r nekko --max-builds 1
    rc=$?
    ;;
esac
log "runner exited with $rc"
if [ -n "$stats_pid" ]; then kill "$stats_pid" 2>/dev/null; fi

# 6. The EXIT trap powers the guest off.
