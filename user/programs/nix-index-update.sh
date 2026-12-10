#!/bin/sh
set -eu

dir="$HOME/.cache/nix-index"
arch="$(uname -m)"
os="$(uname | tr '[:upper:]' '[:lower:]')"
name="index-$arch-$os"
url="https://github.com/nix-community/nix-index-database/releases/latest/download/$name"

mkdir -p "$dir"
tmp="$(mktemp "$dir/.index.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

curl -fsSL --retry 3 --retry-delay 5 --max-time 600 -o "$tmp" "$url"
chmod 644 "$tmp"
mv -f "$tmp" "$dir/$name"
ln -f "$dir/$name" "$dir/files"
