# Persoonlijke DAWO-VM

Twinbox Portal beheert één VM per OIDC-subject. De gebruiker opent de
Tailremote-viewer via het NetBird-adres van de VM. De gateway accepteert alleen
adressen van verbonden NetBird-peers die bij de gekoppelde gebruiker horen.
De VM start Plasma automatisch met een lokaal account. De virtuele console
geeft eveneens toegang tot de sessie en moet daarom door Proxmox worden afgeschermd.

## Bouwen

Voer op x86_64-linux vanuit deze map uit.

```sh
nix --extra-experimental-features 'nix-command flakes' flake check path:. -L
nix --extra-experimental-features 'nix-command flakes' build path:.#proxmox -L
```

Het resultaat bevat een raw schijfbeeld. Kopieer dit en
`import-template.sh` naar de gekozen Proxmox-node. Kies een vrij VMID,
opslag en bridge uit de Proxmox-configuratie en voer als beheerder uit.

```sh
bash import-template.sh "$RAW_IMAGE" "$VMID" "$STORAGE" "$BRIDGE"
```

Het script maakt een nieuwe uitgeschakelde template met virtio-scsi, DHCP
en de QEMU Guest Agent. Controleer bij een fout de nieuw aangemaakte VM
voordat je die opruimt. De Portal gebruikt een volledige clone.

## Site en identiteit

De Portal gebruikt de ondertekende ID-tokenclaim `netbird_user_id` als die
aanwezig is. Voor NetBird met embedded Dex koppelt de Portal anders het
geverifieerde OIDC-subject aan de Dex-ID van precies één actieve gebruiker.
De connector moet bij de vertrouwde NetBird OIDC-issuer horen. Twinbox leidt
de NetBird-issuer af uit de Authentik-portalissuer en de applicatieslug
`netbird`. Stel bij een afwijkende installatie `netbird.oidcIssuer` in de
runtimeconfiguratie in. Zonder herkenbare Authentik-issuer wordt een ondertekend
`email` met `email_verified: true` gebruikt. De NetBird-token moet gebruikers
en identity providers kunnen lezen. Een nieuwe Portal-aanmelding is nodig na
wijziging van de claims.
Laat gebruikers de claim of de gebruikte geverifieerde e-mailidentiteit niet
zelf wijzigen zonder verificatie. Een NetBird user-ID hoeft niet gelijk te
zijn aan het OIDC-subject.

Lever de volgende JSON als waarde van `TWINBOX_WORKPLACE_CONFIG_JSON` in
het Kubernetes-secret `twinbox-workplace-runtime` via OpenBao en External
Secrets. De waarden hieronder zijn voorbeelden. Gebruik runtimecredentials
met rechten voor de betreffende template, VM's en NetBird- en Sextant-resources.

```json
{
  "proxmox": {
    "url": "https://proxmox.example.org:8006",
    "node": "node-name",
    "template": 123,
    "token": "user@realm!token=secret"
  },
  "netbird": {
    "url": "https://netbird.example.org",
    "managementUrl": "https://netbird.example.org",
    "token": "service-user-token"
  },
  "sextant": {
    "url": "https://sextant.example.org",
    "token": "service-token",
    "hardware": "vm",
    "branch": "main",
    "fleetRepoUrl": "https://sextant.example.org/fleet.git"
  }
}
```

Het Portal-secret is optioneel. Zonder secret blijft de VM-functie uitgeschakeld.
Neem bij activering `portal-runtime-externalsecret.yaml` op in de
Portal-kustomization. De bijbehorende OpenBao-waarde staat onder
`twinbox/global/twinbox-workplace`. De Sextant-installatie kan worden
gebaseerd op `sextant/application.example.yaml` en de bijbehorende
waarden en secrets. Vul de site-URL's, OIDC-client en schrijfbare
fleet-repository in voordat je de Application activeert.
De Portal gebruikt zijn bestaande persistente volume voor eigenaarschap en
herstel van onderbroken acties. Gebruik één Portal-replica met dit volume.
De NetBird-API moet groepen, policies en eenmalige setup keys kunnen beheren.
Controleer bestaande brede NetBird-policies en beperk toegang tot de VM's
tot de toegewezen peers. De Portal maakt een gerichte TCP-regel voor de
viewer en een bidirectionele UDP-regel voor WebRTC. WebRTC gebruikt
dynamische UDP-poorten op de NetBird-interface. Een bestaande algemene
toegangsregel kan deze beperkingen op netwerkniveau verruimen.

