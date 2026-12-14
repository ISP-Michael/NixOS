{
  lib,
  ...
}:
{
  nix = {
    optimise = {
      automatic = true;
      dates = [
        "Sun 03:00"
      ];
    };
    gc = {
      automatic = true;
      dates = "weekly";
      options = "--delete-older-than 30d";
    };
  };

  systemd = {
    # Пропущенный оптимизатор не должен стартовать при следующем входе:
    # если ноут был выключен в 03:00, просто пропускаем до следующего воскресенья.
    timers = {
      nix-optimise = {
        timerConfig = {
          Persistent = lib.mkForce false;
        };
      };
    };
    services = {
      # Store maintenance must never compete with a game.
      nix-optimise = {
        serviceConfig = {
          Nice = 19;
          IOSchedulingClass = "idle";
          CPUSchedulingPolicy = "idle";
        };
      };
      nix-gc = {
        serviceConfig = {
          Nice = 19;
          IOSchedulingClass = "idle";
          CPUSchedulingPolicy = "idle";
        };
      };
    };
  };
}
