"""Contracts for the opt-in DAWO workplace and Authentik outpost."""

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

REPO = Path(__file__).resolve().parents[1]
WORKPLACE = REPO / "workplace" / "dawo"
OUTPOST = WORKPLACE / "authentik-outpost"


def load_yaml(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def test_proxmox_template_allocates_video_memory_for_high_resolutions():
    script = (WORKPLACE / "import-template.sh").read_text(encoding="utf-8")
    assert "--vga std,memory=128" in script


def test_dawo_enables_netbird_desktop_ui():
    appliance = (WORKPLACE / "appliance.nix").read_text(encoding="utf-8")
    assert "services.netbird.enable = true;" in appliance
    assert "services.netbird.ui.enable = true;" in appliance


def test_initial_fleet_switch_uses_validated_branch_revision(monkeypatch, tmp_path):
    spec = importlib.util.spec_from_file_location("dawo_enroll", WORKPLACE / "enroll.py")
    enroll = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(enroll)
    revision = "a" * 40
    credentials = tmp_path / "git-credentials"

    def run(command, **kwargs):
        assert command == [
            "git",
            "ls-remote",
            "--exit-code",
            "https://fleet.example.org",
            "refs/heads/main",
        ]
        assert kwargs["env"]["GIT_CONFIG_VALUE_0"] == "store --file=" + str(credentials)
        return SimpleNamespace(stdout=revision + "\trefs/heads/main\n")

    monkeypatch.setattr(enroll.subprocess, "run", run)
    config = {"fleetRepoUrl": "https://fleet.example.org", "branch": "main"}
    assert enroll.fleet_revision(config, credentials) == revision
    monkeypatch.setattr(enroll.subprocess, "run", lambda *a, **k: SimpleNamespace(stdout="invalid"))
    with pytest.raises(ValueError, match="Invalid fleet revision"):
        enroll.fleet_revision(config, credentials)
    with pytest.raises(ValueError, match="Invalid fleet branch"):
        enroll.fleet_revision({**config, "branch": "../main"}, credentials)
    assert "pkgs.git" in (WORKPLACE / "appliance.nix").read_text()


def test_ci_source_preparation_rejects_unverified_content(monkeypatch, tmp_path):
    spec = importlib.util.spec_from_file_location(
        "prepare_dawo", REPO / "scripts/ci/prepare-dawo-inputs.py"
    )
    prepare = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(prepare)
    lock = tmp_path / "flake.lock"
    original = {
        "nodes": {
            name: {
                "locked": {"url": "https://example.org/source", "rev": "abc", "narHash": "expected"}
            }
            for name in prepare.INPUTS
        }
    }
    lock.write_text(json.dumps(original))
    monkeypatch.setattr(prepare, "download", lambda url: b"archive")
    monkeypatch.setattr(prepare, "extract_archive", lambda data, destination: None)
    monkeypatch.setattr(prepare.subprocess, "check_output", lambda *a, **k: "incorrect")
    with pytest.raises(ValueError, match="Source hash mismatch"):
        prepare.prepare(lock, tmp_path / "sources")
    assert json.loads(lock.read_text()) == original


def test_personal_vm_uses_local_autologin_and_private_tailremote():
    personal = (WORKPLACE / "personal.nix").read_text(encoding="utf-8")
    package = (WORKPLACE / "tailremote.nix").read_text(encoding="utf-8")
    flake = (WORKPLACE / "flake.nix").read_text(encoding="utf-8")

    assert 'user = lib.mkForce "workplace"' in personal
    assert 'hashedPassword = "!"' in personal
    assert "dawo.bootstrapUser.enable = lib.mkForce false" in personal
    assert "!config.dawo.identity.enable" in personal
    assert 'StandardOutput = "null"' in personal
    assert "htonl(INADDR_LOOPBACK)" in package
    assert "app-org.twinbox.TailRemote" in personal
    assert "kde-authorized remote-desktop org.twinbox.TailRemote yes" in personal
    assert "plasma.enable = lib.mkOverride 40 true" in personal
    assert "[Daemon][$i]" in personal
    assert "Autolock=false" in personal
    assert "systemd.user.services.plasma-powerdevil.enable = lib.mkForce false" in personal
    assert "org.kde.PlasmaShell evaluateScript" in personal
    assert "twinbox-restore-display" in personal
    assert "Twinbox" in (WORKPLACE / "twinbox-wallpaper.svg").read_text()
    assert "nixosConfigurations.personal" in flake


def test_personal_vm_runtime_secret_is_opt_in():
    secret = load_yaml(WORKPLACE / "portal-runtime-externalsecret.yaml")
    deployment = load_yaml(REPO / "gitops/platform-apps/twinbox-portal/deployment.yaml")
    container = deployment["spec"]["template"]["spec"]["containers"][0]
    target = secret["spec"]["target"]["name"]
    assert {"secretRef": {"name": target, "optional": True}} in container["envFrom"]
    assert secret["spec"]["data"][0]["secretKey"] == "TWINBOX_WORKPLACE_CONFIG_JSON"
    assert secret["spec"]["secretStoreRef"]["name"] == "openbao"


def test_site_gitops_wires_workplace_secrets_and_ca():
    directory = REPO / "gitops/platform-apps/dawo-workplace"
    documents = list(yaml.safe_load_all((directory / "externalsecrets.yaml").read_text()))
    secrets = {(doc["metadata"]["namespace"], doc["metadata"]["name"]): doc for doc in documents}
    runtime = secrets["twinbox-portal", "twinbox-workplace-runtime"]["spec"]
    ca = secrets["twinbox-portal", "twinbox-workplace-ca"]["spec"]
    assert runtime["data"][0]["remoteRef"]["key"] == "twinbox/global/twinbox-workplace"
    assert ca["data"][0]["secretKey"] == "ca.crt"
    assert secrets["sextant", "sextant"]["spec"]["dataFrom"][0]["extract"]["key"] == (
        "twinbox/global/dawo-sextant"
    )
    deployment = load_yaml(REPO / "gitops/platform-apps/twinbox-portal/deployment.yaml")
    pod = deployment["spec"]["template"]["spec"]
    assert any(
        v.get("secret", {}).get("secretName") == "twinbox-workplace-ca" for v in pod["volumes"]
    )
    app = load_yaml(REPO / "gitops/apps/dawo-sextant.yaml")
    chart = app["spec"]["sources"][0]
    assert "forgejo.__ZONE_NAME__" in chart["repoURL"]
    assert len(chart["targetRevision"]) == 40
    lock = load_yaml(WORKPLACE / "flake.lock")
    core_node = lock["nodes"][lock["root"]]["inputs"]["dawo"]
    agent_node = lock["nodes"][core_node]["inputs"]["sextant"]
    assert (
        lock["nodes"][agent_node]["locked"]["rev"]
        in (REPO / "gitops/apps/dawo-sextant.yaml").read_text()
    )
    assert app["spec"]["sources"][0]["helm"]["valueFiles"] == [
        "$twinbox/workplace/dawo/sextant/values.yaml"
    ]
    assert "RespectIgnoreDifferences=true" in app["spec"]["syncPolicy"]["syncOptions"]
    assert app["spec"]["ignoreDifferences"][0]["name"] == "sextant-gate-token"
    image = app["spec"]["sources"][0]["helm"]["valuesObject"]["image"]
    dockerfile = (REPO / "images/dawo-sextant/Dockerfile").read_text()
    workflow = (REPO / ".github/workflows/publish-dawo-sextant.yml").read_text()
    assert "git-daemon" in dockerfile and "git-http-backend" in dockerfile
    assert f"{image['repository']}:{image['tag']}" in workflow
    assert app["spec"]["sources"][0]["helm"]["valuesObject"]["ingress"]["enabled"] is False
    routes = list(
        yaml.safe_load_all(
            (REPO / "gitops/platform-apps/dawo-sextant-route/ingressroute.yaml").read_text()
        )
    )
    assert [route["spec"]["entryPoints"] for route in routes] == [["webnetbird"], ["webnetbird"]]


def test_portal_menu_supports_verified_email_and_respects_configuration():
    server = (REPO / "portal/server.mjs").read_text(encoding="utf-8")
    app = (REPO / "portal/src/App.jsx").read_text(encoding="utf-8")
    assert "workplaceEnabled: Boolean(workplaceManager)" in server
    assert 'code: "netbird_identity_required"' in server
    assert "hasWorkplace={Boolean(session?.workplaceEnabled)}" in app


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
