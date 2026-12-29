# DAWO op Twinbox — implementatieplan voor de werkplekpilot

## Opdracht voor het uitvoerende model

Begin bij taak 0 en werk daarna in volgorde van afhankelijkheid. Lees eerst AGENTS.md en workplace/dawo/README.md. Alle paden zijn relatief aan de Twinbox-repository. Dit bestand is een plan. Een open vakje betekent dat bewijs nog ontbreekt. Vink een taak pas af als de acceptatiecontrole is uitgevoerd. Houd code gereed, lokaal getest en live geaccepteerd apart bij.

**Doel** — één medewerker kan op een beheerde, versleutelde DAWO-laptop met het eigen Twinbox-account werken, offline documenten wijzigen en na herstel van de verbinding synchroniseren. Een beheerder kan een wijziging gecontroleerd uitrollen, terugdraaien en toegang beëindigen. Een tweede installatie moet reproduceerbaar zijn met dezelfde configuratie en eigen apparaatidentiteit.

**Voorgestelde afbakening** — begin met één geïsoleerde x86-64-testomgeving, twee fictieve medewerkers en één beheerder. Gebruik bestaande Twinbox-diensten waar beschikbaar. Voer de eerste pilot handmatig uit en automatiseer daarna bewezen stappen. Een eigen distributie, productiebrede uitrol, openbare LDAP-dienst, herbouw van Nextcloud en automatische herinstallatie van laptops vallen buiten de pilot.

### Werkafspraken

- Uitgangspunt is feature/dawo-workplace op a9bb8b86. Controleer de actuele HEAD en afwijkingen. Werk voor deze pilot op de al aangemaakte featurebranch. Bij een andere checkout eerst vaststellen waar de pilot staat. Bescherm lokale veranderingen. Geen reset, force-push of stilzwijgende merge.
- De opdracht om dit plan te schrijven geeft geen opdracht tot productie-uitrol. Vraag vóór fysieke schijfwijzigingen om expliciete bevestiging van doelapparaat, schijf-ID en back-up. Maak geen betaalde resources, externe repositories of live koppelingen zonder passende opdracht.
- Gebruik apply_patch. Lever per taak de kleinst mogelijke wijziging met bijbehorende tests en documentatie. Houd bestaande gebruikerswijzigingen apart. Volg de test- en releaseafspraken onderaan.
- Bewaar sitegegevens in een besloten siteconfiguratie. Geen vaste IP-adressen of CIDR's in code, defaults of scripts. Ontdek adressen tijdens uitvoering of haal ze uit invoer. Geen credentials in Git, Nix-store, buildlogs, jobresultaten, screenshots of testverslagen.
- Ontbreekt een Linux-builder, testcluster of apparaat, noteer exact welke controle openstaat. Ga door met onafhankelijke lokale taken. Simuleer nooit een geslaagde live test.
- Leg per taak vast welke bestanden zijn veranderd, wat is getest, de uitslag, eventuele blokkade en de eerstvolgende concrete actie. Gebruik hiervoor een lokaal pilotverslag zonder persoonsgegevens. Bewaar geen ruwe logs met vertrouwelijke gegevens.

## Nulmeting

| Bron | Aanwezig op a9bb8b86 | Nog te bewijzen |
|---|---|---|
| workplace/dawo/flake.nix en flake.lock | Vastgelegde afhankelijkheden, VM, editor, laptop- en identiteitscontroles | Linux-build, boot en daadwerkelijk gebruik |
| workplace/dawo/workplace.nix en nextcloud-office.nix | GNOME, Firefox, syncclient, editor, MIME-koppelingen en optionele snelkoppelingen | Werkende desktop, aanmelding, openen en opslaan |
| workplace/dawo/authentik.nix en authentik-outpost/ | SSSD, groepsfilter, drie dagen offline cache, LDAPS-service en ExternalSecret | Provider, bereikbaarheid vóór login, TLS en intrekking |
| workplace/dawo/laptop.nix | Laptopprofiel met DAWO-schijfindeling en optionele Sextant-koppeling | Installatie, herstel en behoud van gegevens |
| workplace/dawo/sextant/ | Voorbeeld voor Argo CD, Helm-waarden en ExternalSecrets | Echte siteconfiguratie, fleet-repository, beheerconsole en updates |
| tests/test_dawo_workplace.py | Drie tests op manifesten, secrets en versieafspraken | Gedrag tijdens uitvoering en foutafhandeling |
| .github/workflows/verify-dawo.yml | Nix-opmaak en flake check bij relevante PR, push naar main of handmatige start | Een geslaagde run voor de werkelijk geteste revisie |

