{
  pkgs,
  ...
}:
{
  # Графический вход вместо ручного логина в TTY: greetd на VT1 запускает
  # Noctalia Greeter, сессию выбирает из wayland-sessions (Hyprland там уже есть
  # через programs.hyprland). Курсор и раскладка — как в рабочей сессии.
  services = {
    displayManager = {
      noctalia-greeter = {
        enable = true;
        cursorTheme = {
          package = pkgs.nordzy-cursor-theme;
          name = "Nordzy-cursors-white";
        };
        settings = {
          session = {
            default = "Hyprland";
          };
          keyboard = {
            layout = "us,ru";
            options = "grp:win_space_toggle";
          };
          cursor = {
            size = 36;
          };
        };
      };
    };
  };
}
