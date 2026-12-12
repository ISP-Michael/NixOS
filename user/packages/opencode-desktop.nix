{
  alsa-lib,
  at-spi2-atk,
  at-spi2-core,
  atk,
  autoPatchelfHook,
  cairo,
  copyDesktopItems,
  cups,
  dbus,
  dpkg,
  expat,
  fetchurl,
  gdk-pixbuf,
  glib,
  gtk3,
  lib,
  libdrm,
  libgbm,
  libGL,
  libnotify,
  libpulseaudio,
  libsecret,
  libuuid,
  libx11,
  libxcb,
  libxcomposite,
  libxdamage,
  libxext,
  libxfixes,
  libxkbcommon,
  libxrandr,
  libxscrnsaver,
  libxtst,
  makeDesktopItem,
  makeWrapper,
  nspr,
  nss,
  pango,
  stdenv,
  systemd,
}:

let
  version = "2.5.0";
  runtimeLibs = [
    alsa-lib
    at-spi2-atk
    at-spi2-core
    atk
    cairo
    cups
    dbus
    expat
    gdk-pixbuf
    glib
    gtk3
    libdrm
    libgbm
    libGL
    libnotify
    libpulseaudio
    libsecret
    libuuid
    libxkbcommon
    nspr
    nss
    pango
    systemd
    libx11
    libxcomposite
    libxdamage
    libxext
    libxfixes
    libxrandr
    libxscrnsaver
    libxtst
    libxcb
  ];
in
stdenv.mkDerivation {
  pname = "opencode-desktop";
  inherit version;

  src = fetchurl {
    url = "https://github.com/anomalyco/opencode/releases/download/v${version}/opencode-desktop-linux-amd64.deb";
    sha256 = "fc2bc59dd0522fda40974af7128291553f97ae44eee9a1d5c006f14f236eeec2";
  };

  nativeBuildInputs = [
    autoPatchelfHook
    copyDesktopItems
    dpkg
    makeWrapper
  ];

  buildInputs = runtimeLibs;

  unpackPhase = ''
    runHook preUnpack
    dpkg-deb -x "$src" .
    runHook postUnpack
  '';

  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/opt" "$out/bin" "$out/share"
    cp -a opt/OpenCode "$out/opt/OpenCode"

    chmod +x \
      "$out/opt/OpenCode/ai.opencode" \
      "$out/opt/OpenCode/chrome_crashpad_handler" \
      "$out/opt/OpenCode/resources/opencode-cli"

    makeWrapper "$out/opt/OpenCode/ai.opencode" "$out/bin/opencode-desktop" \
      --prefix LD_LIBRARY_PATH : "${lib.makeLibraryPath runtimeLibs}" \
      --set-default ELECTRON_OZONE_PLATFORM_HINT auto

    cp -a usr/share/icons "$out/share/icons"

    runHook postInstall
  '';

  desktopItems = [
    (makeDesktopItem {
      name = "opencode-desktop";
      desktopName = "OpenCode";
      comment = "Open source AI coding agent";
      exec = "opencode-desktop %U";
      icon = "ai.opencode";
      categories = [
        "Development"
      ];
      mimeTypes = [
        "x-scheme-handler/opencode"
      ];
      startupWMClass = "ai.opencode.desktop";
    })
  ];

  meta = {
    description = "OpenCode desktop client with built-in browser";
    homepage = "https://opencode.ai/desktop";
    license = lib.licenses.mit;
    platforms = [
      "x86_64-linux"
    ];
    sourceProvenance = [
      lib.sourceTypes.binaryNativeCode
    ];
  };
}