## Sextant-fleet

Begin met de Sextant-starter en vervang de flake door
`sextant/fleet-flake.nix`. Neem de inhoud van
`sextant/fleet.example.json` en
`sextant/hardware-profiles.example.json` over als `fleet.json` en
`hardware-profiles.json`. Vul de site-URL's in, voer `nix flake lock`
uit en commit de lockfile in de fleet-repository. Gebruik een Twinbox-revisie
waarin de VM-modules aanwezig zijn. Bewaar de overige catalogusbestanden
uit de Sextant-starter. De generator stelt deviceTag en cominBranch in en
leidt de URL voor `fleet.git` af uit `console.url`.
Gebruik dezelfde Twinbox-revisie
voor de template en de fleet. De console moet een credential kunnen uitgeven
en de remote validatiegate moet ingeschakeld zijn.

Als Codeberg vanaf de werkplek onbetrouwbaar bereikbaar is, spiegel de
vastgezette DAWO-Core-, Sextant-, kconfig-declarative- en nix-maid-bronnen
naar een voor de VM bereikbare Git-server. Controleer de uitgecheckte
bronnen met `nix hash path` tegen de oorspronkelijke `narHash`. Wijzig in
de fleet-lock de `locked.url` en `locked.rev` naar de
overeenkomstige spiegelcommit. Zet `locked.ref` op de bestaande
spiegelbranch, bijvoorbeeld `refs/heads/main`. Verwijder daarbij `lastModified` en
`revCount` van de gewijzigde locks. Behoud `narHash` en `original`.
Verifieer de aangepaste lock met `nix flake archive --no-update-lock-file`
en voer de fleet-validatie uit voordat je werkplekken aanmaakt.

De VM bewaart de leescredential voor de fleet in
`/var/lib/twinbox/fleet` met toegang voor root. Een systemd-timer controleert
elke 30 minuten de gevalideerde branch en schakelt alleen na een geslaagde
build over. Controleer `journalctl -u twinbox-fleet-update.service` bij fouten.

De VM gebruikt de ext4-root van het Proxmox-image. De fleet schakelt de
standaard disko-layout en de eis van LUKS in de gast uit. Regel versleuteling
en toegang tot VM-schijven op de hypervisor en opslaglaag.

## Werking en verificatie

De Portal maakt een NetBird-groep en policy, kloont de template, registreert
het device bij Sextant en geeft een eenmalige NetBird-sleutel via de guest
agent door. De gast schrijft de devicecredential met beperkte rechten en
schakelt over op de door Sextant gevalideerde configuratie. De gateway
gebruikt het interne Tailremote-token uitsluitend binnen de VM.

De Portal controleert periodiek de actuele NetBird-peers. Stoppen bewaart
de schijf. Verwijderen vraagt bevestiging en verwijdert de VM, schijven,
NetBird-resources en Sextant-registratie. Bewaar het Portal-volume bij
herinstallatie om het eigenaarschap te behouden.

Controleer met twee testaccounts aanmaken, openen, bedienen, stoppen,
herstarten en verwijderen. Controleer ook dat het tweede account geen toegang
heeft tot de eerste VM. Plasma krijgt voor de benoemde Tailremote-service
vooraf toestemming via de KDE-portal. Verifieer WebRTC, Nextcloud-login en
de sleutelring na koude start op de gebruikte Plasma-versie.