De bestaande laptopcontrole evalueert onder meer het derivatiepad. Dat bewijst geen boot op hardware. Een snelkoppeling naar een webdienst regelt geen automatische aanmelding. De standaard VM en het laptopprofiel hebben verschillende doelen. Houd ze gescheiden.

## Volgorde en beslismomenten

| Mijlpaal | Taken | Voorwaarde voor doorgaan |
|---|---|---|
| A. Lokale werkplek | 0–2 | VM start en editor werkt zonder netwerk |
| B. Centraal account en bestanden | 3–5 | Toegang, weigering, offline gebruik en conflicten aangetoond |
| C. Beheer | 6–8 | Herstel getest, laptop gekoppeld en update teruggedraaid |
| D. Herhaalbare installatie | 9–11 | Tweede installatie en veilige herhaling zonder neveneffecten |

Taak 3 kan naast de Linux-build worden voorbereid. Taak 6 kan starten zodra de site-invoer en identiteitsinrichting duidelijk zijn. Test eerst de beheerketen op een wegwerpinstallatie. Gebruik pas daarna de fysieke laptop. Een mislukte mijlpaal blokkeert de afhankelijke live uitrol.

## A. Bouw en start de werkplek

### [x] 0. Leg de uitgangssituatie vast

Voer uit vanuit de repository-root.

```sh
git status --short --branch
git log -1 --oneline
git diff --stat origin/main...HEAD
git ls-files workplace/dawo
python3 -m pytest -q tests/test_dawo_workplace.py
```

- Controleer de branch, de geteste revisie en wijzigingen sinds de nulmeting. Bekijk bij afwijkingen eerst de diff van de betrokken bestanden.
- Inventariseer beschikbare Linux-builder, Nix, virtualisatie, vrije ruimte, testnetwerk, testaccounts en reeds aanwezige Twinbox-diensten. Noteer per afhankelijkheid beschikbaar, ontbreekt of onbekend.
- Lees docs/app-pattern.md, docs/authentik.md, docs/secrets-library.md en docs/operations.md voor de relevante integraties. Controleer de feitelijke bestanden bij afwijkingen van documentatie.
- **Klaar zodra** de uitgangstests en ontbrekende voorzieningen in het verslag staan. Wijzig nog geen softwareversies.

### [x] 1. Maak de Nix-build aantoonbaar reproduceerbaar

Werk in workplace/dawo op een x86-64 Linux-builder met flakes. De Mac kan de bron beheren. Voor het uitvoeren van de Linux-VM is een geschikte Linux-host nodig.

```sh
cd workplace/dawo
nix fmt -- --check *.nix
nix flake check --no-update-lock-file --print-build-logs
nix build --no-update-lock-file .#nextcloud-office --no-link
nix build --no-update-lock-file .#vm
git diff --exit-code -- flake.lock
ls -l result/bin
```

