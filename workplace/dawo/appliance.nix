{ dawo, workplace }:
{
  config,
  lib,
  modulesPath,
  pkgs,
  ...
}:
let
  core = dawo.modules.nixos;
in
{
  imports = [
    core.profiles-dawo-generic
    core.maid-dawo-generic
    dawo.inputs.home-manager.nixosModules.home-manager
    workplace
    ./personal.nix
    (modulesPath + "/virtualisation/proxmox-image.nix")
  ];

  options.twinbox.personalVm.fleetRepoUrl = lib.mkOption {
    type = lib.types.nullOr lib.types.str;
    default = null;
    description = "Sextant-validated fleet overlay repository for this appliance.";
  };

  config = {

    _module.args.hostConfig = lib.mkDefault { name = config.networking.hostName; };
    home-manager.extraSpecialArgs.hostConfig.name = config.networking.hostName;
    networking.hostName = "twinbox-dawo";
    networking.useDHCP = lib.mkDefault true;
    boot.initrd.availableKernelModules = [
      "virtio_scsi"
      "virtio_net"
      "virtio_gpu"
    ];
    hardware.enableAllFirmware = lib.mkForce false;
    hardware.enableRedistributableFirmware = lib.mkForce false;
    hardware.graphics.enable = true;
    hardware.graphics.extraPackages = lib.mkForce [ ];
    hardware.graphics.extraPackages32 = lib.mkForce [ ];
    services.netbird.enable = true;
    services.netbird.ui.enable = false;
    networking.firewall.interfaces.${config.services.netbird.clients.default.interface} = {
      allowedTCPPorts = [ 7443 ];
      allowedUDPPortRanges = [
        {
          from = 1024;
          to = 65535;
        }
      ];
    };
    services.sextant-agent.enable = true;
    environment.systemPackages = [ pkgs.nixos-rebuild ];
    dawo.autoUpdate = lib.mkIf (config.twinbox.personalVm.fleetRepoUrl != null) {
      enable = true;
      options.repoUrl = config.twinbox.personalVm.fleetRepoUrl;
    };
    systemd.tmpfiles.rules = [ "d /run/twinbox 0700 root root -" ];
    systemd.services.twinbox-personal-enroll = {
      description = "Enroll or refresh the personal workspace";
      wantedBy = [ "multi-user.target" ];
      after = [
        "netbird.service"
        "systemd-tmpfiles-setup.service"
      ];
      path = [
        pkgs.netbird
        pkgs.systemd
        pkgs.git
      ];
      serviceConfig = {
        Type = "oneshot";
        UMask = "0077";
        StateDirectory = [ "twinbox" ];
        ExecStart = "${pkgs.python3}/bin/python3 ${./enroll.py}";
      };
    };
    proxmox.qemuConf = {
      name = "twinbox-dawo-template";
      cores = 4;
      memory = 8192;
    };
    proxmox.cloudInit.enable = false;
    virtualisation.diskSize = 32768;
  };
}
