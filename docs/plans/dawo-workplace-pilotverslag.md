# DAWO werkplekpilot — pilotverslag

Dit verslag bevat geen wachtwoorden, tokens of andere vertrouwelijke gegevens.

## Uitgangssituatie

- Branch: `feature/dawo-workplace`, HEAD `a9bb8b866e73b79aa83aed89a9a78667b05f0032`.
- De Mac is alleen gebruikt voor bronbeheer en bestaande tests; er is niets op de Mac geïnstalleerd.
- Proxmox-cluster `Poelbos`: VM `200` (`dawo-builder`) op node `pve5`, Ubuntu 24.04, x86-64, 8 vCPU, 12 GiB RAM, 150 GB schijf, geneste virtualisatie en `/dev/kvm` beschikbaar. Nix 2.36.1 met flakes staat in de VM. De repository staat in `~/Twinbox` op dezelfde branch en commit.
- Twinbox-cluster: ontbreekt. Daardoor blijven live controles in taak 4–6 (Authentik, SSSD, Nextcloud, Sextant) en live wizardacceptatie in taak 9–11 open tot een testcluster of testomgeving beschikbaar is. Taken 0–3 en 7 kunnen zonder Twinbox-cluster worden uitgevoerd.

## Taak 0 — uitgangssituatie

- `python3 -m pytest -q tests/test_dawo_workplace.py` op de Mac: 3 passed.
- Aanwezig: git-checkout, Python/pytest, Node/npm/make, Proxmox-ruimte.
- Ontbrekend: Twinbox-cluster, testaccounts, Nix/QEMU op de Mac (bewust niet geïnstalleerd).
- Status: afgerond. De benodigde Linux-builder is inmiddels aangemaakt.

## Taak 1 — reproduceerbare Nix-build

Omgeving: VM `dawo-builder` (x86-64 Linux), HEAD `a9bb8b86` plus lokale, nog niet gecommitte wijzigingen in de werkboom.

Gewijzigde bestanden:

- `workplace/dawo/nextcloud-office.nix`: gedeelde `desktopId` op de office-package.
- `workplace/dawo/workplace.nix`: MIME-standaard gebruikt `office.desktopId`.
- `workplace/dawo/flake.nix`: controles `baseline`, `desktop` en `invalidInputsRejected` toegevoegd.

Uitgevoerde controles en uitslag:

- `nix fmt -- --check *.nix`: geslaagd.
- `nix flake check --no-update-lock-file --print-build-logs`: geslaagd (inclusief nieuwe controles).
- `nix build --no-update-lock-file .#nextcloud-office --no-link`: geslaagd, pad `/nix/store/q8larpz9m4zs6sph25wd3chdnffv7hwz-nextcloud-office-9.3.8`.
- `nix build --no-update-lock-file .#vm`: geslaagd, runner `/nix/store/1zhx9803na6p1xibjc80fyknivccc8ij-nixos-vm`; `result/bin/run-twinbox-dawo-vm-vm` aanwezig.
- `git diff --exit-code -- workplace/dawo/flake.lock`: geslaagd, lockfile ongewijzigd.
- Architectuur: `x86_64`, kernel `6.8.0-147-generic` op de builder.

Status: afgerond. Wijzigingen zijn lokaal getest maar nog niet gecommit of gepusht.

## Taak 2 — desktop in QEMU

Uitgevoerd op de builder met de gebouwde `#vm`-runner, KVM, `-display none`, VNC en QEMU monitor. De virtuele schijf stond op een apart pad; testbestanden stonden via `SHARED_DIR` in `/tmp/shared`.

Waargenomen:

- Eerste boot vanaf een lege schijf: GDM-login verschijnt met de DAWO-account; inloggen met het QEMU-bootstrapaccount werkt en GNOME start (inclusief eerste-start-rondleiding).
- Toetsenbordlayout: `us` volgens de NixOS-configuratie; tekstinvoer werkte in de sessie.
- Firefox start en toont het nieuwe-tabblad.
- Nextcloud-syncclient start en toont het aanmeldscherm.
- Nextcloud Office opent synthetische `test.odt` en `test.docx` en toont tekst en vet-opmaak.
- Netwerk van de VM losgekoppeld via QEMU (`set_link ... off`). `test.odt` en `test.docx` offline bewerkt, opgeslagen, de editor volledig gesloten en opnieuw geopend. Tekst en vet-opmaak bleven behouden; de bestanden op de gedeelde map bevatten de nieuwe tekst.
- `test.ods` en `test.odp` openen in Nextcloud Office (spreadsheet en presentatie); de MIME-koppelingen in de NixOS-configuratie wijzen voor de Office-indelingen naar dezelfde desktop-ID.
- Tweede boot met dezelfde virtuele schijf: GDM en login werken opnieuw, de eerste-start-rondleiding is weg en de home/configuratie is behouden.
- Verschil verse/bewaarde VM gedocumenteerd in `workplace/dawo/README.md`: de runner maakt `twinbox-dawo-vm.qcow2` aan en hergebruikt die; verwijderen of `NIX_DISK_IMAGE` wijzigen geeft een verse VM; `SHARED_DIR` bepaalt de gedeelde map op `/tmp/shared`.