- Bij een fout eerst de eerste falende derivatie isoleren. Onderscheid fouten in bron-download, checksum, ontbrekende bibliotheek, Nix-optie, architectuur en beschikbare schijfruimte. Behoud de lockfile tenzij een gerichte wijziging met herkomst en test noodzakelijk blijkt.
- Controleer in nextcloud-office.nix of de geïnstalleerde launcher en desktop-ID overeenkomen met de MIME-koppelingen in workplace.nix. Voeg een buildcontrole toe die ontbrekende bestanden detecteert zonder grafische sessie.
- Controleer in flake.nix ook de standaardconfiguratie zonder sitegegevens en een configuratie met de optionele modules ingeschakeld. Test dat foutieve invoer daadwerkelijk faalt bij evaluatie.
- Een push naar deze featurebranch start de huidige workflow niet automatisch. Gebruik bij een geautoriseerde PR de PR-controle en controleer de geteste SHA. Vertrouw niet op handmatige dispatch zolang de workflow op de standaardbranch ontbreekt. Een lokale Linux-build blijft een zelfstandige route.
- **Klaar zodra** alle controles slagen en de gebruikte SHA, architectuur en buildresultaten zijn vastgelegd. Geen result-symlink of buildartefact committen.

### [ ] 2. Bewijs de desktop in QEMU

- Start de runner die stap 1 onder result/bin oplevert. De huidige README verwacht ./result/bin/run-twinbox-dawo-vm-vm. Gebruik het upstream bootstrapaccount uitsluitend in de geïsoleerde VM.
- Controleer GNOME, toetsenbordindeling, Firefox, de syncclient en de Office-editor. Maak synthetische ODT- en DOCX-bestanden. Verbreek het netwerk, bewerk, sla op, sluit de editor volledig af en open beide opnieuw. Controleer tekst en opmaak.
- Test ook één spreadsheet en presentatie. Controleer welk programma via dubbelklik opent. Test een tweede boot met dezelfde virtuele schijf. Documenteer het verschil tussen een verse en een bewaarde VM.
- Voor Proxmox is de eenvoudigste eerste route een aparte Linux-test-VM met geschikte virtualisatie voor QEMU of een aparte Linux-builder. Controleer ondersteuning voor geneste virtualisatie. Behandel de QEMU-runner niet als een direct importeerbare Proxmox-schijf. Een zelfstandig Proxmox-image is een optionele vervolgtaak.
- **Klaar zodra** een tweede persoon de VM kan starten met de bijgewerkte README en de offline bestandsproef herhaalbaar slaagt. Bij problemen met de editor eerst de launcher en afhankelijkheden repareren.

## B. Koppel de werkplek aan Twinbox

### [x] 3. Scheid generieke configuratie van sitegegevens

- Gebruik het voorbeeld in workplace/dawo/README.md als basis voor een besloten site-flake. Pin de daadwerkelijk beschikbare Twinbox-revisie met dir=workplace/dawo. Leg de site-lockfile vast in de besloten configuratie. Gebruik dezelfde instellingen voor test-VM en laptop.
- Leg een tabel aan met invoer, bron, verplicht wanneer, validatie en eigenaar. Neem portalUrl, nextcloudUrl, authentik.enable, uri, baseDN, bindDN, bindPasswordFile, tlsCaCertFile, sextantUrl, installDisk en hostnaam op. Controleer de volledige optiepaden in de Nix-modules.
- Controleer dat uitgeschakelde functies geen wachtwoordbestanden, DNS-namen of netwerkverbindingen eisen. Test afwijzing van onversleutelde LDAP, ongeldige URL's, onveilige bestandspaden en ongeldige schijfkeuze. Controleer dat ontbrekende site-invoer geen voorbeeldhost activeert.
- Leg vast hoe het apparaat vóór de eerste login DNS, tijd, netwerk, CA-vertrouwen en het LDAP-zoekwachtwoord ontvangt. Test een koude start. Een bestand onder /run moet na iedere boot opnieuw worden aangeleverd. Gebruik voor blijvende opslag uitsluitend afgeschermde versleutelde opslag.
- **Klaar zodra** beide profielen evalueren, een lege configuratie bruikbaar blijft en geen geheim in de afgeleide Nix-configuratie terechtkomt.

### [x] 4. Test Authentik en de volledige aanmeldketen

