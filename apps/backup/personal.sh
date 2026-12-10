#!/usr/bin/env bash
# Personal restic backup: ~/Data (projects, photos, phone backup, documents).
# BACKUP_DEST must point outside this laptop: a LUKS USB disk or a mounted
# cloud/remote directory. The script refuses to run when it is missing.
set -euo pipefail

HOME="${HOME:?}"
DEST="${BACKUP_DEST:?set BACKUP_DEST to a USB/offsite mount}"
REPO="${DEST%/}/personal-restic"
PASS="${RESTIC_PASSWORD_FILE:-$HOME/.local/state/opencode/restic.pass}"

[ -d "$DEST" ] || { echo "missing BACKUP_DEST: $DEST" >&2; exit 1; }
[ -f "$PASS" ] || { echo "missing restic password: $PASS" >&2; exit 1; }

export RESTIC_REPOSITORY="$REPO"
export RESTIC_PASSWORD_FILE="$PASS"

mkdir -p "$REPO"
if [ ! -f "$REPO/config" ]; then
  restic init
fi

paths=(
  "$HOME/Data/Projects"
  "$HOME/Data/Pictures"
  "$HOME/Data/PhoneBackup"
  "$HOME/Data/Documents"
  "$HOME/Data/Music"
)

while [ "$#" -gt 0 ]; do
  case "$1" in
    --downloads)
      paths+=("$HOME/Data/Downloads")
      shift
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

restic backup \
  --tag personal \
  --host "$(hostname -s)" \
  --exclude '*.tmp' \
  --exclude '*.log' \
  "${paths[@]}"

restic forget \
  --keep-daily 7 \
  --keep-weekly 4 \
  --keep-monthly 6 \
  --prune

echo "personal backup: $REPO"
echo "restore: restic restore latest --target /tmp/personal-restore"
