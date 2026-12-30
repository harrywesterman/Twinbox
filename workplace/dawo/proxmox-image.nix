{
  pkgs,
  config,
  lib,
  nixpkgs,
}:
let
  # Populate ext4 with e2fsprogs when LKL directory traversal fails on
  # overlay-backed Nix builders.
  copyRoot = pkgs.writeShellScriptBin "cptofs" ''
    set -euo pipefail
    partition=
    image=
    while (( $# )); do
      case "$1" in
        -p) shift ;;
        -P) partition="$2"; shift 2 ;;
        -t) test "$2" = ext4; shift 2 ;;
        -i) image="$2"; shift 2 ;;
        *) break ;;
      esac
    done
    test -n "$partition" && test -n "$image" && (( $# >= 2 ))
    root="$(dirname "$1")"
    read -r start sectors < <(
      ${pkgs.util-linux}/bin/partx --raw --noheadings \
        --output START,SECTORS --nr "$partition" "$image"
    )
    # Match cptofs's root ownership. The image builder applies the configured
    # ownerships after booting. Stream the archive to avoid a second copy.
    ${pkgs.gnutar}/bin/tar --numeric-owner --owner=0 --group=0 -C "$root" -cf - . |
      ${pkgs.e2fsprogs}/bin/mke2fs -t ext4 -F -b 4096 -L nixos \
        -E "offset=$((start * 512))" -d - "$image" "$((sectors / 8))"
  '';
in
import (nixpkgs + "/nixos/lib/make-disk-image.nix") {
  name = "twinbox-dawo-proxmox";
  baseName = "twinbox-dawo";
  inherit config lib;
  pkgs = pkgs // {
    lkl = copyRoot;
  };
  inherit (config.proxmox) partitionTableType;
  inherit (config.proxmox.qemuConf) additionalSpace bootSize;
  inherit (config.virtualisation) diskSize;
  format = "raw";
  copyChannel = false;
}
