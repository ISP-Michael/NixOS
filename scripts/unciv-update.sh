#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
file="$repo/user/packages/unciv.nix"
api="https://api.github.com/repos/yairm210/Unciv/releases/latest"

latest="$(curl -fsSL "$api" | jq -r '.tag_name // empty')"
if [ -z "$latest" ]; then
  echo "не удалось получить latest release" >&2
  exit 1
fi

current="$(sed -n 's/^  version = "\(.*\)";$/\1/p' "$file" | head -1)"
if [ "$latest" = "$current" ]; then
  echo "Unciv уже $current"
  exit 0
fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

url="https://github.com/yairm210/Unciv/releases/download/$latest/Unciv.jar"
echo "качаю $latest..."
curl -fsSL --retry 3 --retry-delay 5 -o "$tmp" "$url"
hash="$(nix hash file --type sha256 --sri "$tmp")"

sed -i "s/^  version = \".*\";$/  version = \"$latest\";/" "$file"
sed -i "s|sha256-[A-Za-z0-9+/=]*|$hash|" "$file"

echo "обновлено: $current -> $latest"
echo "hash: $hash"
git -C "$repo" --no-pager diff -- user/packages/unciv.nix
echo
echo "дальше: cd $repo && nixos-rebuild switch --flake .#MagicBook --sudo"
