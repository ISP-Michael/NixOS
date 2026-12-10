{
  pkgs,
  ...
}:
let
  updateScript = pkgs.writeShellApplication {
    name = "nix-index-update";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.curl
    ];
    text = builtins.readFile ./nix-index-update.sh;
  };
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
            ExecStart = "${updateScript}/bin/nix-index-update";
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
