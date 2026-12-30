{ pkgs }:
pkgs.stdenv.mkDerivation {
  pname = "tailremote";
  version = "unstable-2026-12-05";
  src = pkgs.fetchFromGitHub {
    owner = "LewisOrton";
    repo = "tailremote";
    rev = "aeb64bb4d9c464598ba08d858b5579ca5a609117";
    hash = "sha256-QwLrCt3xH9By8ndxEEGp6rOmFfaLPjKIVQKoSaNAk8o=";
  };
  nativeBuildInputs = with pkgs; [
    cmake
    ninja
    pkg-config
    makeWrapper
    wayland-scanner
  ];
  buildInputs = with pkgs; [
    wayland
    wayland-protocols
    libdrm
    pipewire
    systemd
    libei
    openssl
    linux-pam
  ];
  postPatch = ''
    substituteInPlace linux/src/host/tr_host_http.c \
      --replace-fail 'host->cfg.direct_mode ? "0.0.0.0" : "127.0.0.1"' 'inet_ntoa((struct in_addr){ .s_addr = htonl(INADDR_LOOPBACK) })' \
      --replace-fail 'dcfg.bind_addr = "0.0.0.0"' 'dcfg.bind_addr = inet_ntoa((struct in_addr){ .s_addr = htonl(INADDR_LOOPBACK) })'
    substituteInPlace linux/src/host/tr_host.c \
      --replace-fail 'tr_host_sync_direct_mdns(host);' '(void)host;'
  '';
  cmakeDir = "../linux";
  cmakeBuildType = "Debug";
  buildPhase = "cmake --build . --target tailremote";
  installPhase = ''
    install -Dm755 tailremote "$out/bin/tailremote"
    mkdir -p "$out/share/tailremote"
    cp -r ../web "$out/share/tailremote/"
    wrapProgram "$out/bin/tailremote" \
      --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.wl-clipboard ]} \
      --prefix LD_LIBRARY_PATH : ${
        pkgs.lib.makeLibraryPath (
          with pkgs;
          [
            libxkbcommon
            libei
            libva
            libdrm
          ]
        )
      }
  '';
  meta.license = pkgs.lib.licenses.agpl3Only;
}
