{
  description = "Twinbox personal DAWO fleet";

  inputs = {
    # Lock this to the same reviewed Twinbox revision as the VM template.
    twinbox.url = "git+https://github.com/harrywesterman/Twinbox.git?dir=workplace/dawo";
    nixpkgs.follows = "twinbox/dawo/nixpkgs";
    sextant.follows = "twinbox/dawo/sextant";
  };

  outputs =
    {
      twinbox,
      nixpkgs,
      sextant,
      ...
    }:
    {
      nixosConfigurations = sextant.lib.generator.mkFleet {
        inherit nixpkgs;
        system = "x86_64-linux";
        catalogKeys = map (entry: entry.name) (builtins.fromJSON (builtins.readFile ./catalog.json));
        fleet = builtins.fromJSON (builtins.readFile ./fleet.json);
        coreModules = [ ];
        hardwareProfiles.vm = {
          imports = [ twinbox.nixosModules.fleet ];
          twinbox.workplace = {
            portalUrl = "https://portal.example.org";
            nextcloudUrl = "https://nextcloud.example.org";
          };
        };
        specialArgsFor = _: { inputs = twinbox.inputs.dawo.inputs; };
      };
    };
}
