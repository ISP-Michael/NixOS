{
  pkgs,
  ...
}:
pkgs.stdenv.mkDerivation {
  pname = "opencode";
  version = "2.5.0";

  src = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.5.0.tgz";
    hash = "sha512-YpDnfdoTHGqY0GIzcN5UC9FLSAuLq4TGW6thd53Eb3Q/XW2nwB3U7qxlitjxFHDdBi1qjpFGmDJhc7YOIsZpYw==";
  };

  nativeBuildInputs = [
    pkgs.autoPatchelfHook
  ];

  buildInputs = [
    pkgs.glibc
    pkgs.stdenv.cc.cc.lib
  ];

  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    install -Dm755 bin/opencode $out/bin/opencode
    runHook postInstall
  '';

  meta = {
    description = "OpenCode 2 coding agent";
    homepage = "https://opencode.ai";
    mainProgram = "opencode";
    platforms = [
      "x86_64-linux"
    ];
  };
}
