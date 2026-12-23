#!/usr/bin/env bash
# Runs this fork's built CLI beside T3 Code's latest release under one home folder, with no
# T3CODE_HOME and no --port, and links them in both directions.
set -euo pipefail

fork="$PWD/apps/server/dist-exe/t3"
work=$(mktemp -d)
pids=()
cleanup() {
  status=$?
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  if [ "$status" -ne 0 ]; then
    for log in "$work"/*.log; do echo "== $log"; sed -E 's/(token=)[^&[:space:]]+/\1REDACTED/g' "$log" | tail -40; done
  fi
  exit "$status"
}
trap cleanup EXIT

gh release download --repo pingdotgg/t3code --pattern 't3-*-linux-x64.tar.gz' --dir "$work"
mkdir "$work/upstream" "$work/home"
tar -xzf "$work"/t3-*-linux-x64.tar.gz -C "$work/upstream" --strip-components=1
upstream="$work/upstream/t3"

run() { env -i HOME="$work/home" PATH=/usr/bin:/bin DO_NOT_TRACK=1 "$@"; }

# Sets `port` to the one the server with this pid listens on.
listening_port() {
  for _ in $(seq 60); do
    # Nothing matches until the server listens, which `set -e` would otherwise treat as fatal.
    port=$(ss -ltnpH | grep "pid=$1," | awk '{print $4}' | sed 's/.*://' | head -1 || true)
    if [ -n "$port" ] && curl -fs -m 3 "http://127.0.0.1:$port/.well-known/t3/environment" >/dev/null; then return; fi
    kill -0 "$1"
    sleep 2
  done
  echo "The server with pid $1 never answered." >&2
  return 1
}

start() {
  env -i HOME="$work/home" PATH=/usr/bin:/bin DO_NOT_TRACK=1 "$1" serve --host 127.0.0.1 >"$work/$2.log" 2>&1 &
  pids+=("$!")
  listening_port "$!"
}

start "$upstream" upstream
upstream_port=$port
start "$fork" fork
fork_port=$port
test "$upstream_port" != "$fork_port"
test -d "$work/home/.t3/userdata"
test -d "$work/home/.mearcode/userdata"

link() {
  local from=$1 to=$2 to_port=$3 code
  code=$(run "$to" pair 2>&1 | grep -m1 -oE 'token=[A-Za-z0-9_.-]+' | cut -d= -f2)
  run "$from" environment link "http://127.0.0.1:$to_port" --pairing-code "$code" >/dev/null
  run "$from" environment list | grep -q ' reachable,'
}

link "$fork" "$upstream" "$upstream_port"
link "$upstream" "$fork" "$fork_port"
echo "Both ran under one home on ports $upstream_port and $fork_port and linked both ways."
