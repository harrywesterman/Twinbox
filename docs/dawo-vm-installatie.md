# DAWO-VM’s installeren

De optionele wizardstap **Install DAWO VM workspaces** richt persoonlijke
VM’s in. Fysieke laptops vallen buiten deze fase.

## Voorbereiding

Installeer Twinbox Portal, Authentik, NetBird met private HTTPS-proxy,
OpenBao, External Secrets, Forgejo, Longhorn, CloudNativePG en Nextcloud.
NetBird moet dezelfde vertrouwde Authentik-issuer gebruiken als het Portal.
Controleer dat NetBird-policies geen brede toegang tot de werkplekpeers geven.
De Management VM moet de HTTPS-eindpunten vertrouwen en GitHub en Codeberg
kunnen bereiken. Voor automatische template-import zijn SSH-toegang tot de
gekozen Proxmox-node en voldoende tijdelijke schijfruimte nodig.

Start **Publish Docker Images** op main met `publish_dawo_vm` ingeschakeld.
Gebruik de volledige commit-SHA van die geslaagde run als `releaseRevision`.
De release bevat het gesplitste image, een checksum, een manifest en de
vastgezette fleetbasis met Nix-lockfile. Controleer ook dat **Publish DAWO
Sextant image** is geslaagd. De VM-build kan extra opslag op de runner vereisen.

Maak een afzonderlijke NetBird-beheergroep voor Sextant en noteer het ID.
Maak een Proxmox-serviceaccount met rechten voor de gewenste node en
template. Bewaar onderstaand object als `twinbox/global/dawo-vm-bootstrap`
in OpenBao. Gebruik de beheerinterface of een beveiligd bestand voor echte
waarden. Zet credentials niet in Git of shellgeschiedenis.

```json
{
  "releaseRevision": "<volledige commit-SHA van de release>",
  "netbirdAdminGroupId": "<NetBird-beheergroep-ID>",
  "runtime": {
    "proxmox": {
      "url": "https://pve.example.org:8006",
      "node": "<node-naam>",
      "template": 123,
      "token": "<Proxmox-token>"
    },
    "netbird": {
      "url": "https://netbird.example.org",
      "managementUrl": "https://netbird.example.org",
      "token": "<NetBird-API-token>"
    }
  },
  "templateProvision": {
    "host": "pve.example.org",
    "user": "root",
    "knownHosts": "<geverifieerde SSH-hostsleutelregel>",
    "sshKey": "<private SSH-sleutel>",
    "storage": "<opslag>",
    "bridge": "<bridge>"
  }
}
```

Kies een vrij positief template-ID. Zonder `templateProvision` moet de
template al bestaan en passend zijn ingericht. Bij automatische import controleert
Twinbox de hostsleutel, node en imagechecksum. Een bestaand ID wordt alleen
hergebruikt als de template dezelfde checksum vermeldt. Een onderbroken import
kan een gedeeltelijke VM achterlaten. Controleer die op Proxmox voordat je
opruimt. Twinbox verwijdert bestaande VM’s hierbij niet.

## Installeren

Start de wizardstap. Twinbox genereert en bewaart de Sextant-credentials in
OpenBao, maakt een afzonderlijke private Forgejo-fleet en upstream-mirror,
maakt een NetBird-werkgroep en configureert de Authentik-provider. De bestaande
Forgejo-beheercredential wordt uitsluitend gebruikt voor provisioning. Sextant
ontvangt een afzonderlijk account met toegang tot de fleet en leesrecht op
de mirror. Argo CD ontvangt de repositorycredential via een Kubernetes-secret.
De wizard importeert waar nodig de template, synchroniseert de applicaties en
controleert de private proxy.

Voeg bevoegde beheerders toe aan de Authentik-groep `dawo-fleet-admins`.
De groep `dawo-fleet-viewers` geeft leesrechten in Sextant. Gewone medewerkers
hebben voor hun persoonlijke VM geen Sextant-beheerrechten nodig. Zij melden
zich aan bij het Portal en verbinden hun eigen apparaat met NetBird onder
hetzelfde account. De Portal beheert hun VM en private viewer.

Bij herhaling blijven bestaande credentials en repositories behouden. Een
fleet met een andere release-revisie wordt geweigerd om bestaande wijzigingen
te beschermen. Plan upgrades afzonderlijk en maak eerst een back-up van de fleet
en bestaande VM’s. Voor private CA’s kan het bootstrapobject een veld `ca`
met PEM-inhoud bevatten voor de Portal. De Management VM moet de betreffende
certificaten eveneens vertrouwen.

## Acceptatie

Test met twee gewone accounts op afzonderlijke NetBird-peers. Maak per account
een werkplek aan, open deze via HTTPS en controleer dat het andere account
geen toegang krijgt. Test stoppen, starten, herverbinden en bevestigd
verwijderen. Controleer automatische desktopaanmelding, Nextcloud, NetBird,
beeld na enkele minuten en een gevalideerde Sextant-wijziging. Controleer ook
dat toegang buiten NetBird wordt geweigerd. Een geslaagde wizardstap bewijst
nog geen volledige gebruikersacceptatie.
