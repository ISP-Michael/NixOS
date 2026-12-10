{
  pkgs,
  lib,
  ...
}:
let
  applyKdeTheme = pkgs.writeShellApplication {
    name = "apply-kde-theme";
    runtimeInputs = [
      pkgs.glib
      pkgs.kdePackages.kconfig
    ];
    text = builtins.readFile ./apply-kde-theme.sh;
  };
in
{
  home = {
    packages = [
      applyKdeTheme
    ];
    activation.applyKdeTheme = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      ${applyKdeTheme}/bin/apply-kde-theme || true
    '';
  };

  xdg.configFile = {
    "noctalia/apply-kde.sh".source = "${applyKdeTheme}/bin/apply-kde-theme";
  };
}
