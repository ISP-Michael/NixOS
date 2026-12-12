{
  pkgs,
  ...
}:
let
  version = "5.0.6";
  libPath = pkgs.lib.makeLibraryPath [
    pkgs.libGL
    pkgs.libpulseaudio
    pkgs.libxxf86vm
  ];
  jar = pkgs.fetchurl {
    url = "https://github.com/yairm210/Unciv/releases/download/${version}/Unciv.jar";
    hash = "sha256-5HouUaN3zCzGXKS8NNzx1RRdfIsJbsiAHok2RkuGpm0=";
  };
  unciv = pkgs.unciv.overrideAttrs (_old: {
    name = "unciv-${version}";
    inherit version;
    src = jar;
    installPhase = ''
      runHook preInstall

      makeWrapper ${pkgs.jre}/bin/java $out/bin/unciv \
        --prefix LD_LIBRARY_PATH : "${libPath}" \
        --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.jre ]} \
        --add-flags "-jar ${jar}"

      install -Dm444 ${pkgs.unciv}/share/icons/hicolor/512x512/apps/unciv.png \
        $out/share/icons/hicolor/512x512/apps/unciv.png

      runHook postInstall
    '';
  });
in
{
  home.packages = [
    unciv
  ];
}
