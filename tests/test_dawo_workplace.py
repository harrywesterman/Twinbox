"""Contracts for the opt-in DAWO workplace and Authentik outpost."""

from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[1]
WORKPLACE = REPO / "workplace" / "dawo"
OUTPOST = WORKPLACE / "authentik-outpost"


def load_yaml(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def test_dawo_ldap_outpost_is_opt_in_and_tls_only():
    kustomization = load_yaml(OUTPOST / "kustomization.yaml")
    assert kustomization["namespace"] == "authentik"
    assert kustomization["resources"] == ["outpost.yaml", "externalsecret.yaml"]

    doc = (OUTPOST / "outpost.yaml").read_text(encoding="utf-8")
    service_account, deployment, service = yaml.safe_load_all(doc)
    pod = deployment["spec"]["template"]["spec"]
    container = pod["containers"][0]
    labels = deployment["spec"]["template"]["metadata"]["labels"]
    assert deployment["spec"]["selector"]["matchLabels"] == labels
    assert service["spec"]["selector"] == labels
    assert pod["serviceAccountName"] == service_account["metadata"]["name"]
    assert pod["automountServiceAccountToken"] is False
    assert service["spec"]["type"] == "ClusterIP"
    assert service["spec"]["ports"] == [{"name": "ldaps", "port": 636, "targetPort": "ldaps"}]
    assert container["ports"] == [{"name": "ldaps", "containerPort": 6636}]
    assert container["env"] == [{"name": "AUTHENTIK_INSECURE", "value": "false"}]

    authentik = load_yaml(REPO / "gitops" / "apps" / "authentik.yaml")
    chart = next(source for source in authentik["spec"]["sources"] if "chart" in source)
    assert container["image"] == f"ghcr.io/goauthentik/ldap:{chart['targetRevision']}"
    assert all(
        "authentik-outpost" not in source.get("path", "") for source in authentik["spec"]["sources"]
    )


def test_dawo_ldap_outpost_consumes_only_outpost_credentials():
    secret = load_yaml(OUTPOST / "externalsecret.yaml")["spec"]
    assert secret["secretStoreRef"] == {"kind": "ClusterSecretStore", "name": "openbao"}
    assert secret["target"]["name"] == "twinbox-dawo-ldap"
    assert {entry["secretKey"] for entry in secret["data"]} == {
        "AUTHENTIK_HOST",
        "AUTHENTIK_TOKEN",
    }
    assert all(
        entry["remoteRef"]
        == {"key": "twinbox/global/dawo-ldap-outpost", "property": entry["secretKey"]}
        for entry in secret["data"]
    )


def test_sextant_chart_tracks_the_agent_pin_and_keeps_validated_writes():
    sextant = WORKPLACE / "sextant"
    app = load_yaml(sextant / "application.example.yaml")["spec"]
    lock = load_yaml(WORKPLACE / "flake.lock")
    core_node = lock["nodes"][lock["root"]]["inputs"]["dawo"]
    agent_node = lock["nodes"][core_node]["inputs"]["sextant"]
    chart = app["sources"][0]
    assert chart["targetRevision"] == lock["nodes"][agent_node]["locked"]["rev"]
    assert chart["path"] == "deploy/helm"
    assert "RespectIgnoreDifferences=true" in app["syncPolicy"]["syncOptions"]
    assert app["ignoreDifferences"][0]["name"] == "sextant-gate-token"

    values = load_yaml(sextant / "values.yaml")
    assert values["gateMode"] == "remote"
    assert values["allowUnvalidated"] is False
    assert values["database"]["mode"] == "cnpg"
    assert values["oidc"]["groupsClaim"] == "groups"
    assert values["ownerGroups"] == "dawo-fleet-admins"

    docs = (sextant / "secrets" / "externalsecrets.yaml").read_text(encoding="utf-8")
    app_secret, git_secret = yaml.safe_load_all(docs)
    assert app_secret["spec"]["target"]["name"] == values["secretName"]
    assert git_secret["spec"]["target"]["name"] == values["gitRemote"]["netrcSecret"]
    assert git_secret["spec"]["data"][0]["secretKey"] == "netrc"
