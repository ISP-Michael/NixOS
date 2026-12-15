{
  # binfmt_misc — это automount: systemd-binfmt ждал его ~0.85 с. Явно
  # подтягиваем mount, чтобы sysinit не терял время на automount-триггер.
  systemd.services.systemd-binfmt = {
    wants = [
      "proc-sys-fs-binfmt_misc.mount"
    ];
    requires = [
      "proc-sys-fs-binfmt_misc.mount"
    ];
  };
  programs = {
    appimage = {
      enable = true;
      binfmt = true;
    };
  };
}
