{
  lib,
  stdenvNoCC,
  fetchurl,
  dpkg,
  buildFHSEnv,
}:
let
  version = "9.3.8";
  upstreamName = "nextcloud-office-nextcloudoffice";
  payload = stdenvNoCC.mkDerivation {
    pname = "nextcloud-office-desktop-payload";
    inherit version;

    src = fetchurl {
      url = "https://github.com/nextcloud-releases/Office-DesktopEditors/releases/download/v${version}/${upstreamName}_${version}-0_amd64.deb";
      sha256 = "4d24d9772260757a50266385d760deefe804a915a94b3a79987ae390fca37a51";
    };

    nativeBuildInputs = [ dpkg ];
    dontUnpack = true;
    dontConfigure = true;
    dontBuild = true;
    dontStrip = true;
    dontPatchELF = true;

    installPhase = ''
      runHook preInstall
      dpkg-deb -x "$src" unpacked
      mkdir -p "$out/bin" "$out/share"
      mv unpacked/opt "$out/opt"
      cp -r unpacked/usr/share/applications unpacked/usr/share/icons "$out/share/"
      install -m755 "unpacked/usr/bin/${upstreamName}" "$out/bin/nextcloud-office"
      substituteInPlace "$out/bin/nextcloud-office" \
        --replace-fail /opt/nextcloud-office/ "$out/opt/nextcloud-office/"
      patchShebangs "$out/bin/nextcloud-office"
      runHook postInstall
    '';
  };
in
(buildFHSEnv {
  pname = "nextcloud-office";
  inherit version;

  # The upstream editor ships its own Qt and CEF. Give their ELF binaries a
  # conventional Linux library layout and use Xwayland in the GNOME session.
  targetPkgs =
    pkgs: with pkgs; [
      payload
      alsa-lib
      at-spi2-atk
      at-spi2-core
      brotli
      bzip2
      cairo
      carlito
      cups
      curl
      dbus
      dejavu_fonts
      desktop-file-utils
      expat
      firebird
      fontconfig
      freetype
      gcc-unwrapped.lib
      gdk-pixbuf
      glib
      gst_all_1.gst-libav
      gst_all_1.gst-plugins-base
      gst_all_1.gst-plugins-ugly
      gst_all_1.gstreamer
      gtk3
      harfbuzz
      krb5
      libdrm
      libgbm
      libGL
      libnotify
      libpq
      libpulseaudio
      libx11
      libxcb
      libxcb-cursor
      libxcb-image
      libxcb-keysyms
      libxcb-render-util
      libxcb-util
      libxcb-wm
      libxcomposite
      libxdamage
      libxext
      libxfixes
      libxi
      libxkbcommon
      libxrandr
      libxrender
      libxscrnsaver
      libxtst
      liberation_ttf
      nspr
      nss
      pango
      qt6.qtquick3d
      qt6.qtshadertools
      systemd
      unixODBC
      wayland
      xdg-user-dirs
      xdg-utils
      xkeyboard_config
      zlib
      zstd
    ];
  profile = ''
    export QT_QPA_PLATFORM=xcb
    export QT_XKB_CONFIG_ROOT="/usr/share/X11/xkb"
  '';
  runScript = "/bin/nextcloud-office";

  extraInstallCommands = ''
    mkdir -p "$out/share"
    ln -s "${payload}/share/icons" "$out/share/icons"
    cp -r "${payload}/share/applications" "$out/share/applications"
    chmod u+w "$out/share/applications/${upstreamName}.desktop"
    substituteInPlace "$out/share/applications/${upstreamName}.desktop" \
      --replace-fail "/usr/bin/${upstreamName}" "$out/bin/nextcloud-office"
    ${stdenvNoCC.shell} -n "${payload}/bin/nextcloud-office"
  '';

  meta = {
    description = "Nextcloud Office Desktop document editors";
    homepage = "https://nextcloud.com/office/";
    license = lib.licenses.agpl3Plus;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "x86_64-linux" ];
    mainProgram = "nextcloud-office";
  };
})
// {
  desktopId = "${upstreamName}.desktop";
}
