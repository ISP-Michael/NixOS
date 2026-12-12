let
  avoid = "(systemd|sshd|Xorg|Hyprland|Xwayland|opencode|wine)";
in
{
  services = {
    earlyoom = {
      enable = true;
      freeMemThreshold = 10;
      freeMemKillThreshold = 5;
      # earlyoom triggers only when BOTH memory and swap are low. Swap here is
      # 13 ГиБ (zram + file), so the default 10% would make it inert; ignore swap.
      freeSwapThreshold = 100;
      freeSwapKillThreshold = 100;
      extraArgs = [
        "--avoid"
        avoid
      ];
    };
  };
}