Status: functioneel live bewezen, maar nog niet afgevinkt omdat de acceptatie vraagt dat een tweede persoon de VM volgens de bijgewerkte README kan starten en de offline bestandsproef herhaalt. Wijzigingen zijn lokaal maar nog niet gecommit of gepusht.

## Taak 3 — sitegegevens scheiden

Besloten site-flake op de builder in `/home/harry/dawo-site` (buiten de Twinbox-repository):

- `flake.nix` en `flake.lock`; Twinbox-input gepind op `a9bb8b866e73b79aa83aed89a9a78667b05f0032` met `dir=workplace/dawo`, zoals vastgelegd in de site-lockfile.
- Gedeelde site-instellingen voor beide profielen: portal- en Nextcloud-URL, Authentik-instellingen (waaronder `bindPasswordFile = "/var/lib/twinbox/ldap-bind.env"` en een publieke CA via `tlsCaCertFile`), met per-profiel alleen `networking.hostName`, laptop-`sextantUrl` en `installDisk`.
- Beide profielen evalueren: `pilot-vm` en `pilot-laptop` leveren een geldige `system.build.toplevel.drvPath`.
- Geen geheim in de site-flake of afgeleide configuratie: alleen het runtime-pad naar het root-only secretbestand en de publieke CA staan in de configuratie; SSSD gebruikt `ldap_default_authtok = "$LDAP_BIND_PW"`.

Documentatie en tests:

- `workplace/dawo/README.md`: optietabel met bron, verplicht-wanneer, validatie en eigenaar voor `portalUrl`, `nextcloudUrl`, `authentik.enable/uri/baseDN/bindDN/bindPasswordFile/tlsCaCertFile`, `sextantUrl`, `installDisk` en `networking.hostName`; plus werkwijze voor netwerk/DNS, tijd, CA, LDAP-zoekwachtwoord en `/run`-secret bij koude start.
- `workplace/dawo/flake.nix`: baseline-controle bewijst dat de lege configuratie bruikbaar blijft en geen identity/SSSD-, CA- of voorbeeldhostlauncher activeert; negatieve evaluatietests wezen plain LDAP, ongeldige URL's (`portalUrl`, `nextcloudUrl`, `sextantUrl`), ongeldige `baseDN`/lege `bindDN`, onveilige paden (`..` en buiten `/run`/`/var/lib`) en ongeldige `installDisk` af; `authentik`-controle bewijst `waitForProvider` en het runtime-pad/default zonder wachtwoordwaarde.
- `nix fmt -- --check *.nix` en `nix flake check`: geslaagd na de wijzigingen.
- Koude start van het site-VM-profiel (`pilot-vm`) in QEMU: zonder bereikbare LDAP-host opent GDM na de wait-periode alsnog; de standaard QEMU-VM is eerder al meerdere keren koud gestart.

Open live controles: echte LDAP-login en het opnieuw aanleveren van een `/run`-secret op een geconfigureerde apparaatboot vereisen Authentik en een testcluster (taak 4); die zijn nog niet beschikbaar.

## Volgende concrete acties

1. Wijzigingen in `workplace/dawo/` en het pilotverslag beoordelen en committen op `feature/dawo-workplace` (en desgewenst pushen voor de CI-controle).
2. Een tweede persoon laten bevestigen dat de README-route naar een werkende VM en de offline bestandsproef leidt.
3. Voor taak 4–6 een Twinbox-testcluster of minimale testomgeving op Proxmox inrichten; daarna Authentik LDAP/SSSD, Nextcloud en Sextant testen, inclusief echte koude-start-login en `/run`-secretprovisionering.
