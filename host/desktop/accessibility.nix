{
  # AT-SPI нужен hypruse для чтения accessibility-дерева приложений.
  services.gnome.at-spi2-core = {
    enable = true;
  };
}
