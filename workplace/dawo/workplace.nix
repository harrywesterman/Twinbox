{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.twinbox.workplace;
  httpsUrl = lib.types.nullOr (lib.types.strMatching "https://[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?/?");
  office = pkgs.callPackage ./nextcloud-office.nix { };
  officeDesktopId = office.desktopId;
  openWebApp =
    name: desktopName: url:
    pkgs.makeDesktopItem {
      inherit name desktopName;
      exec = "${pkgs.xdg-utils}/bin/xdg-open ${url}";
      icon = "web-browser";
      categories = [ "Network" ];
    };
  desktopItems =
    lib.optionals (cfg.portalUrl != null) [
      (openWebApp "twinbox-portal" "Twinbox" cfg.portalUrl)
    ]
    ++ lib.optionals (cfg.nextcloudUrl != null) [
      (openWebApp "twinbox-nextcloud-files" "Nextcloud Files" cfg.nextcloudUrl)
    ];
in
{
  imports = [ ./authentik.nix ];

  options.twinbox.workplace = {
    portalUrl = lib.mkOption {
      type = httpsUrl;
      default = null;
      description = "HTTPS origin of the Twinbox Portal desktop launcher.";
    };
    nextcloudUrl = lib.mkOption {
      type = httpsUrl;
      default = null;
      description = "HTTPS origin of the Nextcloud Files desktop launcher.";
    };
  };

  config = {
    dawo.desktop = {
      plasma.enable = lib.mkForce false;
      gnome.enable = lib.mkForce true;
    };
    dawo.apps = {
      office.enable = lib.mkForce false;
      comms.enable = lib.mkForce false;
      creative.enable = lib.mkForce false;
      media.enable = lib.mkForce false;
    };
    # Deploy reviewed configurations with their lock file as a unit.
    dawo.autoUpdate.enable = lib.mkOverride 90 false;
    programs.firefox.enable = true;
    programs.firefox.policies = lib.mkIf (cfg.portalUrl != null) {
      Homepage = {
        URL = cfg.portalUrl;
        StartPage = "homepage";
        Locked = false;
      };
    };

    environment.systemPackages = [
      pkgs.nextcloud-client
      office
    ]
    ++ desktopItems;

    xdg.mime.defaultApplications = lib.genAttrs [
      "application/vnd.oasis.opendocument.text"
      "application/vnd.oasis.opendocument.spreadsheet"
      "application/vnd.oasis.opendocument.presentation"
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    ] (_: officeDesktopId);
  };
}
