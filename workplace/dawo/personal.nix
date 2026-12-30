{
  config,
  lib,
  pkgs,
  ...
}:
let
  tailremote = import ./tailremote.nix { inherit pkgs; };
  gateway = pkgs.writeShellScript "twinbox-peer-gateway" ''
    while [ ! -r /etc/twinbox/peer.json ]; do
      sleep 2
    done
    export TAILREMOTE="${tailremote}/bin/tailremote"
    export TAILREMOTE_WEB="${tailremote}/share/tailremote/web"
    export TWINBOX_PEER_CONFIG=/etc/twinbox/peer.json
    exec ${pkgs.python3}/bin/python3 ${./peer_gateway.py}
  '';
in
{
  options.twinbox.personalVm = {
    netbirdManagementUrl = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "NetBird management URL for the personal VM.";
    };
    netbirdSetupKeyFile = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Runtime path to the NetBird enrollment key.";
    };
  };
  config =
    let
      cfg = config.twinbox.personalVm;
    in
    {
      assertions = [
        {
          assertion = (cfg.netbirdManagementUrl == null) == (cfg.netbirdSetupKeyFile == null);
          message = "Configure both the NetBird management URL and the enrollment key file.";
        }
        {
          assertion = !config.dawo.identity.enable && !config.twinbox.workplace.authentik.enable;
          message = "A personal VM uses the Twinbox session, without a directory login.";
        }
      ];
      services.netbird = lib.mkIf (cfg.netbirdManagementUrl != null && cfg.netbirdSetupKeyFile != null) {
        enable = true;
        clients.default = {
          environment.NB_MANAGEMENT_URL = cfg.netbirdManagementUrl;
          login = {
            enable = true;
            setupKeyFile = cfg.netbirdSetupKeyFile;
          };
        };
      };
      dawo.bootstrapUser.enable = lib.mkForce false;
      # Plasma's portal supports per-application remote desktop preauthorization.
      dawo.desktop = {
        gnome.enable = lib.mkOverride 40 false;
        plasma.enable = lib.mkOverride 40 true;
      };
      services.displayManager.sddm.wayland.enable = true;
      services.displayManager.defaultSession = "plasma";
      users.users.workplace = {
        isNormalUser = true;
        hashedPassword = "!";
        homeMode = "0700";
      };
      services.openssh.enable = lib.mkOverride 40 false;
      services.displayManager.autoLogin = {
        enable = lib.mkForce true;
        user = lib.mkForce "workplace";
      };
      environment.etc."xdg/kscreenlockerrc".text = lib.mkForce ''
        [Daemon][$i]
        Autolock=false
        LockOnResume=false
      '';
      systemd.user.services.twinbox-wallpaper = {
        description = "Set the Twinbox Plasma wallpaper";
        wantedBy = [ "graphical-session.target" ];
        after = [ "graphical-session.target" ];
        partOf = [ "graphical-session.target" ];
        unitConfig.ConditionUser = "workplace";
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${pkgs.kdePackages.plasma-workspace}/bin/plasma-apply-wallpaperimage ${./twinbox-wallpaper.svg}";
        };
      };
      systemd.user.services."app-org.twinbox.TailRemote" = {
        description = "Tailremote for the personal Plasma session";
        wantedBy = [ "graphical-session.target" ];
        after = [ "graphical-session.target" ];
        partOf = [ "graphical-session.target" ];
        unitConfig = {
          ConditionUser = "workplace";
        };
        serviceConfig = {
          # KDE's portal associates this systemd unit with the application ID.
          # Grant only this application the remote-desktop permission.
          ExecStartPre = "${pkgs.flatpak}/bin/flatpak permission-set kde-authorized remote-desktop org.twinbox.TailRemote yes";
          ExecStart = "${gateway}";
          UMask = "0077";
          StandardOutput = "null";
          StandardError = "null";
          Restart = "on-failure";
        };
      };
    };
}