1. Maak in de pilot een aparte LDAP-provider met Direct bind, een zoekaccount met alleen de noodzakelijke directoryrechten, een toegestane gebruiker en een uitgesloten gebruiker. Gebruik de groep dawo-workplace-users. Controleer welke LDAP-attributen en groepsnamen de provider echt levert.
2. Volg de outpost-instructies in de README. Gebruik OpenBao onder twinbox/global/dawo-ldap-outpost voor AUTHENTIK_HOST en AUTHENTIK_TOKEN. Houd het zoekwachtwoord gescheiden van het outpost-token. Geef de laptop geen toegang tot het outpost-token.
3. Render workplace/dawo/authentik-outpost met Kustomize. Controleer namespace, selectors, serviceaccount, ExternalSecret en uitsluitend LDAPS op servicepoort 636. Gebruik voor de pilot een afzonderlijke Argo CD-applicatie met een bestaande bronrevisie. Controleer of de ExternalSecret gereed is en bekijk direct podstatus en geschoonde logs.
4. De ClusterIP is alleen intern bereikbaar. Regel een private TCP-route of load balancer die vóór GNOME-login werkt. Controleer vanaf de werkplek DNS, certificaatketen en hostnaam. Test dat een verkeerde CA wordt geweigerd. Publiceer LDAP nergens op internet.
5. Controleer SSSD met een fictieve gebruiker via getent en id. Test daarna GDM, aanmaak van de privéhomeruimte, bestandsrechten en stabiele UID/GID na reboot. Test een lokale herstelgebruiker voordat je netwerktoegang uitschakelt.
6. Test de onderstaande matrix. Laat de bestaande web-MFA intact. Registreer expliciet dat de desktop een afzonderlijke wachtwoordcontrole gebruikt.

| Proef | Verwacht resultaat |
|---|---|
| Actief groepslid, online | Aanmelding en eigen home |
| Geen groepslid of gedeactiveerd, online | Geweigerd |
| Eerste aanmelding zonder netwerk | Geweigerd voor nieuw centraal account |
| Bekend account binnen drie dagen offline | Aanmelding via cache |
| Meer dan drie dagen sinds laatste geldige online login | Offline toegang geweigerd |
| Account ingetrokken tijdens offline gebruik | Resterend cachevenster gedocumenteerd, online opnieuw geweigerd |
| Zoekgeheim ontbreekt of TLS faalt | Geen onveilige terugval, lokale herstelroute blijft werken |

Gebruik voor de vervalproef een geïsoleerde testfixture of een echte tijdsproef. Verzet geen gedeelde systeemklok. Registreer resterende toegang bij een open sessie apart. **Klaar zodra** alle gevallen bewijs hebben of een nog lopende vervalproef expliciet als open staat. Accepteer mijlpaal B pas na die proef.

### [ ] 5. Test Nextcloud met de bestaande serverconfiguratie

**Stand:** gedeeltelijk uitgevoerd op cluster `prd`; zie `docs/plans/dawo-workplace-pilotverslag.md`. Bewezen: Login Flow v2 met MFA, syncclient uitsluitend voor de pilotmap, offline ODT-sync, ODS-conflictkopie, Collabora-bewerking van DOCX en gescheiden accounts/homes. Open: realtime samenwerking, formaatmatrix inclusief EuroOffice, web/desktop-combinatie, sessie-intrekking, beleid voor lokale kopieën en controle van offline wijzigingen vanuit een tweede sessie.

- Inspecteer categories/apps/steps/install-nextcloud/ en de actuele serverkeuze voor de webeditor. Controleer compatibiliteit met de desktopeditor afzonderlijk. Verander de standaardeditor van bestaande gebruikers niet voor deze pilot.
- Verbind de syncclient via de normale browserlogin met MFA. Synchroniseer uitsluitend een pilotmap. Controleer na opnieuw aanmelden dat gebruiker A geen lokale gegevens of sessie van gebruiker B ziet.
- Bewerk een lokaal gesynchroniseerd document offline. Herstel het netwerk en controleer vanuit een tweede sessie inhoud en versie. Bewerk vervolgens hetzelfde document aan beide kanten tijdens de onderbreking. Bewijs dat beide versies terug te halen zijn.
- Test online samenwerking in de webeditor en afzonderlijk de combinatie web/desktop. Leg per bestandsformaat vast wat werkt. Markeer ontbrekende ondersteuning voor gelijktijdig bewerken expliciet. Gewone bestandssynchronisatie bewijst geen realtime samenwerking.
- Trek een clientsessie in en test dat verdere synchronisatie stopt. Leg vast wat er met lokale kopieën gebeurt en wie ze bij uitdiensttreding verwijdert.
- **Klaar zodra** de offline cyclus, conflictproef, scheiding van accounts en intrekking reproduceerbaar zijn. Documenteer eventuele beperkingen voordat beheer wordt uitgerold.

