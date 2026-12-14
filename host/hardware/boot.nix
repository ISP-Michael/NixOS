{
  lib,
  pkgs,
  ...
}:
let
  # Тема Plymouth лежит рядом с модулем: тёмный фон, орбита и поле для
  # пароля LUKS. ImageDir в тему не подставляем: в initrd и в stage 2
  # каталог всегда доступен как /etc/plymouth/themes/noctalia.
  plymouthTheme = pkgs.runCommand "noctalia-plymouth-theme" { } ''
    mkdir -p $out/share/plymouth/themes/noctalia
    cp -r ${./plymouth}/. $out/share/plymouth/themes/noctalia/
  '';
in
{
  boot = {
    kernelPackages = pkgs.linuxPackages_latest;
    kernelParams = [
      "amdgpu.dcdebugmask=0x40000"
      "amdgpu.ppfeaturemask=0xfffffeff"
      "iomem=relaxed"
      "preempt=full"
      # Тихая загрузка: список сервисов закрывает Plymouth, а не лог.
      "quiet"
      "rd.udev.log_level=3"
      "rd.systemd.show_status=auto"
      # VT1 — greeter/session; fbcon живёт только на VT2+, поэтому текст
      # консоли не выскакивает ни на старте, ни при входе. Recovery — Ctrl+Alt+F2.
      "fbcon=vc:2-63"
      "vt.global_cursor_default=0"
    ];

    # Сообщения ядра и systemd на консоли — только ошибки.
    consoleLogLevel = 3;

    plymouth = {
      enable = true;
      theme = "noctalia";
      themePackages = [
        plymouthTheme
      ];
    };

    loader = {
      # 0 — меню не показывается; удержать клавишу при загрузке, чтобы
      # выбрать поколение (loader.conf(5)). Экономит 2 секунды.
      timeout = 0;
      efi = {
        canTouchEfiVariables = true;
      };
      systemd-boot = {
        enable = true;
        configurationLimit = 10;
      };
    };
  };
  # Plymouth не скрывает последний кадр при выходе: splash висит, пока
  # greeter не отрисует первый кадр. Иначе между ними ~7 секунд tty.
  # amdgpu в initrd: LUKS-splash рисуется сразу в нативном режиме GPU,
  # без simpledrm и позднего переключения на 32-й секунде.
  hardware.amdgpu.initrd.enable = true;
  systemd.services.plymouth-quit = {
    overrideStrategy = "asDropin";
    serviceConfig.ExecStart = lib.mkForce [
      ""
      "-${pkgs.plymouth}/bin/plymouth quit --retain-splash"
    ];  };
  services = {
    udev = {
      # ntsync is created root-only; "uaccess" gives the logged-in user
      # access to /dev/ntsync without a world-writable device.
      extraRules = ''
        KERNEL=="ntsync", TAG+="uaccess"
      '';
    };
  };
}
