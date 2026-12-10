# OpenCode

- Host: официальный установщик/`~/.opencode/bin/opencode`, обновление —
  `apps/opencode/update.sh` (он же `~/.local/bin/opencode-update`).
  Юнит `opencode-update.timer` лежит в репозитории:
  `user/dotfiles/.config/opencode/systemd/user/`.
- Desktop: `user/packages/opencode-desktop.nix` — официальный `.deb` 2.5.0,
  распаковка + `autoPatchelfHook`; внутри бандл `opencode-cli` той же версии.
  Обновление: `apps/opencode/update-desktop.sh` (правит версию и sha256),
  затем пересборка. CLI при этом остаётся самообновляемым — версии могут
  разойтись, но десктоп поднимает сервис из своего бандла и заменяет чужой.
- ISO: `apps/opencode/package.nix` — pinned npm tarball 2.5.0.
- Конфиг: `~/.config/opencode` из `user/dotfiles/.config/opencode`;
  секреты — `~/.local/share/opencode/auth.json`.
- Проверка: `opencode --version`, `opencode auth list`.
- Обновление host-бинарника не требует пересборки Nix.
