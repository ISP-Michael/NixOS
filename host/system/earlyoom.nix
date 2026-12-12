{
  services = {
    earlyoom = {
      enable = true;
      freeMemThreshold = 10;
      freeSwapThreshold = 10;
      extraArgs = [
        "--avoid"
        "(systemd|sshd|Xorg|Hyprland|Xwayland|opencode|wine)"
      ];
    };
  };
}
