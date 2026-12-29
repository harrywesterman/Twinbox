# DAWO werkplekpilot — pilotverslag

Dit verslag bevat geen wachtwoorden, tokens of andere vertrouwelijke gegevens.

## Uitgangssituatie

- Branch: `feature/dawo-workplace`, HEAD `a9bb8b866e73b79aa83aed89a9a78667b05f0032`.
- De Mac is alleen gebruikt voor bronbeheer en bestaande tests; er is niets op de Mac geïnstalleerd.
- Proxmox-cluster `Poelbos`: VM `200` (`dawo-builder`) op node `pve5`, Ubuntu 24.04, x86-64, 8 vCPU, 12 GiB RAM, 150 GB schijf, geneste virtualisatie en `/dev/kvm` beschikbaar. Nix 2.36.1 met flakes staat in de VM. De repository staat in `~/Twinbox` op dezelfde branch en commit.
- Twinbox-cluster: bij aanvang van de pilot ontbrak een testcluster. Inmiddels is cluster `prd` beschikbaar; taak 4 is daarop live uitgevoerd. De overige live controles en wizardacceptatie volgen in latere taken.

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
- Geen geheim in de site-flake of afgeleide configuratie: alleen het runtime-pad naar het root-only secretbestand en de publieke CA staan in de configuratie. De Nix-configuratie bevat de plaatshouder `ldap_default_authtok = "$LDAP_BIND_PW"`; NixOS vult die bij het starten van SSSD via `envsubst` in de root-only `/var/lib/sssd/sssd.conf` (mode 0600).

Documentatie en tests:

- `workplace/dawo/README.md`: optietabel met bron, verplicht-wanneer, validatie en eigenaar voor `portalUrl`, `nextcloudUrl`, `authentik.enable/uri/baseDN/bindDN/bindPasswordFile/tlsCaCertFile`, `sextantUrl`, `installDisk` en `networking.hostName`; plus werkwijze voor netwerk/DNS, tijd, CA, LDAP-zoekwachtwoord en `/run`-secret bij koude start.
- `workplace/dawo/flake.nix`: baseline-controle bewijst dat de lege configuratie bruikbaar blijft en geen identity/SSSD-, CA- of voorbeeldhostlauncher activeert; negatieve evaluatietests wezen plain LDAP, ongeldige URL's (`portalUrl`, `nextcloudUrl`, `sextantUrl`), ongeldige `baseDN`/lege `bindDN`, onveilige paden (`..` en buiten `/run`/`/var/lib`) en ongeldige `installDisk` af; `authentik`-controle bewijst `waitForProvider` en het runtime-pad/default zonder wachtwoordwaarde.
- `nix fmt -- --check *.nix` en `nix flake check`: geslaagd na de wijzigingen.
- Koude start van het site-VM-profiel (`pilot-vm`) in QEMU: zonder bereikbare LDAP-host opent GDM na de wait-periode alsnog; de standaard QEMU-VM is eerder al meerdere keren koud gestart.

Open live controles: echte LDAP-login en het opnieuw aanleveren van een `/run`-secret op een geconfigureerde apparaatboot zijn uitgevoerd in taak 4.

## Taak 4 — Authentik en de volledige aanmeldketen

Live omgeving: Twinbox-cluster `prd`, branch `feature/dawo-workplace` bovenop `4cab5df5`, privé site-flake op de builder. De test-VM gebruikte `authentik.uri = "ldaps://workplace-ldap.twinbox.internal:30636"`, `baseDN = "dc=dawo,dc=pilot,dc=internal"`, `bindDN = "cn=dawo-search,ou=users,dc=dawo,dc=pilot,dc=internal"`, `bindPasswordFile = "/var/lib/twinbox/ldap-bind.env"` en een publieke eigen CA via `tlsCaCertFile`; `workplace-ldap.twinbox.internal` was via een private testhost-entry naar de cluster-worker resolved. De zoekwachtwoord- en outposttokens zijn niet in Git of de site-flake terechtgekomen.

### Authentik-inrichting

