{
  pkgs,
  lib,
  ...
}:
let
  settings = {
    version = 1;
    globalViewSettings = {
      webtoonMode = true;
      scrolled = true;
      scrolledDirection = "vertical";
      zoomMode = "fit-width";
      zoomLevel = 100;
      spreadMode = "none";
      maxColumnCount = 1;
      gapPercent = 0;
      columnGapPx = 0;
      marginTopPx = 0;
      marginBottomPx = 0;
      marginLeftPx = 0;
      marginRightPx = 0;
      showHeader = false;
      showFooter = false;
      hideScrollbar = true;
      contrast = 100;
      applyThemeToPDF = false;
      invertImgColorInDark = false;
    };
  };
in
{
  home = {
    packages = [
      pkgs.readest
    ];

    # Seed Readest's first-run settings: PDFs/comics open as a seamless
    # vertical webtoon strip. Existing settings are never overwritten.
    activation.readestDefaults = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      settings="$HOME/.config/com.bilingify.readest/settings.json"
      if [ ! -e "$settings" ]; then
        mkdir -p "$(dirname "$settings")"
        cat > "$settings" <<'EOF'
      ${builtins.toJSON settings}
      EOF
      fi
    '';
  };
}
