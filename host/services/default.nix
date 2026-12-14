{
  imports = [
    ./amnezia.nix
    ./logind.nix
    ./qbittorrent.nix
    ./searxng
    ./virtualisation.nix
    ../../apps/amnezia/module.nix
  ];

  networking = {
    modemmanager = {
      enable = false;
    };
  };

  systemd = {
    oomd = {
      enable = false;
    };
  };
}