- LDAP-provider `dawo-ldap` met Direct bind en Direct search, base DN `dc=dawo,dc=pilot,dc=internal`, certificaat `dawo-ldap-pilot` voor `workplace-ldap.twinbox.internal`, en bindflow `dawo-ldap-bind` (identification -> password -> user login; password-backends Inbuilt en Token voor gewone wachtwoorden en app-wachtwoorden). De bestaande web-login/MFA-policy is niet gewijzigd; de desktop gebruikt deze aparte LDAP-wachtwoordcontrole.
- Bijbehorende applicatie `dawo-ldap` met policybindings voor groep `dawo-workplace-users` en serviceaccount `dawo-search`. `dawo-search` is een serviceaccount met alleen de rol `dawo-ldap-search` en de objectpermissie `search_full_directory` op deze provider; het app-wachtwoord van dit account staat gescheiden van het outposttoken.
- Testaccounts: `dawo-allowed` (lid van de groep), `dawo-denied` (geldig account, geen groepslid) en `dawo-revoked` (lid van de groep, tijdens de intrekkingsproef gedeactiveerd).
- Waargenomen LDAP-weergave: users onder `cn=<username>,ou=users,<base DN>` met onder meer `cn`, `uid` (een Authentik-hash, niet de loginnaam), `uidNumber` (2000 + user-pk), `gidNumber` gelijk aan de virtuele primaire groep, `homeDirectory`, `mail`, `memberOf` en `ak-active: TRUE`; groepen onder `cn=<groep>,ou=groups,<base DN>`; virtuele privégroepen onder `ou=virtual-groups`. Groep `dawo-workplace-users` kreeg `gidNumber` 16599; `dawo-allowed` kreeg UID/GID 2035 en `memberOf` voor de groep. SSSD gebruikt daarom `ldap_user_name = "cn"`, `ldap_user_object_class = "user"`, `ldap_group_object_class = "group"` en `ldap_schema = rfc2307bis`.
- Zoekaccount kon de volledige directory doorzoeken; binden als `dawo-allowed` met het juiste wachtwoord werkte; `dawo-denied` kreeg bij binden `Insufficient access (50)` door de applicatiepolicy; een verkeerd wachtwoord gaf `Invalid credentials (49)`. De kale `uid`-hash werd niet als loginnaam gebruikt.

### Outpost, secret en private route

- Kustomize-rendering van `workplace/dawo/authentik-outpost` gecontroleerd: ServiceAccount `twinbox-dawo-ldap`, Deployment `twinbox-dawo-ldap` met `automountServiceAccountToken: false`, Service als ClusterIP met uitsluitend LDAPS-poort 636 naar containerpoort 6636, en ExternalSecret `twinbox-dawo-ldap`.
- Outposttoken en `AUTHENTIK_HOST` staan in OpenBao onder `twinbox/global/dawo-ldap-outpost`; de ExternalSecret was `Ready`. De aparte Argo CD-app `dawo-ldap-outpost` (bronrevisie `4cab5df5`) was `Synced`/`Healthy`; de outpost-pod was 1/1 `Running` en luisterde op TLS-poort 6636. De eerste opstartfout (`no ldap provider defined`) kwam doordat de LDAP-provider nog geen applicatie had; na aanmaken van applicatie en policybindings startte de outpost correct.
- Voor de pilot is naast de vaste ClusterIP-service een aparte private NodePort-service `twinbox-dawo-ldap-private` (poort 636, NodePort 30636) in namespace `authentik` gezet. Die is alleen op het private Proxmox-netwerk bereikbaar; er is geen publieke ingress of LDAP-publicatie. De basismanifests blijven ClusterIP; een echte site gebruikt een private TCP-loadbalancer of passthrough-route.
- TLS vanaf de builder en de werkplek-VM met de eigen CA gaf `Verification: OK`, CN/SAN `workplace-ldap.twinbox.internal` (met privé-IP in SAN). Met de systeem-CA in plaats van de eigen CA trad `certificate verify failed` op; `openssl s_client` en OpenLDAP weigerden de verbinding.

### SSSD, GDM en testmatrix

