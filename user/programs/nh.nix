{
  identity,
  pkgs,
  ...
}:
{
  programs = {
    nh = {
      enable = true;
      flake = identity.repoPath;
      clean = {
        enable = true;
        dates = "daily";
        extraArgs = "--keep-one --keep 3";
      };
    };
  };
  systemd.user.services.nh-clean.Service = {
    # /etc/nixos/result — пользовательский symlink от `nixos-rebuild build`;
    # без него root-owned auto-gcroot становится висячим и не держит 44 ГБ.
    ExecStartPre = "${pkgs.coreutils}/bin/rm -f /etc/nixos/result";
    Nice = 19;
    IOSchedulingClass = "idle";
  };
}
