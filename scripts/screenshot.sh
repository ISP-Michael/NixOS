#!/usr/bin/env bash
set -euo pipefail

mode="${1:-monitor}"
dir="${XDG_PICTURES_DIR:-$HOME/Pictures}/Screenshots"
mkdir -p "$dir"

file="$dir/$(date '+%Y-%m-%d_%H-%M-%S')-$mode.png"

reset_submap() {
  hyprctl eval 'hl.dispatch(hl.dsp.submap("reset"))' >/dev/null 2>&1 || true
}
trap reset_submap EXIT

case "$mode" in
  region)
    geometry="$(slurp)" || exit 0
    grim -g "$geometry" -t png "$file"
    ;;
  window)
    geometry="$(hyprctl activewindow -j | jq -r 'if .address then "\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])" else empty end')"
    if [ -z "$geometry" ]; then
      notify-send -a "Screenshot" "Нет активного окна"
      exit 0
    fi
    grim -g "$geometry" -t png "$file"
    ;;
  monitor)
    monitor="$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')"
    grim -o "$monitor" -t png "$file"
    ;;
  all)
    grim -t png "$file"
    ;;
  *)
    echo "unknown mode: $mode" >&2
    exit 1
    ;;
esac

wl-copy --type image/png < "$file"
notify-send -a "Screenshot" -i camera-photo "Скриншот сохранён" "$file"
