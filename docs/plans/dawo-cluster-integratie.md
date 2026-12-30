# DAWO-werkplekken bij een nieuw Twinbox-cluster

## Doel

Een beheerder kiest bij het inrichten van een cluster optioneel DAWO-werkplekken. Na inrichting maakt een medewerker in het Twinbox Portal zelf een persoonlijke VM aan, opent die via HTTPS over NetBird en beheert de levenscyclus. De bestaande laptopmodules blijven beschikbaar voor een latere fase.

## Huidige basis

- `workplace/dawo` bevat de NixOS-profielen, Proxmox-image, importscript, gateway en Sextant-fleetconfiguratie.
- `portal/workplace-vms.mjs` beheert de persoonlijke VM, koppelt OIDC aan NetBird en reconcilieert de private viewer. De Portal-functie is afhankelijk van runtimeconfiguratie.
- `gitops/apps/dawo-sextant.yaml` en `dawo-workplace-secrets.yaml` bieden GitOps-bouwstenen. Ze leveren op zichzelf nog geen volledig ingerichte installatie op een nieuw cluster.
- De proefomgeving gebruikte aanvullende siteconfiguratie, credentials en een Proxmox-template. Maak die stappen reproduceerbaar en houd secrets buiten Git.

## Voorgestelde volgorde

### 1. Installatiecontract en keuzescherm

Voeg een optionele wizardstap `install-dawo-workplace` toe volgens het bestaande app-patroon. Toon afhankelijkheden en status. Gebruik clusterconfiguratie voor domeinen en netwerk. Laat de beheerder Proxmox-node, beschikbare opslag en bridge kiezen uit ontdekte waarden. Houd DAWO standaard uitgeschakeld. Bied Sextant als afzonderlijke beheeroptie aan en maak voor het VM-pad duidelijk welke delen ervan vereist zijn.

### 2. Voorcontrole en imagevoorziening

Controleer Proxmox-bereikbaarheid, rechten, capaciteit, vrije template-ID, opslag, bridge, DNS, NetBird private HTTPS, Authentik, OpenBao en beschikbare clusteropslag. Bouw het vastgezette x86-64 DAWO-image in CI of op een vertrouwde Linux-builder. Publiceer een versiegebonden artefact met checksum. Laat de Management VM het verifiëren en op de gekozen node importeren. Hergebruik alleen een template waarvan versie en configuratie overeenkomen. Reserveer nieuwe ID's zonder bestaande VM's te wijzigen. Registreer de template-ID als clusterstatus.

### 3. Identiteit en secrets

Configureer de vertrouwde Authentik OIDC-provider voor NetBird en controleer de Portal-koppeling met de actieve NetBird-gebruiker. Provision afzonderlijke, minimaal bevoegde servicecredentials voor Proxmox, NetBird en Sextant waar nodig. Bewaar ze in OpenBao en lever ze via External Secrets aan het Portal. Leid URL's en certificaatvertrouwen af van de clusterconfiguratie. Toon ontbrekende rechten en ongeldige claims zonder tokens te loggen. Een verbonden persoonlijke NetBird-peer is nodig om de private viewer te openen.

### 4. GitOps en Sextant

Activeer de benodigde Argo CD-applicaties en secrets pas na voorcontrole. Maak een afzonderlijke fleet-repository met beperkte schrijfrechten en vul de OIDC-callback, rollen, TLS en vaste bronrevisies in. Controleer database, opslag, remote validatie en herstel voordat apparaten worden geregistreerd. Leg vast welke VM-configuratie door Sextant wordt beheerd en welke door het Portal. Houd GitOps-bronnen centraal en vermijd kopieën per cluster.

### 5. Portal activeren

Lever de runtimeconfiguratie inclusief template en serviceadressen aan het Portal. Controleer dat een gewone gebruiker één eigen VM kan aanmaken, openen, stoppen, starten en na bevestiging verwijderen. Synchroniseer gewijzigde NetBird-peers en hun toegangsregels. Houd de viewer HTTPS en NetBird-only, met eigenaarscontrole op de gateway. Controleer automatische Plasma-aanmelding en herstel na zwart beeld. Lever Firefox met Portal als startpagina en de Nextcloud- en NetBird-desktopclients mee.

### 6. Herhaalbaarheid en acceptatie

Test op een schoon cluster en voer de wizard tweemaal uit. Test ook onderbreking tijdens image-import, ontbrekende secrets, onbereikbare diensten en geweigerde rechten. Verifieer met twee gewone accounts dat elk alleen de eigen VM kan openen. Test heraanmelden op een andere NetBird-peer, HTTPS, beeld na enkele minuten, herstart, Nextcloud-sync en een Sextant-update en rollback. Controleer dat buiten NetBird toegang wordt geweigerd. Documenteer herstel en kosten/capaciteitslimieten.

## Uitvoering en vrijgave

De VM-installer, imagepublicatie, template-import en Portal-koppeling zijn
uitgewerkt. De bootstrap maakt de Authentik-provider, Forgejo-fleet en
NetBird-werkgroep aan. Een beveiligd siteobject blijft nodig voor bestaande
serviceaccounts en Proxmox-toegang. Zie
[DAWO-VM-installatie](../dawo-vm-installatie.md) voor de invoer. Acceptatie op
een schoon cluster en een volledige CI-imagebuild blijven nodig.

Maak eerst de wizard en voorcontrole, daarna de templatevoorziening, vervolgens de secrets/GitOps en Portal-koppeling. Voeg per wijziging tests toe. Voer de Python- en Node-tests, lint, format en relevante Nix- en Portal-builds uit. Test de volledige keten op een nieuw proefcluster voordat de optie breed wordt aangeboden.

Voor Management VM-code geldt de bestaande releasevolgorde via main, succesvolle imagepublicatie en daarna de Compose-refresh. Portal en clusterconfiguratie gaan via GitOps en Argo CD. Bij terugdraaien blijven bestaande VM's, volumes, fleet en herstelgegevens behouden. Verwijdering van een persoonlijke VM blijft een afzonderlijke bevestigde gebruikersactie.

## Later

Fysieke laptops krijgen een eigen fase met installatie-USB, hardwarecontrole, schijfbevestiging, herstelaccount en Sextant-adoptie. De eerste VM-release vereist geen installatie op fysieke schijven.
