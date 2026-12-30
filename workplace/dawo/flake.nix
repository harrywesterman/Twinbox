{
  description = "Twinbox workplace on DAWO Core";

  inputs.dawo.url = "git+https://codeberg.org/DAWO/DAWO-Core?rev=aba3184760bf428cbeb83e6bfa006889f957d564";

  outputs =
    { self, dawo }:
    let
      system = "x86_64-linux";
      pkgs = dawo.inputs.nixpkgs.legacyPackages.${system};
      lib = pkgs.lib;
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
      baseline =
        let
          standard = vm.config.twinbox.workplace;
          standardConfig = vm.config;
          packageNames = map (pkg: pkg.name or "") standardConfig.environment.systemPackages;
        in
        assert standard.portalUrl == null;
        assert standard.nextcloudUrl == null;
        assert !standard.authentik.enable;
        assert !standardConfig.dawo.identity.enable;
        assert !(standardConfig.programs.firefox.policies ? Homepage);
        assert standardConfig.services.sssd.settings == { };
        assert !(standardConfig.environment.etc ? "dawo/ldap-ca.pem");
        assert !(standardConfig.systemd.services ? dawo-wait-for-identity-provider);
        assert lib.all (
          name: !(lib.hasPrefix "twinbox-portal" name) && !(lib.hasPrefix "twinbox-nextcloud-files" name)
        ) packageNames;
        pkgs.runCommand "twinbox-dawo-baseline-check" { } ''
          touch "$out"
        '';
      desktop =
        let
          desktopId = office.desktopId;
          defaultApplications = vm.config.xdg.mime.defaultApplications;
          expectedMimes = [
            "application/vnd.oasis.opendocument.text"
            "application/vnd.oasis.opendocument.spreadsheet"
            "application/vnd.oasis.opendocument.presentation"
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          ];
        in
        assert lib.all (mime: defaultApplications.${mime} == desktopId) expectedMimes;
        pkgs.runCommand "twinbox-dawo-desktop-check" { } ''
          test -x ${office}/bin/nextcloud-office
          test -f ${office}/share/applications/${desktopId}
          grep -Eq '^Exec=[^ ]*/bin/nextcloud-office( |$)' ${office}/share/applications/${desktopId}
          exec_path=$(sed -n 's/^Exec=\([^ ]*\).*/\1/p' ${office}/share/applications/${desktopId} | head -n 1)
          test -x "$exec_path"
          for mime in ${lib.concatStringsSep " " expectedMimes}; do
            grep -Fq "$mime;" ${office}/share/applications/${desktopId}
          done
          touch "$out"
        '';
      rejects =
        config:
        !(builtins.tryEval (
          builtins.seq (builtins.deepSeq config.config.twinbox.workplace true) (
            builtins.seq config.config.system.build.toplevel.drvPath true
          )
        )).success;
      badLdap = identityExample.extendModules {
        modules = [
          {
            twinbox.workplace.authentik.uri = "ldap://ldap.example.org";
          }
        ];
      };
      badBindPasswordFile = identityExample.extendModules {
        modules = [
          {
            twinbox.workplace.authentik.bindPasswordFile = "/run/../etc/passwd";
          }
        ];
      };
      badBindPasswordFileLocation = identityExample.extendModules {
        modules = [
          {
            twinbox.workplace.authentik.bindPasswordFile = "/tmp/ldap-bind.env";
          }
        ];
      };
      badBaseDN = identityExample.extendModules {
        modules = [
          {
            twinbox.workplace.authentik.baseDN = "example";
          }
        ];
      };
      badBindDN = identityExample.extendModules {
        modules = [
          {
            twinbox.workplace.authentik.bindDN = "";
          }
        ];
      };
      badPortalUrl = laptopExample.extendModules {
        modules = [
          {
            twinbox.workplace.portalUrl = "http://portal.example.org";
          }
        ];
      };
      badNextcloudUrl = laptopExample.extendModules {
        modules = [
          {
            twinbox.workplace.nextcloudUrl = "ftp://nextcloud.example.org";
          }
        ];
      };
      badInstallDisk = laptopExample.extendModules {
        modules = [
          {
            twinbox.workplace.installDisk = "/dev/sda";
          }
        ];
      };
      badSextantUrl = laptopExample.extendModules {
        modules = [
          {
            twinbox.workplace.sextantUrl = "http://sextant.example.org";
          }
        ];
      };
      invalidInputsRejected =
        assert rejects badLdap;
        assert rejects badBindPasswordFile;
        assert rejects badBindPasswordFileLocation;
        assert rejects badBaseDN;
        assert rejects badBindDN;
        assert rejects badPortalUrl;
        assert rejects badNextcloudUrl;
        assert rejects badInstallDisk;
        assert rejects badSextantUrl;
        pkgs.runCommand "twinbox-dawo-invalid-input-check" { } ''
          touch "$out"
        '';
    in
    {
      nixosConfigurations.twinbox-dawo-vm = vm;
      nixosConfigurations.personal = vm.extendModules { modules = [ self.nixosModules.personal ]; };
      nixosConfigurations.appliance = dawo.inputs.nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [ (import ./appliance.nix { inherit dawo workplace; }) ];
      };
      nixosConfigurations.fleetExample =
        (dawo.inputs.sextant.lib.generator.mkFleet {
          nixpkgs = dawo.inputs.nixpkgs;
          inherit system;
          coreModules = [ ];
          hardwareProfiles.vm = self.nixosModules.fleet;
          specialArgsFor = _: { inputs = dawo.inputs; };
          fleet = {
            version = 3;
            console.url = "https://sextant.example.org";
            devices.twinbox-dawo-example = {
              hardware = "vm";
              class = "desktop";
              groups = [ ];
            };
          };
        }).twinbox-dawo-example;
      nixosModules.personal = import ./personal.nix;
      nixosModules.appliance = import ./appliance.nix { inherit dawo workplace; };
      nixosModules.fleet = import ./fleet.nix { inherit dawo workplace; };
      nixosModules.default = workplace;
      nixosModules.laptop = import ./laptop.nix { inherit dawo workplace; };

      packages.${system} = {
        proxmox = import ./proxmox-image.nix {
          inherit pkgs lib;
          inherit (self.nixosConfigurations.appliance) config;
          nixpkgs = dawo.inputs.nixpkgs;
        };
        personal = self.nixosConfigurations.personal.config.system.build.vm;
        tailremote = import ./tailremote.nix { inherit pkgs; };
        nextcloud-office = office;
        vm = vm.config.system.build.vm;
      };

      checks.${system} = {
        fleet =
          let
            config = self.nixosConfigurations.fleetExample.config;
          in
          assert config.sextant.deviceTag == "twinbox-dawo-example";
          assert config.services.sextant-agent.enable;
          assert !config.services.comin.enable;
          assert config.systemd.timers.twinbox-fleet-update.timerConfig.OnBootSec == "30min";
          assert
            config.systemd.services.twinbox-fleet-update.unitConfig.ConditionPathExists
            == "/var/lib/twinbox/fleet/fleet.json";
          assert !config.dawo.identity.enable;
          assert !config.sextant.disk.defaultLayout;
          assert builtins.isString config.system.build.toplevel.drvPath;
          pkgs.runCommand "twinbox-dawo-fleet-check" { } ''
            touch "$out"
          '';
        personal =
          let
            config = self.nixosConfigurations.personal.config;
          in
          assert !config.dawo.bootstrapUser.enable;
          assert !config.dawo.identity.enable;
          assert config.services.displayManager.autoLogin.user == "workplace";
          assert config.services.displayManager.autoLogin.enable;
          assert config.users.users.workplace.hashedPassword == "!";
          assert !config.services.openssh.enable;
          assert config.systemd.user.services ? "app-org.twinbox.TailRemote";
          assert config.dawo.desktop.plasma.enable;
          assert !config.dawo.desktop.gnome.enable;
          pkgs.runCommand "twinbox-dawo-personal-check" { } ''
            touch "$out"
          '';
        inherit (self.packages.${system}) nextcloud-office vm;
        inherit baseline desktop invalidInputsRejected;
        laptop =
          let
            config = laptopExample.config;
          in
          assert !config.dawo.bootstrapUser.enable;
          assert config.dawo.sextant.enable;
          assert config.services.sextant-agent.enable;
          assert config.programs.firefox.policies.Homepage.URL == "https://portal.example.org";
          assert config.programs.firefox.policies.Homepage.StartPage == "homepage";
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
          assert config.dawo.identity.waitForProvider;
          assert config.systemd.services ? dawo-wait-for-identity-provider;
          assert config.dawo.identity.bindPasswordFile == "/run/secrets/twinbox-ldap-bind";
          assert dawo.inputs.nixpkgs.lib.hasInfix "auth substack login" pam.gdm-password.text;
          assert pam.login.makeHomeDir;
          assert pam.login.rules.auth.sss.enable;
          assert pam.login.rules.account.sss.enable;
          assert pam.login.sssdStrictAccess;
          assert lib.all
            (
              service:
              let
                control = pam.${service}.rules.account.sss.control;
              in
              lib.hasInfix "authinfo_unavail=ignore" control && lib.hasInfix "default=bad" control
            )
            [
              "login"
              "su"
              "sudo"
              "polkit-1"
            ];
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
