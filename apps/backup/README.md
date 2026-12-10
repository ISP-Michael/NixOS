# Backup: personal data

`personal.sh` is the second copy for `~/Data` (projects, pictures, phone
backup, documents, music). It is intentionally separate from the OpenCode
restic repository in `~/Backups/opencode-restic`.

## Usage

```sh
BACKUP_DEST=/run/media/Michael/backup ./personal.sh
BACKUP_DEST=/run/media/Michael/backup ./personal.sh --downloads
```

`BACKUP_DEST` must be outside the laptop: a LUKS USB disk, an external HDD, or
a mounted cloud/remote directory. The script refuses to run without it, so a
local-only copy can never silently pass as offsite.

## Restore

```sh
RESTIC_REPOSITORY=/run/media/Michael/backup/personal-restic \
RESTIC_PASSWORD_FILE=$HOME/.local/state/opencode/restic.pass \
restic restore latest --target /tmp/personal-restore
```

## Policy

- weekly: `personal.sh` to USB;
- monthly: `--downloads` if the download archive matters;
- monthly: check one file and `restic check --read-data-subset=5%`;
- keep `restic.pass` outside the laptop (password manager + paper copy).
