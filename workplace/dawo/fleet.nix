{ dawo, workplace }:
{
  config,
  lib,
  pkgs,
  ...
}:
{
  imports = [
    (import ./appliance.nix { inherit dawo workplace; })
    dawo.inputs.sextant.nixosModules.device
  ];
  # DAWO-Core already declares these options in its identity services.
  disabledModules = [ "${dawo.inputs.sextant.outPath}/deploy/nixos/device/integrations.nix" ];

  # The virtual disk is managed by Proxmox and the image uses an ext4 root.
  sextant.disk.defaultLayout = false;
  sextant.disk.requireEncryption = false;
  networking.hostName = lib.mkForce config.sextant.deviceTag;
  # Comin's SSH authentication does not cover the Sextant HTTPS credential.
  # Run the authenticated fleet update from a root-owned systemd service.
  dawo.autoUpdate.enable = lib.mkForce false;
  systemd.services.twinbox-fleet-update = {
    description = "Update the validated personal DAWO fleet";
    path = [
      pkgs.git
      pkgs.nixos-rebuild
      pkgs.nix
    ];
    restartIfChanged = false;
    stopIfChanged = false;
    unitConfig.ConditionPathExists = "/var/lib/twinbox/fleet/fleet.json";
    serviceConfig = {
      Type = "oneshot";
      UMask = "0077";
      ExecStart = "${pkgs.python3}/bin/python3 ${./fleet_update.py}";
    };
  };
  systemd.timers.twinbox-fleet-update = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "30min";
      OnUnitInactiveSec = "30min";
      Unit = "twinbox-fleet-update.service";
    };
  };
}