## C. Centraal beheer en hardware

### [ ] 6. Bereid Sextant voor in de pilotomgeving

- Begin met workplace/dawo/sextant/application.example.yaml, values.yaml en secrets/externalsecrets.yaml. Maak een afzonderlijke pilotconfiguratie. Beide Twinbox-bronnen in het voorbeeld verwijzen naar main. Kies voor beide dezelfde bereikbare, beoordeelde pilotrevisie zolang de bestanden daar ontbreken. Laat de upstream chart op de met flake.lock overeenkomende revisie.
- Vul de echte consolehost, TLS, OIDC-issuer, client-ID en URL van een afzonderlijke fleet-repository in. Controleer dat de Git-branch in values.yaml bij die repository hoort. Gebruik nooit de Twinbox-bronrepository als schrijfdoel voor Sextant.
- Configureer de Authentik-callback op /callback en de groups-claim. Test beheer met dawo-fleet-admins, alleen lezen met dawo-fleet-viewers en weigering zonder rol. Controleer dat de console uitsluitend via de bedoelde private toegang bereikbaar is.
- Gebruik het secretschema uit de README en de ExternalSecrets. Controleer per sleutel bestaan en formaat zonder waarden te tonen. Beperk Git-schrijfrechten tot de pilotfleet. Controleer rotatie van de Git-credential en een mislukte check-in met ingetrokken token.
- Controleer x86-64-capaciteit, CloudNativePG, Longhorn, storageclaims, databaseverbinding en TLS. Render de chart met voorbeeldwaarden en inspecteer de gegenereerde resources voordat Argo CD synchroniseert. Let op de bestaande uitzondering voor het gate-token. Vergroot de uitzondering niet.
- Houd gateMode op remote en allowUnvalidated op false. Dien een bewust ongeldige configuratie in op de testfleet. Verifieer dat de actieve revisie gelijk blijft. Test daarna een geldige wijziging.
- **Klaar zodra** de rollen, validatie en een databaseherstel in een geïsoleerd doel zijn getest. Bewaar een onafhankelijke herstelmogelijkheid voordat Sextant herstelgegevens mag beheren.

### [ ] 7. Test installatie en herstel op een wegwerpschijf

- Bouw een wegwerpinstallatie met de laptopmodule op een lege virtuele schijf. De standaard QEMU-desktop bewijst de laptopinstallatie niet. Gebruik een eigen hostnaam, expliciete /dev/disk/by-id/-keuze en passende hardwareconfiguratie. Laat DAWO de bestandssystemen beheren.
- Controleer vóór installatie de schijfidentiteit, capaciteit en afwezigheid van gebruikersdata. Gebruik geen automatische keuze van de eerste schijf. Stop bij twijfel. Neem geen destructieve installatiecommando's op in de wizard.
- Test LUKS-ontgrendeling, lokale beheerder, uitgeschakeld bootstrapaccount, boot zonder netwerk en terugkeer naar de vorige NixOS-generatie. Verifieer herstel met fictieve bestanden en een aparte back-up. Een eerdere systeemgeneratie herstelt geen verwijderde gebruikersbestanden.
- Herhaal pas na expliciete toestemming op één aangewezen laptop. Test wifi vóór login, slaapstand, hervatten, toetsenbord, beeld, audio, batterij en externe monitor. Controleer dat het herstelaccount zonder centrale diensten bruikbaar blijft.
- **Klaar zodra** apparaat en gegevens na een mislukte wijziging herstelbaar zijn. Stop bij ontbrekende herstelsleutel, onduidelijke schijfkeuze of verlies van toegang.

