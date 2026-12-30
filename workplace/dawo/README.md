# Twinbox DAWO workplace pilot

For personal Proxmox VMs, follow the [VM pilot guide](VM-PILOT.md).
The personal VM uses Portal and NetBird identity without an LDAP login.

The GNOME profile uses the locked DAWO Core configuration. It includes Nextcloud Desktop for file sync and the official Nextcloud Office Desktop editor for Linux. Authentik can provide Linux sign-in over LDAPS. Sextant can adopt laptops for fleet updates through a separate fleet repository.

## Start the VM

On an x86-64 Linux builder with Nix and flakes enabled, run these commands from the Twinbox checkout.

```bash
nix flake check path:./workplace/dawo
nix build path:./workplace/dawo#vm
./result/bin/run-twinbox-dawo-vm-vm
```

Use the DAWO QEMU bootstrap account described in the [upstream VM guide](https://codeberg.org/DAWO/DAWO-Core/src/branch/main/docs/qemu-vm.md) only in this isolated test VM. Start Nextcloud Office from GNOME and save, close and reopen synthetic ODT, DOCX, ODS and ODP files without a network connection; confirm that text and formatting survive. The runner creates `twinbox-dawo-vm.qcow2` in the current directory on the first start and reuses it on later starts, preserving the home directory, documents and desktop settings. Delete that image or set `NIX_DISK_IMAGE` to another path for a fresh VM. Set `SHARED_DIR` to keep a host folder mounted at `/tmp/shared` for moving synthetic test files in and out of the VM. KVM needs nested virtualization when the runner itself runs in a VM. The VM profile can also be extended with site settings as shown below. NixOS manages the editor and sync-client versions through the locked configuration.

## Configure Authentik in the pilot cluster

1. In Authentik create a dedicated LDAP application and provider. Use the `dawo-workplace-users` group for pilot members and an application policy that admits this group and the dedicated LDAP search account. Give the search account the **Search full LDAP directory** permission and an app password. Keep the LDAP account unprivileged elsewhere. Use **Direct bind** and a dedicated password bind flow that supports standard passwords for employees and app passwords for the search account. Use the existing web login and MFA policy for Portal, Nextcloud and Sextant.
2. Select a certificate for the pilot LDAPS hostname in the provider and create an LDAP outpost without automatic Kubernetes integration. Store the outpost token and the trusted Authentik HTTPS origin under `AUTHENTIK_TOKEN` and `AUTHENTIK_HOST` in OpenBao at `twinbox/global/dawo-ldap-outpost`. This token and the LDAP search app password are separate credentials.
3. Sync `workplace/dawo/authentik-outpost` as a separate Argo CD application targeting namespace `authentik`. This base renders a ClusterIP service. Add your site's private TCP load balancer or TCP passthrough route for port 636 to that service and verify the certificate from the pilot LAN. The endpoint must be reachable before a user signs in. Keep plain LDAP and the directory endpoint off the public Internet.
4. Put the search app password on each enrolled device through the site's secret provisioning. SSSD reads a root-owned, mode-0600 environment file with the key `LDAP_BIND_PW`. Use `/run/secrets/twinbox-ldap-bind` with a secret provisioner that recreates it on every boot, or set `bindPasswordFile` to a root-protected file under `/var/lib` on the encrypted laptop. Supply `tlsCaCertFile` when the endpoint uses a private CA. Web logins use regular Authentik accounts with MFA. Desktop sign-in uses the separate LDAP password flow.

[Authentik LDAP provider](https://docs.goauthentik.io/add-secure-apps/providers/ldap/create-ldap-provider/) · [SSSD integration](https://integrations.goauthentik.io/infrastructure/sssd/)

## Add site settings

Use a private site flake with Twinbox's `workplace/dawo` as an input. Commit the site's lock file. Configure a real host name, hardware and disk identifier for a laptop, and deliver secrets outside the flake. This example shows the site's `outputs` plus a settings module shared by both profiles.

```nix
outputs = { twinbox, ... }:
  let
    site = {
      twinbox.workplace = {
        portalUrl = "https://portal.example.org";
        nextcloudUrl = "https://nextcloud.example.org";
        authentik = {
          enable = true;
          uri = "ldaps://workplace-ldap.example.org";
          baseDN = "dc=example,dc=org";
          bindDN = "cn=dawo-search,ou=users,dc=example,dc=org";
        };
      };
    };
  in {
    nixosConfigurations.pilot-vm = twinbox.nixosConfigurations.twinbox-dawo-vm.extendModules {
      modules = [ site ];
    };
    nixosConfigurations.pilot-laptop = twinbox.inputs.dawo.inputs.nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        twinbox.nixosModules.laptop
        site
        {
          networking.hostName = "pilot-laptop";
          twinbox.workplace.installDisk = "/dev/disk/by-id/replace-with-pilot-disk";
          users.users.workplace-recovery = {
            isNormalUser = true;
            extraGroups = [ "wheel" ];
            hashedPasswordFile = "/var/lib/twinbox/recovery-password-hash";
          };
        }
      ];
    };
  };
```

Set the `twinbox` input to a reviewed Twinbox Git revision with `dir=workplace/dawo` and commit the resulting site `flake.lock` in the private site configuration. The same settings module is imported by both the test-VM and laptop profiles; only host-specific values such as `networking.hostName`, `installDisk` and the laptop's `sextantUrl` differ. The supported site inputs are:

| Input | Source | Required when | Validation | Owner |
|---|---|---|---|---|
| `twinbox.workplace.portalUrl` | Site settings module | Optional; enables the Portal launcher | `null` or `https://host[:port]` with optional trailing `/` | Site operator |
| `twinbox.workplace.nextcloudUrl` | Site settings module | Optional; enables the Nextcloud Files launcher | `null` or `https://host[:port]` with optional trailing `/` | Site operator |
| `twinbox.workplace.authentik.enable` | Site settings module | `true` for central LDAP sign-in; default `false` | Boolean | Site operator |
| `twinbox.workplace.authentik.uri` | Site settings module | When `authentik.enable` is `true` | `ldaps://host[:port]`, no path; plain `ldap://` is rejected | Site operator |
| `twinbox.workplace.authentik.baseDN` | Site settings module | When `authentik.enable` is `true` | Comma-separated `dc=...` components, case-insensitive `dc` | Site operator |
| `twinbox.workplace.authentik.bindDN` | Site settings module | When `authentik.enable` is `true` | Non-empty search-account DN | Site operator |
| `twinbox.workplace.authentik.bindPasswordFile` | Site settings module / device provisioner | When `authentik.enable` is `true`; defaults to `/run/secrets/twinbox-ldap-bind` | Absolute path under `/run/` or `/var/lib/`, no `..` components; file is read at runtime | Device provisioner |
| `twinbox.workplace.authentik.tlsCaCertFile` | Site settings module | Optional; required for a private CA | `null` (system trust) or an existing public CA certificate path | Site operator |
| `twinbox.workplace.sextantUrl` | Site settings module | Optional; required for laptop adoption | `null` or `https://host[:port]`, no path | Site operator |
| `twinbox.workplace.installDisk` | Laptop profile settings | Laptop installation and updates | `/dev/disk/by-id/...` persistent disk identifier | Device operator |
| `networking.hostName` | Profile settings module | Both concrete profiles | NixOS host name, non-empty; unique per device | Site operator |

The laptop module uses DAWO's encrypted single-disk layout. Verify the disk ID and local recovery account before using DAWO's installer on a dedicated pilot laptop. If you add a generated hardware module, let the DAWO disko layout own the filesystem definitions. Use networking that connects before GDM sign-in for the first LDAP login. [DAWO deployment and disk setup](https://codeberg.org/DAWO/DAWO-Core/src/branch/main/docs/deploy.md)

### Provisioning before first login

- **Network and DNS.** Deliver a NetworkManager profile (or equivalent site network configuration) that connects and configures DNS before the graphical login. The identity module keeps GDM waiting for up to 20 seconds until the LDAPS endpoint answers, then opens the login screen even when the directory is unreachable. A first online login still needs the directory and DNS; a cold boot must be tested without any manual network steps.
- **Time.** DAWO Core enables chrony and NTP before login; the site may override `services.chrony.servers`. Verify the clock is synchronized over NTP as part of the cold-boot check because certificate and LDAP validation depend on it.
- **CA trust.** `tlsCaCertFile` is a public certificate that belongs in the private site flake; Nix copies it to `/etc/dawo/ldap-ca.pem` and SSSD uses it. Use `null` only when the directory certificate chains to the system trust store.
- **LDAP search password.** Keep `LDAP_BIND_PW=<password>` out of Git, the site flake and the Nix store. Store it only as a root-owned mode-0600 file on the LUKS-encrypted disk, for example `/var/lib/twinbox/ldap-bind.env`, and point `bindPasswordFile` there. NixOS substitutes the environment file into the root-owned mode-0600 runtime `/var/lib/sssd/sssd.conf` when SSSD starts, so keep the disk encrypted and root access restricted. If `bindPasswordFile` is under `/run`, that path is tmpfs and is empty on every boot: recreate the directory and file with root-only permissions before SSSD starts. For example, a site module can add `"d /run/secrets 0700 root root -"` and `"C /run/secrets/twinbox-ldap-bind 0600 root root - /var/lib/twinbox/ldap-bind.env"` to `systemd.tmpfiles.rules`, with the persistent source kept only on encrypted storage. Verify after reboot that the file is present with the expected owner and mode before entering a password.
- **Missing secret and local recovery.** If the secret file is missing, SSSD fails to start and directory sign-in is refused without falling back to local verification. Local recovery accounts remain usable through `login`, `gdm-password`, `su`, `sudo` and `polkit-1`; a local recovery account must still be provisioned and tested before relying on a device.
- **Cold-boot checklist.** Reboot without manual steps, then confirm network and DNS, synchronized time, `/etc/dawo/ldap-ca.pem` when configured, the root-only secret file at `bindPasswordFile`, and that GDM accepts an allowed directory user. A `/run` secret must be recreated on every boot.

## Enable Sextant

1. Create a dedicated fleet Git repository and Authentik OIDC provider. Set the redirect URI to `https://<sextant-host>/callback`. Include group names in the `groups` claim of the `profile` scope mapping. Assign administrators to `dawo-fleet-admins`. Readers can use `dawo-fleet-viewers`. Configure the real console hostname, OIDC issuer, client ID and fleet repository URL in `sextant/application.example.yaml` before adding the Application to the pilot Argo CD configuration. Provide a TLS certificate for the host under `sextant-tls` in the Sextant namespace, or configure the site's cert-manager issuer through the chart values.
2. In OpenBao at `twinbox/global/dawo-sextant` set `SEXTANT_API_TOKEN`, `SEXTANT_CHECKIN_TOKEN`, `SEXTANT_SESSION_KEY`, `SEXTANT_OIDC_CLIENT_SECRET` and a base64-encoded **32-byte** `SEXTANT_SECRET_KEY`. Store the `netrc` write credential scoped to this fleet repository at `twinbox/global/dawo-sextant-fleet-git`. The chart uses Twinbox's CloudNativePG and Longhorn and requires an x86-64 Kubernetes node. Keep the remote validation gate active. Configure and test the database backup before enrolling devices whose only LUKS recovery key would be escrowed in Sextant.
3. Begin with the upstream starter fleet. Add `twinbox.nixosModules.default` and the site settings to the fleet's common modules, including the Authentik configuration, runtime secret provisioning and recovery account. Keep the matching DAWO encrypted layout and hardware mapping in the fleet for adoption. The `laptop` module is for initial standalone installation. The fleet uses Sextant's device module and its own disk and update configuration. Evaluate the fleet host with the gate before enrolling a real pilot laptop.
4. Set `twinbox.workplace.sextantUrl` to the pilot console URL on the standalone laptop. Use **Connect to Sextant** with an administrator and a one-time adoption code from the console. After the new generation is staged, restart. Confirm the laptop checks in, retains the same LUKS layout and home data, and can authenticate and edit documents. Then promote a reviewed harmless change in the pilot fleet and confirm that the laptop picks up its revision. An adoption or build failure should leave the running generation usable.

[DAWO Sextant](https://codeberg.org/DAWO/DAWO-Sextant) · [Adoption design and fleet requirements](https://codeberg.org/DAWO/DAWO-Sextant/src/commit/4e91a08e246cc305d01e370c8a45f7e8930f604c/docs/design/0022-adopt-a-dawo-laptop.md)

## Pilot acceptance

- Confirm online GDM login with an allowed Authentik user, creation of a private home directory, rejection of a user outside the group, and recovery login. Reboot without network and test a previously signed-in account. Verify expiry three days after the last successful online sign-in and denial after reconnecting when an account is disabled.
- Connect the sync client through the Nextcloud browser login flow. Select just the pilot folder for sync. Open ODT and DOCX in Nextcloud Office Desktop, edit on the local copy offline, and check the change reaches Nextcloud on reconnection. Make competing changes while disconnected and confirm both versions are available after the client reports a conflict. Test connected editing in the official editor with another user in the browser.
- Test keyboard and screen-reader access to the core workflow, laptop recovery and rollback, and removal of Nextcloud sessions and per-client credentials when access ends. Record how to recover and remove local document copies. Use fictitious accounts and files and record open BIO2 and accessibility points for the target organisation.
