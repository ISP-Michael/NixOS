{
  lib,
  ...
}:
{
  nix = {
    settings = {
      # 06.12.2026: большой апдейт с 7 substituters × 3498 narinfo и 4
      # соединениями дал 1252 таймаута за 8 минут и ноль скачанных путей:
      # запросы стояли в очереди дольше 5 с. С одним кэшем и 16 соединениями
      # тот же closure скачался без единого таймаута. Лишние cachix-кэши
      # (chaotic, hyprland) убраны — они не используются и только добавляли
      # 404-запросы. 16 соединений — это не «долбить», а не стоять в очереди.
      http2 = false;
      download-attempts = 8;
      http-connections = 16;
      narinfo-cache-negative-ttl = 1800;
      stalled-download-timeout = 60;
      # mkForce, иначе NixOS-модуль добавит свой "https://cache.nixos.org/"
      # (mkAfter) и официальный кэш будет в списке дважды — удвоенная очередь
      # narinfo. Список теперь ровно такой, как здесь.
      substituters = lib.mkForce [
        "https://cache.nixos.org"
        # Зеркало cache.nixos.org с тем же ключом (проверено: narinfo и Sig
        # совпадают). Русский IP, но по скорости здесь медленнее официального;
        # поэтому запасной, а не основной.
        "https://mirror.yandex.ru/nixos"
        # snix отдаёт NAR без сжатия; priority=100 делает его запасным,
        # а не основным (у самого snix в nix-cache-info priority=39).
        "https://nixos.snix.store?priority=100"
        "https://freesmlauncher.cachix.org"
        "https://noctalia.cachix.org"
      ];
      trusted-substituters = [
        "https://nixos.snix.store"
        "https://freesmlauncher.cachix.org"
        "https://noctalia.cachix.org"
      ];
      trusted-public-keys = [
        "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
        "freesmlauncher.cachix.org-1:Jcp5Q9wiLL+EDv8Mh7c6L9xGk+lXr7/otpKxMOuBuDs="
        "noctalia.cachix.org-1:pCOR47nnMEo5thcxNDtzWpOxNFQsBRglJzxWPp3dkU4="
      ];
      trusted-users = [
        "root"
        "@wheel"
      ];
    };
  };
}
