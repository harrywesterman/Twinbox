{
  description = "Twinbox GNOME workplace on DAWO Core";

  inputs.dawo.url = "git+https://codeberg.org/DAWO/DAWO-Core?rev=aba3184760bf428cbeb83e6bfa006889f957d564";

  outputs =
    { self, dawo }:
    let
      system = "x86_64-linux";
      pkgs = dawo.inputs.nixpkgs.legacyPackages.${system};
      office = pkgs.callPackage ./nextcloud-office.nix { };
      workplace = import ./workplace.nix;
      vm = dawo.nixosConfigurations.dawo-qemu.extendModules {
        modules = [
          workplace
          (
            { lib, ... }:
            {
              networking.hostName = lib.mkForce "twinbox-dawo-vm";
              virtualisation.diskSize = 32768;
            }
          )
        ];
      };
      identityExample = vm.extendModules {
        modules = [
          {
            twinbox.workplace.authentik = {
              enable = true;
              uri = "ldaps://ldap.example.org";
              baseDN = "dc=example,dc=org";
              bindDN = "cn=pilot-search,ou=users,dc=example,dc=org";
            };
          }
        ];
      };
      laptopExample = dawo.inputs.nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [
          self.nixosModules.laptop
          {
            networking.hostName = "twinbox-dawo-test-laptop";
            twinbox.workplace = {
              installDisk = "/dev/disk/by-id/pilot-test-disk";
              portalUrl = "https://portal.example.org";
              nextcloudUrl = "https://nextcloud.example.org";
              sextantUrl = "https://sextant.example.org";
            };
          }
        ];
      };
    in
    {
      nixosConfigurations.twinbox-dawo-vm = vm;
      nixosModules.default = workplace;
      nixosModules.laptop = import ./laptop.nix { inherit dawo workplace; };

      packages.${system} = {
        nextcloud-office = office;
        vm = vm.config.system.build.vm;
      };

      checks.${system} = {
        inherit (self.packages.${system}) nextcloud-office vm;
        laptop =
          let
            config = laptopExample.config;
          in
          assert !config.dawo.bootstrapUser.enable;
          assert config.dawo.sextant.enable;
          assert config.services.sextant-agent.enable;
          assert config.disko.devices.disk.main.device == "/dev/disk/by-id/pilot-test-disk";
          assert builtins.isString config.system.build.toplevel.drvPath;
          pkgs.runCommand "twinbox-dawo-laptop-module-check" { } ''
            touch "$out"
          '';
        authentik =
          let
            config = identityExample.config;
            pam = config.security.pam.services;
            settings = config.services.sssd.settings;
            directory = settings."domain/twinbox";
          in
          assert config.services.displayManager.gdm.enable;
          assert dawo.inputs.nixpkgs.lib.hasInfix "auth substack login" pam.gdm-password.text;
          assert pam.login.makeHomeDir;
          assert pam.login.rules.auth.sss.enable;
          assert pam.login.rules.account.sss.enable;
          assert pam.login.sssdStrictAccess;
          assert directory.cache_credentials;
          assert settings.pam.offline_credentials_expiration == 3;
          assert directory.ldap_tls_reqcert == "demand";
          assert directory.ldap_default_authtok == "$LDAP_BIND_PW";
          assert
            directory.ldap_access_filter
            == "(&(ak-active=true)(memberOf=cn=dawo-workplace-users,ou=groups,dc=example,dc=org))";
          assert directory.ldap_user_object_class == "user";
          assert directory.ldap_user_name == "cn";
          assert directory.ldap_group_object_class == "group";
          config.system.build.toplevel;
      };

      formatter.${system} = pkgs.nixfmt;
    };
}
