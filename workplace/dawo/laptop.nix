{ dawo, workplace }:
{
  config,
  lib,
  ...
}:
let
  cfg = config.twinbox.workplace;
  core = dawo.modules.nixos;
in
{
  imports = [
    core.boot-loader
    core.boot-plymouth-bzk
    core.disko-single-nvme-luks
    core.hardware-generic-x86
    core.profiles-dawo-generic
    core.maid-dawo-generic
    dawo.inputs.home-manager.nixosModules.home-manager
    workplace
  ];

  options.twinbox.workplace = {
    installDisk = lib.mkOption {
      type = lib.types.strMatching "/dev/disk/by-id/[^/]+";
      description = "Persistent ID of the laptop disk selected by the operator.";
    };
    sextantUrl = lib.mkOption {
      type = lib.types.nullOr (lib.types.strMatching "https://[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?");
      default = null;
      description = "HTTPS origin of the pilot Sextant console. Enables in-place adoption.";
    };
  };

  config = {
    _module.args.hostConfig = lib.mkDefault { name = config.networking.hostName; };
    home-manager.extraSpecialArgs.hostConfig = {
      name = config.networking.hostName;
    };
    disko.devices.disk.main.device = lib.mkForce cfg.installDisk;
    dawo.bootstrapUser.enable = false;

    dawo.sextant = lib.mkIf (cfg.sextantUrl != null) {
      enable = true;
      options = {
        url = cfg.sextantUrl;
        hardware = "hardware-generic-x86";
        layout = "disko-single-nvme-luks";
      };
    };
  };
}
