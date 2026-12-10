#!/bin/sh
# Bump user/packages/opencode-desktop.nix to the latest GitHub release.
# Only edits the pin; rebuilding stays a separate, explicit step.
set -eu

file="$(cd "$(dirname "$0")/../.." && pwd)/user/packages/opencode-desktop.nix"
api='https://api.github.com/repos/anomalyco/opencode/releases/latest'

version="$(curl -fsSL --max-time 20 "$api" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"].lstrip("v"))')"

sums="$(curl -fsSL --max-time 60 \
  "https://github.com/anomalyco/opencode/releases/download/v${version}/SHA256SUMS")"
hash="$(printf '%s\n' "$sums" | awk '$2 == "opencode-desktop-linux-amd64.deb" { print $1 }')"

[ -n "${hash:-}" ] || {
  echo "hash for opencode-desktop-linux-amd64.deb not found in SHA256SUMS" >&2
  exit 1
}

current="$(sed -n 's/^  version = "\(.*\)";$/\1/p' "$file")"
if [ "$current" = "$version" ]; then
  echo "opencode-desktop already at $version"
  exit 0
fi

sed -i "s/^  version = \".*\";$/  version = \"$version\";/" "$file"
sed -i "s/^    sha256 = \".*\";$/    sha256 = \"$hash\";/" "$file"

echo "opencode-desktop: $current -> $version"
echo "rebuild: cd /etc/nixos && nixos-rebuild switch --flake .#MagicBook --sudo"
