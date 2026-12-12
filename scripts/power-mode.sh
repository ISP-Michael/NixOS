#!/usr/bin/env bash
set -euo pipefail

mode="${1:-status}"
state="/run/power-mode.battery"

if [ "$(id -u)" -ne 0 ]; then
  echo "run with sudo: sudo $0 $mode" >&2
  exit 1
fi

set_governor() {
  local governor="$1"
  local file
  for file in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do
    printf '%s\n' "$governor" > "$file"
  done
}

read_limits() {
  ryzenadj -i 2>/dev/null | awk -F'|' '
    /STAPM LIMIT/ {
      gsub(/ /, "", $3)
      printf "STAPM=%d\n", $3 * 1000
    }
    /PPT LIMIT FAST/ {
      gsub(/ /, "", $3)
      printf "FAST=%d\n", $3 * 1000
    }
    /PPT LIMIT SLOW/ {
      gsub(/ /, "", $3)
      printf "SLOW=%d\n", $3 * 1000
    }
    /THM LIMIT CORE/ {
      gsub(/ /, "", $3)
      printf "TCTL=%d\n", $3
    }
  '
}

case "$mode" in
  responsive)
    set_governor performance
    scxctl switch --sched lavd --mode lowlatency
    echo "responsive: performance governor + scx_lavd LowLatency"
    ;;
  balanced)
    set_governor schedutil
    scxctl restore
    echo "balanced: schedutil + default scheduler"
    ;;
  status)
    printf 'governor: '
    cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor
    scxctl get 2>&1 | head -1
    if [ -f "$state" ]; then
      echo "battery limits saved in $state:"
      cat "$state"
    fi
    ;;
  battery-boost)
    if [ "$(cat /sys/class/power_supply/ACAD/online 2>/dev/null || echo 0)" = "1" ]; then
      echo "AC is connected; unplug before using battery-boost" >&2
      exit 1
    fi
    read_limits > "$state"
    ryzenadj \
      --stapm-limit=22000 \
      --fast-limit=30000 \
      --slow-limit=25000 \
      --tctl-temp=90
    echo "battery-boost: limits raised to AC values; restore with battery-boost-off"
    ;;
  battery-boost-off)
    if [ ! -f "$state" ]; then
      echo "no saved battery limits; reboot or run battery-boost first" >&2
      exit 1
    fi
    # shellcheck disable=SC1090
    . "$state"
    ryzenadj \
      --stapm-limit="$STAPM" \
      --fast-limit="$FAST" \
      --slow-limit="$SLOW" \
      --tctl-temp="$TCTL"
    rm -f "$state"
    echo "battery-boost: previous limits restored"
    ;;
  *)
    echo "usage: $0 {responsive|balanced|status|battery-boost|battery-boost-off}" >&2
    exit 1
    ;;
esac
