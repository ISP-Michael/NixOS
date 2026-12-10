{
  pkgs,
  ...
}:
let
  updateScript = pkgs.writeShellScript "nix-index-update" ''
    set -eu

    dir="$HOME/.cache/nix-index"
    arch="$(uname -m)"
    os="$(uname | tr '[:upper:]' '[:lower:]')"
    name="index-$arch-$os"
    url="https://github.com/nix-community/nix-index-database/releases/latest/download/$name"

    mkdir -p "$dir"
    tmp="$(mktemp "$dir/.index.XXXXXX")"
    trap 'rm -f "$tmp"' EXIT

    ${pkgs.curl}/bin/curl -fsSL --retry 3 --retry-delay 5 --max-time 600 -o "$tmp" "$url"
    chmod 644 "$tmp"
    mv -f "$tmp" "$dir/$name"
    ln -f "$dir/$name" "$dir/files"
  '';
in
{
  systemd = {
    user = {
      services = {
        nix-index-update = {
          Unit = {
            Description = "Refresh prebuilt nix-index database";
          };
          Service = {
            Type = "oneshot";
            ExecStart = "${updateScript}";
            Nice = 19;
            IOSchedulingClass = "idle";
            CPUSchedulingPolicy = "idle";
            TimeoutStartSec = "15min";
          };
        };
      };
      timers = {
        nix-index-update = {
          Unit = {
            Description = "Weekly nix-index database refresh";
          };
          Timer = {
            OnCalendar = "weekly";
            Persistent = true;
            RandomizedDelaySec = "3h";
          };
          Install = {
            WantedBy = [
              "timers.target"
            ];
          };
        };
      };
    };
  };
}