De site-VM kreeg het zoekgeheim via een root-only, mode-0600 bestand `/var/lib/twinbox/ldap-bind.env`; de CA werd via Nix op `/etc/dawo/ldap-ca.pem` gezet. SSSD-configuratie bevatte onder meer `cache_credentials=True`, `ldap_tls_reqcert=demand`, `ldap_access_filter=(&(ak-active=true)(memberOf=cn=dawo-workplace-users,ou=groups,dc=dawo,dc=pilot,dc=internal))` en `offline_credentials_expiration=3`. De runtime-`sssd.conf` stond op mode 0600 root:root. De wachtservice `dawo-wait-for-identity-provider` wachtte bij een online koude start ongeveer 1 seconde en bij een offline koude start 20 seconden en opende daarna alsnog GDM.

| Proef | Uitgevoerde controle en uitslag |
|---|---|
| Actief groepslid, online | `dawo-allowed` via echte GDM-login ingelogd; sessie op `tty2`, UID 2035, GID 2035, groep 16599, privé-homeruimte `/home/dawo-allowed` mode 700 eigenaar 2035:2035. `pamtester gdm-password` en `login` slaagden. |
| Geen groepslid of gedeactiveerd, online | `dawo-denied` wees GDM af met een verificatiefout en maakte geen sessie; `gdm-password` faalde. `dawo-revoked` werd gedeactiveerd en faalde online met `gdm-password`. |
| Eerste aanmelding zonder netwerk | `dawo-revoked` was nog nooit online ingelogd en werd offline met `gdm-password` geweigerd. |
| Bekend account binnen drie dagen offline | Na online login van `dawo-allowed` werkte offline aanmelding via cache (`Authenticated with cached credentials`, verval `Fri Jan 1 17:34:12 2027`). Koude start met QEMU-netwerk `restrict=on`: GDM verscheen na de 20-seconden-wacht en een echte GDM-login als `dawo-allowed` slaagde offline; de UID/GID en home bleven gelijk. In de geïsoleerde VM met de gastklok op +2 dagen slaagde de cache-aanmelding eveneens; de gedeelde hostklok is niet aangepast. |
| Meer dan drie dagen offline | In dezelfde geïsoleerde VM met de gastklok op +4 dagen faalde de cache-aanmelding van `dawo-allowed`; daarna is de gastklok teruggezet en NTP-synchronisatie gecontroleerd. |
| Account ingetrokken tijdens offline gebruik | `dawo-revoked` logde online in (laatste online login 16:36:18 UTC); de cache gaf als verval `Fri Jan 1 17:36:17 2027`. Daarna offline deactiveerde ik het account in Authentik: offline bleef de cache-aanmelding werken tot dat vervaltijdstip. Na opnieuw verbinden en SSSD-herstart werd de online aanmelding geweigerd; daarna offline werkte de cache-aanmelding nog steeds tot hetzelfde tijdstip. Resterend venster: ongeveer drie dagen na de laatste online login. |
| Zoekgeheim ontbreekt | Zonder `/var/lib/twinbox/ldap-bind.env` faalde `sssd.service` met `Failed to load environment files`; `dawo-allowed` werd via `gdm-password` geweigerd en er was geen terugval naar onversleutelde of lokale verificatie voor directoryaccounts. De lokale herstelaccount `dawo` kon wel via GDM, seriële console en `sudo` inloggen. |
| TLS faalt | Met een verkeerde CA en zonder cache werd `dawo-allowed` niet gevonden en faalde `gdm-password`; SSSD logde `certificate verify failed (unable to get local issuer certificate)`. De lokale `dawo`-aanmelding bleef werken; een echte GDM-login als lokale `dawo` onder deze storing slaagde. Met een bestaande cache bleef alleen de bestaande offline cache-aanmelding tot het vervaltijdstip werken; er werd geen onversleutelde verbinding gemaakt. |

### Gevonden en opgelost probleem: lokale herstelroute bij ontbrekend geheim

Bij het ontbreken van het zoekgeheim faalde aanvankelijk ook de lokale `dawo`-login via `gdm-password` en `login`: de strikte NixOS/DAWO-accountregel voor `pam_sss` behandelde `authinfo_unavail` (SSSD niet gestart) als accountweigering. Daardoor zou de lokale herstelroute niet werken in precies de faaltoestand uit de testmatrix.