### [ ] 8. Neem het apparaat in beheer en oefen terugdraaien

1. Begin in de afzonderlijke fleet-repository met de starterconfiguratie die bij de vastgelegde Sextant-versie hoort. Gebruik twinbox.nixosModules.default voor de gedeelde werkplek. Laat de fleet de apparaatmodule, schijfindeling en updates beheren. Importeer de standalone laptopmodule niet dubbel.
2. Vergelijk hostnaam, schijf, LUKS-layout, gebruikers-ID's, herstelaccount, secrets en netwerk met de zelfstandige installatie. Laat de validatie slagen voordat je de eenmalige registratiecode gebruikt.
3. Registreer eerst de wegwerpinstallatie via Connect to Sextant. Noteer de oude en nieuwe revisie zonder codes te loggen. Herstart en controleer check-in, home, centraal aanmelden, offline bestanden en herstelaccount.
4. Rol één zichtbare, onschuldige wijziging uit naar alleen dit apparaat. Controleer de actieve revisie op de client. Draai de wijziging terug via een nieuwe Git-revisie en test opnieuw. Controleer ook een onderbroken download en een ongeldige build.
5. Herhaal op de pilotlaptop na geslaagde virtuele proef. Test uitschrijving, tokenintrekking en gegevensoverdracht. Houd een herstelpad beschikbaar buiten de console.

**Klaar zodra** de laptop na update en rollback dezelfde gegevens behoudt en alleen goedgekeurde revisies toepast. Bij storing uitrol pauzeren, vorige generatie starten en eerst de gewenste fleet-configuratie corrigeren.

## D. Integreer in Twinbox

### [ ] 9. Voeg een optionele wizardstap toe

**Ontwerpvoorstel** — gebruik eerst de bestaande categorie apps met een stap install-dawo-workplace. Beslis pas na de pilot over een aparte categorie. De wizard verzorgt de clusterkant en toont de resterende handelingen voor laptops. Hij wist of installeert geen apparaten.

- Vergelijk categories/apps/steps/install-headwind-mdm/step.yaml en run.sh, de Nextcloud-stap en docs/app-pattern.md. Zoek met git grep naar install-headwind-mdm om registratie, catalogus, toegestane scripts, bundels, tests en eventuele UI-koppelingen te vinden. Neem geen publieke enrollment-route van Headwind over.
- Maak categories/apps/steps/install-dawo-workplace/step.yaml en run.sh conform de gevonden patronen. Gebruik bestaande scripthelpers onder scripts/manager/. Voeg alleen specifieke manager-api, manager-worker of manager-web-code toe als de generieke runner tekortschiet.
- Maak de stap optioneel. Toon vereisten en ontbrekende configuratie vóór wijzigingen. Houd de keuze voor Sextant afzonderlijk. Valideer hosts, private bereikbaarheid, Git-doel, revisies en secretverwijzingen. Vraag geen wachtwoorden via gewone invoervelden.
- Splits de implementatie in kleine wijzigingen met eigen tests.

| Deel | Uitkomst | Negatieve test |
|---|---|---|
| 9a. Catalogus en invoer | Stap vindbaar, standaardinstallatie ongewijzigd | Ongeldige host of ontbrekende afhankelijkheid stopt vóór mutatie |
| 9b. Voorcontrole | Per dienst aanwezig, ontbrekend of onbereikbaar | Geen clusterrechten levert een bruikbare melding op |
| 9c. Outpost | Bestaande objecten hergebruikt, status zichtbaar | Verkeerde TLS of ontbrekend geheim geeft geen succes |
| 9d. Optioneel Sextant | Alleen aangevraagde resources, rollen en status | Geen fleet-URL bij ingeschakeld beheer blokkeert installatie |
| 9e. Resultaat | Geschoonde samenvatting en volgende laptopstappen | Geen gevoelige waarden bij fouten of herstart |

