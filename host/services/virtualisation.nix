{
  lib,
  pkgs,
  ...
}:
{
  # libvirtd не нужен на boot: оставляем его socket-активацию, а сам демон
  # разбудит virt-manager/virsh, когда VM действительно понадобится.
  systemd.services.libvirtd.wantedBy = lib.mkForce [ ];

  # Docker стартует параллельно, не дожидаясь network-online.target:
  # демону сеть для запуска не нужна, а NetworkManager-wait-online держал
  # graphical.target и greeter. После ребута проверить SearXNG/8888.
  systemd.services.docker = {
    overrideStrategy = "asDropin";
    after = lib.mkForce [ ];
    wants = lib.mkForce [ ];
    unitConfig = {
      After = [
        ""
        "network.target"
        "nss-lookup.target"
        "docker.socket"
        "firewalld.service"
        "containerd.service"
        "time-set.target"
      ];
      Wants = [
        ""
        "containerd.service"
      ];
    };
  };

  virtualisation = {
    docker = {
      enable = true;
      # VPN-туннель amn0 имеет MTU 1376, а docker0 по умолчанию 1500.
      # Пакеты больше 1376 дропаются, TLS-handshake из контейнеров висит
      # до таймаута. Держим MTU bridge не выше туннеля.
      daemon = {
        settings = {
          mtu = 1376;
        };
      };
    };
    libvirtd = {
      enable = true;
    };
    spiceUSBRedirection = {
      enable = true;
    };
  };
}
