#!/usr/bin/env bash

monitor_memory() {
  local sleeper=
  trap 'if [[ -n "$sleeper" ]]; then
    kill "$sleeper" 2>/dev/null || true
    wait "$sleeper" 2>/dev/null || true
  fi
  exit 0' TERM

  while true; do
    printf '\n[runner memory] %s\n' "$(date -u +%FT%TZ)"
    free -m
    ps -eo pid,ppid,rss,stat,comm --sort=-rss | head -n 11
    sleep 30 &
    sleeper=$!
    wait "$sleeper"
    sleeper=
  done
}

# Stream separately from pytest so its capture and log pipeline cannot hide samples.
monitor_memory >&2 &
monitor_pid=$!
trap 'kill "$monitor_pid" 2>/dev/null || true; wait "$monitor_pid" 2>/dev/null || true' EXIT
"$@"