Opgelost in `workplace/dawo/authentik.nix`: voor de lokale herstelketens `login`, `su`, `sudo` en `polkit-1` gebruikt de `pam_sss`-accountregel nu `[success=ok user_unknown=ignore authinfo_unavail=ignore default=bad]`. Een expliciete weigering van SSSD blijft daardoor fataal, net als voorheen; alleen het niet beschikbaar zijn van de SSSD-service valt door naar `pam_unix` voor lokale accounts. `workplace/dawo/flake.nix` controleert deze regel in de `authentik`-check. Na de wijziging opnieuw getest: ontbrekend geheim -> SSSD faalt, directorylogin geweigerd, lokale `dawo` werkt via GDM, console en `sudo`; daarna met geheim opnieuw online allowed/denied, offline cache en verkeerde CA getest, alle met de verwachte uitslag.

### Aandachtspunten en resterende risico's

- Een tijdens offline gebruik ingetrokken account blijft via de eerder opgebouwde SSSD-cache bruikbaar tot de offlinecache verloopt (standaard drie dagen na de laatste geslaagde online login). Voor uitdiensttreding is daarom wissen van het apparaat of wachten tot cacheverval nodig; alleen online deactiveren is niet direct genoeg. Dit is als pilotrisico vastgelegd.
- Een verkeerd CA-certificaat wordt altijd geweigerd en veroorzaakt geen onversleutelde verbinding, maar een al aanwezige cache kan binnen het offline venster nog werken. Een ontbrekend zoekgeheim stopt SSSD volledig en blokkeert daarmee ook cache-aanmeldingen.
- GDM kan eerder gebruikte directoryaccounts nog in de gebruikerslijst tonen; de lijst is geen toegangscontrole, en de aanmelding wordt online geweigerd.
- Uitgeschakelde testaccount `dawo-revoked` blijft in Authentik bestaan als gedeactiveerd testaccount voor herhaalbare intrekkingsproeven; `dawo-allowed` en `dawo-denied` blijven fictieve testaccounts.

## Taak 5 — Nextcloud met bestaande serverconfiguratie (lopend)

Live omgeving: cluster `prd`, branch `feature/dawo-workplace` bovenop `6fbd4398`, QEMU-site-VM op de builder. Op de server draaien Nextcloud 35.0.2.2 met `richdocuments` 12.0.4 (Collabora Online 25.04.9.4), `eurooffice` 11.0.7, `twinbox_eurooffice_action` 1.0.0, `user_oidc` 8.13.0 en `scim_sp` 1.1.1. De bestaande webeditorinstellingen en de standaardactie van bestaande gebruikers zijn niet gewijzigd.

### Syncclient, MFA en pilotmap

- De Nextcloud-syncclient (versie 34.0.4) is op de site-VM als `dawo-allowed` (UID/GID 2035) aangemeld via de normale browserlogin. Daarbij is de Authentik-login met wachtwoord en TOTP-MFA doorlopen; de client is daarna via de Login Flow v2 aan het account gekoppeld.
- De clientconfiguratie synchroniseert uitsluitend de pilotmap `/Pilot-DAWO` naar lokaal `/home/dawo-allowed/Pilot-DAWO-Sync`. Bestanden uit de Nextcloud-root zijn niet lokaal gesynchroniseerd.
- Vier synthetische testbestanden (`test.odt`, `test.docx`, `test.ods`, `test.odp`) zijn op de server in `/Pilot-DAWO` gezet; de lokale en serverversies zijn via SHA-256 en WebDAV-PROPFIND/inhoud vergeleken.
- **Workaround/beperking:** de GUI-actie “Toevoegen mapsynchronisatie verbinding” liep in de QEMU/Wayland-sessie vast. De mapkoppeling is daarom handmatig in `nextcloud.cfg` geplaatst. De client heeft na herstart ongeveer een minuut nodig om account en synchronisatie op te starten. Dit is als bekende beperking voor de pilot vastgelegd; de GUI-route is niet bewezen.

### Offline bewerken en conflictproef