- Kies één canonieke plaats voor de blijvende GitOps-configuratie. Volg gitops/platform-apps/ op basis van het bestaande app-patroon. Verwijs naar de bestaande DAWO-bronnen waar het rendererpad dit toelaat. Bij verplaatsing alle referenties, CI-padfilters en tests tegelijk aanpassen. Vermijd uiteenlopende kopieën.
- Laat de runner bij herhaling bestaande secrets, database, fleet en registraties intact. Schrijf geen tokens in step-state. Geef gerichte herstelmeldingen bij gedeeltelijke installatie. Test een tweede run en een onderbroken eerste run.
- **Klaar zodra** een schone pilotinstallatie en herhaling dezelfde gewenste toestand opleveren, zonder ongewenste publieke routes of wijzigingen aan bestaande appinstallaties.

### [ ] 10. Voeg beheerinformatie en acceptatietests toe

- Breid tests/test_dawo_workplace.py uit voor bronrevisies, servicepoorten, secretverwijzingen, optionele installatie en toegangsregels. Voeg aparte runnertests met lokale fixtures en gesimuleerde externe commando's toe volgens de bestaande teststructuur. Test exitcodes, herhaling en afwezigheid van een synthetische geheime marker in de uitvoer.
- Voeg bij veranderde managercode per betrokken component Node-tests toe. Controleer bij UI-wijzigingen ook de standaardinstallatie zonder DAWO. Gebruik voor live browserinspectie de in AGENTS.md voorgeschreven browser-skill.
- Werk workplace/dawo/README.md bij. Voeg docs/dawo-workplace.md toe voor beheerders en koppel die aan de bestaande documentatienavigatie. Beschrijf aanmelding, synchronisatie, storingen, registratie, herstel, vervanging, intrekking en verwijdering van lokale data.
- Laat een tweede beheerder de instructies op een tweede wegwerpinstallatie volgen. Controleer toetsenbordbediening, schermlezer, schaalbaarheid en begrijpelijkheid van foutmeldingen. Leg open BIO2- en toegankelijkheidsvragen met eigenaar vast. Claim geen certificering.
- **Klaar zodra** de tweede installatie geen ongedocumenteerde stap vereist en de beheerder een apparaat kan herstellen en afmelden.

### [ ] 11. Beslis over vrijgave en voer alleen een geautoriseerde uitrol uit

- Beoordeel eerst de testmatrix en open risico's. Blokkeer brede uitrol bij gegevensverlies, onbetrouwbare toegang, onbewezen herstel, ongevalideerde fleet-wijzigingen of publieke LDAP-bereikbaarheid.
- Houd de pilot buiten de standaardinstallatie. Maak bij opdracht een PR met scope, testbewijs, resterende handmatige stappen en rollback. Controleer vóór samenvoegen de CI-uitslagen voor de juiste commit. Vervang tijdelijke bronrevisies door de afgesproken blijvende GitOps-bron zodra die de benodigde bestanden bevat.
- Bij een expliciete productieopdracht voor Management VM-code eerst de wijziging op GitHub main krijgen. Wacht vervolgens op een succesvolle Publish Docker Images voor precies die commit. Gebruik daarna de SSH remote-connection skill en het adres uit .env.vm-preview.local. Werk onder /opt/twinbox met sudo. Zet TWINBOX_IMAGE_TAG in de root-owned .env op de gepubliceerde sha-tag met zeven committekens. Controleer de opgeloste images met docker compose config --images. Voer pas daarna docker compose pull en docker compose up -d uit. Verifieer draaiende tags, gezondheid en wizardstap. Bij mislukte build geen refresh.
- Clustercontroles lopen vanaf de Management VM. Bekijk events en podlogs direct bij de start van een sync. Controleer daadwerkelijke revisie en images. Bij Synced met verouderde resources eerst een Argo CD hard-refresh en opnieuw controleren. Portal-wijzigingen volgen hun eigen GitOps-route.
- **Rollback** — pauzeer nieuwe registraties, herstel de vorige beoordeelde GitOps-revisie en zo nodig de vorige gepubliceerde manager-tag. Behoud database, volumes, secrets, herstelsleutels en lokale gegevens. Herstel toegang voordat je de identiteitsdienst uitschakelt. Bevestig herstel met een bestaande pilotgebruiker.

