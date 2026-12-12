{
  pkgs,
  ...
}:
let
  version = "5.1.1.10";
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "amnezia-vpn-run";
  inherit version;

  src = pkgs.fetchurl {
    url =
      "https://github.com/amnezia-vpn/amnezia-client/releases/download/${version}/"
      + "AmneziaVPN_${version}_linux_x64.run";
    hash = "sha256-NwRtnrMYjWnRiwOOEqOLHTLf4JCitXIdxwLw4mzZcCY=";
  };

  dontUnpack = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    install -Dm755 $src $out/share/amnezia-vpn/AmneziaVPN.run
    runHook postInstall
  '';

  meta = {
    description = "AmneziaVPN 5.1.1.10 installer (run at activation)";
    homepage = "https://amnezia.org";
    platforms = [
      "x86_64-linux"
    ];
  };
}