- Met het netwerk van de VM uitgeschakeld (`nmcli networking off`) is `test.odt` lokaal gewijzigd. Na opnieuw inschakelen van het netwerk synchroniseerde de client de nieuwe inhoud naar de server; de SHA-256 van de serverversie kwam overeen met de lokaal bewerkte versie. De serverinhoud is via WebDAV gecontroleerd; controle vanuit een tweede browsersessie op dit specifieke bestand staat nog open.
- Voor de conflictproef is `test.ods` lokaal gewijzigd (`Alpha` → `LocalAlpha`) terwijl de client offline was. Op de server is in dezelfde periode een andere versie geplaatst (`Alpha` → `RemoteAlpha`). Na herstel van de verbinding en synchronisatie stonden lokaal:
  - `test.ods` met de serverversie (`RemoteAlpha`);
  - `test (conflicted copy 2026-12-29 185154).ods` met de lokale versie (`LocalAlpha`).
- De server had alleen `test.ods`; de conflictkopie bleef lokaal bewaard. Beide versies waren dus herstelbaar en inhoudelijk te onderscheiden.

### Webeditor

- `test.docx` is als `dawo-allowed` in **Nextcloud Office/Collabora** geopend. Een extra regel “Collab edit 555” is toegevoegd en opgeslagen. De serverversie van het DOCX-bestand bevatte daarna de oorspronkelijke inhoud plus “Collab edit 555”.
- In de Files-weergave worden ODF-bestanden als “Bekijken: test.*” getoond; de volledige formaatmatrix voor ODT, ODS en ODP in Collabora en de aparte actie “Open in EuroOffice” is nog niet afgerond.
- Een eerste poging om het synthetische `test.ods` in Collabora te laden gaf een laadfout. Of dit door het synthetische testbestand of door de server/editor komt, is nog niet uitgezocht; dit blijft een open controle voor de formaatmatrix.
- De standaard webeditor van bestaande gebruikers is niet gewijzigd.

### Tweede account en scheiding van accounts

- `dawo-second` is in Authentik aangemaakt (lid van `dawo-workplace-users`), via SCIM naar Nextcloud gesynchroniseerd en voorzien van een TOTP-apparaat. Aanmelden op de VM via GDM/SSSD werkte; het account kreeg UID/GID 2040, groep 16599 en een eigen home `/home/dawo-second` met mode 700. De home bevatte geen Nextcloud-configuratie, clientsessie of bestanden van `dawo-allowed` en er liep geen syncclient voor dit account.
- `dawo-second` kon met wachtwoord en TOTP in de Nextcloud-webomgeving inloggen. De map `/Pilot-DAWO` is vanuit `dawo-allowed` met `dawo-second` gedeeld; `dawo-second` zag de map en de vier testbestanden. WebDAV-controle bevestigde schrijfrechten op de gedeelde map/bestanden.
- Bij het openen van `test.docx` als `dawo-second` via de standaard bestandsweergave laadde de server `/apps/eurooffice/...` (EuroOffice), niet Collabora. Bewerkbaarheid en gelijktijdig bewerken in EuroOffice zijn nog niet vastgelegd.
- Tijdelijke app-wachtwoorden die voor de rechtencontrole zijn aangemaakt, zijn na de proef verwijderd.

### Openstaande live proeven voor taak 5

- Realtime samenwerking in Collabora met twee accounts tegelijk (wijziging direct zichtbaar bij de andere sessie).
- Formaatmatrix per bestandsformaat (ODT, DOCX, ODS, ODP) voor Collabora en de expliciete EuroOffice-actie, inclusief wat wel/niet gelijktijdig bewerkbaar is.
- De combinatie webeditor + syncclient op hetzelfde document, los van de realtime-proef.
- Intrekken van een clientsessie/app-wachtwoord, controleren dat synchronisatie stopt, en vastleggen wat er met lokale kopieën gebeurt en wie die bij uitdiensttreding verwijdert.
- Controleren van een offline wijziging vanuit een tweede browsersessie.

Status: **gedeeltelijk uitgevoerd, nog open**. De bovenstaande proeven zijn nog niet compleet genoeg om taak 5 af te vinken.

## Volgende concrete acties

1. Taak 5 afronden: realtime samenwerking in Collabora, formaatmatrix inclusief EuroOffice, web/desktop-combinatie en intrekking van sessies/app-wachtwoorden met beleid voor lokale kopieën.
2. Een tweede persoon laten bevestigen dat de README-route naar een werkende VM en de offline bestandsproef leidt (taak 2).
3. Daarna taak 6 (Sextant) en verder volgens het implementatieplan.
