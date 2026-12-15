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
          # Рабочий стол 1920x1080. scale=1.25 — ровно 1536x864 logical и
          # 1920x1080 buffer (без дробного округления 1919x1079, как у 1.2);
          # интерфейс крупнее, но пиксель-в-пиксель. 1.5 раньше мылил текст.
          output = {
            width = 1920;
            height = 1080;
            scale = 1.25;
            use_synced_settings = false;
          };
          # Тот же шрифт, что в рабочей сессии: DejaVu Sans шире и чётче
          # тонкого дефолтного на логических 1600x900.
          appearance = {
            font_family = "DejaVu Sans";
            corner_radius_scale = 1.0;
          };
          # Тот же фон, что у Plymouth: без подтягивания обоев из сессии.
          appearance.wallpaper = {
            path = "${../hardware/plymouth/background.png}";
            fill_mode = "crop";
          };
        };
      };
    };
  };
}