## Controles per wijziging

Voer vanuit de repository-root uit vóór push en leg aantallen, overgeslagen tests en fouten vast.

```sh
python3 -m pytest -q tests
node --test manager-*/test/*.mjs
make lint
make format-check
git diff --check
git diff --cached --check
git status --short --branch
```

Voeg voor gewijzigde shellbestanden bash -n toe en voor JavaScript node --check. Bouw manager-web of portal met npm run build --prefix gevolgd door de betreffende map wanneer die wijzigt. Herhaal taak 1 bij Nix-wijzigingen. Render gewijzigde Kubernetes-manifesten lokaal met de relevante Kustomize- of Helm-configuratie. Controleer uitvoer op voorbeeldwaarden en onbedoelde publieke routes. Gebruik synthetische secrets voor tests.

## Invulbaar overdrachtsverslag

| Taak | Revisie en omgeving | Test en waarneming | Status | Blokkade of vervolg |
|---|---|---|---|---|
| 0 | `feature/dawo-workplace` @ `a9bb8b86`; Mac + Proxmox `pve5` | `pytest tests/test_dawo_workplace.py`: 3 passed; voorzieningen geïnventariseerd | Afgerond | Zie `docs/plans/dawo-workplace-pilotverslag.md` |
| 1–2 | VM `dawo-builder` x86-64, `a9bb8b86` + lokale wijzigingen | `nix fmt --check`, `nix flake check`, `#nextcloud-office`, `#vm`, lockfile ongewijzigd; QEMU-desktop, offline ODT/DOCX/ODS/ODP en tweede boot bewezen | 1 afgerond; 2 wacht op tweede-persoonacceptatie | README bijgewerkt; wijzigingen nog niet gecommit |
| 3 | `a9bb8b86` + lokale wijzigingen; site-flake op de builder | Site-flake, beide profielen geëvalueerd, baseline/negatieve checks groen, koude start site-VM zonder LDAP | Afgerond | Zie `docs/plans/dawo-workplace-pilotverslag.md` |
| 4 | `feature/dawo-workplace` bovenop `4cab5df5`; cluster `prd`, private LDAPS-route, QEMU-site-VM | Authentik LDAP-provider/outpost/private route, attributen, SSSD, GDM-home, UID/GID, online/offline matrix, 3-daagse vervalproef en intrekkingsproef; PAM-fix voor lokale herstelroute toegevoegd en getest | Afgerond | Zie pilotverslag; offline cache-risico bij intrekking vastgelegd |
| 5 | `feature/dawo-workplace` bovenop `6fbd4398`; cluster `prd`, QEMU-site-VM | Nextcloud 35.0.2.2; syncclient 34.0.4 via Login Flow v2 + MFA, alleen `/Pilot-DAWO`; offline ODT-sync en ODS-conflictkopie bewezen; DOCX in Collabora bewerkt en opgeslagen; `dawo-second` met gescheiden home en gedeelde map zichtbaar | Open | Zie pilotverslag; nog: Collabora-realtime, formaatmatrix incl. EuroOffice, web/desktop-combinatie, sessie-intrekking en lokale kopieën |
| 6–8 | | | Open | Beheer en herstel |
| 9–11 | | | Open | Wizard, herhaling en vrijgave |

## Startopdracht voor een volgend model

> Lees AGENTS.md, dit plan en workplace/dawo/README.md. Voer eerst taken 0–2 uit op feature/dawo-workplace. Gebruik de bestaande implementatie en repareer alleen aangetoonde problemen. Voeg bij iedere codewijziging tests toe. Rapporteer per taak de gewijzigde bestanden, uitgevoerde controles en openstaande live proeven. Als Linux of virtualisatie ontbreekt, bereid de onafhankelijke lokale tests uit taak 3 voor en vermeld de exacte volgende Linux-controle. Laat productie, fysieke schijven en GitHub ongemoeid totdat daar expliciet opdracht voor is gegeven.
