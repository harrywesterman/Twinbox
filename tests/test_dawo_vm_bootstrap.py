import base64
import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "prepare_dawo_vm", ROOT / "scripts/manager/prepare-dawo-vm.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def seed():
    return {
        "runtime": {
            "proxmox": {
                "url": "https://pve.example.org:8006",
                "node": "node",
                "template": 123,
                "token": "test-token",
            },
            "netbird": {
                "url": "https://netbird.example.org",
                "managementUrl": "https://netbird.example.org",
                "token": "test-token",
                "workspaceGroupId": "workspace-group",
            },
            "sextant": {
                "url": "https://sextant.example.org",
                "apiUrl": "http://sextant.sextant.svc.cluster.local",
                "fleetRepoUrl": "https://sextant.example.org/fleet.git",
                "token": "test-token",
                "hardware": "vm",
            },
        },
        "oidcClientId": "client",
        "netbirdAdminGroupId": "admin-group",
        "sextantSecrets": {
            "SEXTANT_API_TOKEN": "test-token",
            "SEXTANT_CHECKIN_TOKEN": "checkin",
            "SEXTANT_SESSION_KEY": "session",
            "SEXTANT_OIDC_CLIENT_SECRET": "oidc",
            "SEXTANT_SECRET_KEY": base64.b64encode(bytes(32)).decode(),
        },
        "fleetNetrc": "machine sextant.example.org\nlogin token\npassword test-token\n",
    }


def test_prepare_vm_bootstrap():
    runtime, secrets, fleet, client, group, ca = module.prepare(seed(), "example.org")
    assert runtime["proxmox"]["template"] == 123
    assert secrets["SEXTANT_API_TOKEN"] == "test-token"
    assert "machine" in fleet["netrc"]
    assert (client, group, ca) == ("client", "admin-group", None)


@pytest.mark.parametrize(
    ("section", "key", "value"),
    [
        ("proxmox", "template", 0),
        ("proxmox", "url", "http://pve.example.org"),
        ("netbird", "managementUrl", "https://user:pass@example.org"),
        ("sextant", "fleetRepoUrl", "https://example.org/fleet.git"),
        ("sextant", "hardware", "laptop"),
        ("sextant", "token", "different"),
        ("sextant", "apiUrl", "http://public.example.org"),
    ],
)
def test_reject_invalid_runtime(section, key, value):
    data = seed()
    data["runtime"][section][key] = value
    with pytest.raises(ValueError):
        module.prepare(data, "example.org")


def test_reject_invalid_group_and_key():
    data = seed()
    data["netbirdAdminGroupId"] = "group\nother"
    with pytest.raises(ValueError):
        module.prepare(data, "example.org")
    data = seed()
    data["sextantSecrets"]["SEXTANT_SECRET_KEY"] = "bad"
    with pytest.raises(ValueError):
        module.prepare(data, "example.org")


def test_preflight_checks_template_and_group(monkeypatch):
    calls = []

    def open_request(request, **_kwargs):
        import io
        import json

        calls.append(request.full_url)
        result = (
            {"data": {"template": 1}}
            if "api2" in request.full_url
            else [{"id": "admin-group"}, {"id": "workspace-group"}]
        )
        return io.BytesIO(json.dumps(result).encode())

    class Opener:
        open = staticmethod(open_request)

    monkeypatch.setattr(module.urllib.request, "build_opener", lambda *_args: Opener())
    module.check_services(seed()["runtime"], "admin-group")
    assert len(calls) == 2
    with pytest.raises(ValueError, match="group"):
        module.check_services(seed()["runtime"], "missing")


def test_installer_is_optional_and_uses_private_proxy():
    step = (ROOT / "categories/apps/steps/install-dawo-workplace/step.yaml").read_text()
    runner = (ROOT / "categories/apps/steps/install-dawo-workplace/run.sh").read_text()
    assert "id: install-dawo-workplace" in step
    assert "--private-group-id" in runner
    assert "dawo-vm-bootstrap" in runner
    assert "rollout status deployment/twinbox-portal" in runner


def test_proxy_must_be_private_and_have_exact_groups(monkeypatch):
    import io
    import json

    service = {
        "name": "sextant",
        "domain": "sextant.example.org",
        "enabled": True,
        "private": True,
        "access_groups": ["admin-group", "workspace-group"],
    }

    class Opener:
        def open(self, *_args, **_kwargs):
            return io.BytesIO(json.dumps([service]).encode())

    monkeypatch.setattr(module.urllib.request, "build_opener", lambda *_args: Opener())
    module.verify_proxy(seed()["runtime"], ["admin-group", "workspace-group"], "example.org")
    service["private"] = False
    with pytest.raises(ValueError, match="private"):
        module.verify_proxy(seed()["runtime"], ["admin-group", "workspace-group"], "example.org")
    service["private"] = True
    service["access_groups"].append("everyone")
    with pytest.raises(ValueError, match="groups"):
        module.verify_proxy(seed()["runtime"], ["admin-group", "workspace-group"], "example.org")


def test_render_preserves_pinned_upstream(monkeypatch):
    monkeypatch.setenv("TWINBOX_GIT_REPO_URL", "https://forgejo.example.org/team/twinbox.git")
    monkeypatch.setenv("TWINBOX_GIT_TARGET_REVISION", "reviewed")
    manifest = (ROOT / "gitops/apps/dawo-sextant.yaml").read_text()
    rendered = module.render_manifest(manifest, "example.org", "client-id")
    assert "https://forgejo.example.org/team/twinbox.git" in rendered
    assert "targetRevision: reviewed" in rendered
    assert "__ZONE_NAME__" not in rendered
    assert "__SEXTANT_OIDC_CLIENT_ID__" not in rendered
    assert "dawo-sextant-upstream.git" in rendered
