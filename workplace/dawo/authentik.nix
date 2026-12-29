{
  config,
  lib,
  ...
}:
let
  cfg = config.twinbox.workplace.authentik;
in
{
  options.twinbox.workplace.authentik = {
    enable = lib.mkEnableOption "GNOME sign-in with the Twinbox Authentik LDAP outpost";
    uri = lib.mkOption {
      type = lib.types.strMatching "ldaps://[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?";
      description = "LDAPS endpoint reachable before desktop sign-in.";
    };
    baseDN = lib.mkOption {
      type = lib.types.strMatching "([dD][cC]=[A-Za-z0-9-]+)(,[dD][cC]=[A-Za-z0-9-]+)*";
      description = "Base DN of the Authentik workplace LDAP provider.";
    };
    bindDN = lib.mkOption {
      type = lib.types.nonEmptyStr;
      description = "DN of the dedicated Authentik LDAP directory search account.";
    };
    bindPasswordFile = lib.mkOption {
      type = lib.types.addCheck (lib.types.strMatching "/(run|var/lib)/[A-Za-z0-9._/-]+") (
        value: !(builtins.elem ".." (lib.splitString "/" value))
      );
      default = "/run/secrets/twinbox-ldap-bind";
      description = "Root-protected environment file provisioned on the device containing LDAP_BIND_PW.";
    };
    tlsCaCertFile = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = "Public LDAP CA certificate, or null to use system trust.";
    };
  };

  config = lib.mkIf cfg.enable {
    dawo.identity = {
      enable = true;
      domain = "twinbox";
      ldapUri = cfg.uri;
      searchBase = cfg.baseDN;
      userSearchBase = "ou=users,${cfg.baseDN}";
      # Authentik also exposes per-user primary groups under ou=virtual-groups.
      groupSearchBase = cfg.baseDN;
      schema = "rfc2307bis";
      inherit (cfg) bindDN bindPasswordFile tlsCaCertFile;
      cacheCredentials = true;
      offlineLoginDays = 3;
    };

    services.sssd.settings."domain/twinbox" = {
      ldap_user_name = "cn";
      ldap_user_object_class = "user";
      ldap_group_name = "cn";
      ldap_group_object_class = "group";
      access_provider = "ldap";
      ldap_access_order = "filter";
      ldap_access_filter = "(&(ak-active=true)(memberOf=cn=dawo-workplace-users,ou=groups,${cfg.baseDN}))";
    };

    # SSSD's strict account rule treats an unavailable SSSD daemon as an
    # account denial, which would also block local recovery accounts when the
    # bind secret is missing. Keep denying directory users, but let pam_unix
    # decide for local users when SSSD cannot be reached.
    security.pam.services = lib.genAttrs [ "login" "su" "sudo" "polkit-1" ] (_: {
      rules.account.sss.control = lib.mkForce (
        "[success=ok user_unknown=ignore authinfo_unavail=ignore default=bad]"
      );
    });
  };
}
