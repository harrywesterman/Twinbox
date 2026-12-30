import hashlib
import importlib.util
import io
import json
import tarfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


site = load("dawo_site", "scripts/manager/initialize-dawo-site.py")
fleet = load("dawo_fleet", "scripts/ci/build-dawo-fleet-base.py")
bootstrap = load("dawo_services", "scripts/manager/bootstrap-dawo-services.py")
prepare = load("dawo_prepare", "scripts/manager/prepare-dawo-vm.py")
REV = "a" * 40


def seed():
    return {
        "releaseRevision": REV,
        "runtime": {
            "proxmox": {
                "url": "https://pve.example.org",
                "node": "node",
                "template": 123,
                "token": "pve",
            },
            "netbird": {
                "url": "https://netbird.example.org",
                "managementUrl": "https://netbird.example.org",
                "token": "bird",
            },
        },
        "netbirdAdminGroupId": "admin-group",
    }


def test_site_credentials_are_stable_and_site_specific():
    data = site.initialize(seed(), "example.org")
    original = json.dumps(data, sort_keys=True)
    assert json.dumps(site.initialize(data, "example.org"), sort_keys=True) == original
    other = site.initialize(seed(), "other.example.org")
    assert data["forgejoOrganization"] != other["forgejoOrganization"]
    assert data["sextantSecrets"] != other["sextantSecrets"]
    assert data["runtime"]["sextant"]["url"] == "https://sextant.example.org"


def test_site_uses_revision_bound_image_manifest(monkeypatch):
    manifest = {"revision": REV, "sha256": "b" * 64, "parts": ["dawo.raw.xz.part-000"]}
    monkeypatch.setattr(
        site.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(json.dumps(manifest).encode())
    )
    data = seed()
    data["templateProvision"] = {}
    site.initialize(data, "example.org")
    assert data["templateProvision"]["parts"][0].endswith(f"dawo-vm-{REV}/dawo.raw.xz.part-000")
    assert data["templateProvision"]["sha256"] == "b" * 64
    manifest["revision"] = "c" * 40
    data["releaseRevision"] = "c" * 40
    manifest["revision"] = REV
    with pytest.raises(ValueError):
        site.initialize(data, "example.org")


@pytest.mark.parametrize("field,value", [("url", "http://netbird.example.org"), ("token", "")])
def test_site_rejects_invalid_service_before_provisioning(field, value):
    data = seed()
    data["runtime"]["netbird"][field] = value
    with pytest.raises(ValueError):
        site.initialize(data, "example.org")


def test_fleet_bundle_is_pinned_and_site_independent(tmp_path, monkeypatch):
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:gz") as tar:
        content = b'{"version":3}'
        member = tarfile.TarInfo("dawo-sextant/internal/starter/overlay/catalog.json")
        member.size = len(content)
        tar.addfile(member, io.BytesIO(content))
    blob = archive.getvalue()
    monkeypatch.setattr(fleet, "ARCHIVE_SHA256", hashlib.sha256(blob).hexdigest())
    monkeypatch.setattr(fleet.urllib.request, "urlopen", lambda *a, **k: io.BytesIO(blob))

    def lock(args, check):
        assert check
        if args[:3] == ["nix", "flake", "lock"]:
            (Path(args[3].removeprefix("path:")) / "flake.lock").write_text("{}")
        else:
            assert args[:2] == ["nix", "eval"]

    monkeypatch.setattr(fleet.subprocess, "run", lock)
    output = tmp_path / "bundle.tar.gz"
    fleet.build(REV, output)
    with tarfile.open(output) as tar:
        assert tar.extractfile("twinbox-revision").read().decode() == REV
        flake = tar.extractfile("flake.nix").read().decode()
        assert f"rev={REV}" in flake
        assert "__PORTAL_URL__" in flake
        assert b"__SEXTANT_URL__" in tar.extractfile("fleet.json").read()


def test_repo_initialization_never_force_pushes(tmp_path):
    import subprocess

    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "--bare", str(remote)], check=True, capture_output=True)
    work = tmp_path / "work"
    work.mkdir()
    bootstrap.initialize_repo(
        work, {"twinbox-revision": REV.encode()}, str(remote), "user", "password"
    )
    refs = bootstrap.git(work, ["ls-remote", str(remote)], "user", "password")
    assert "refs/heads/main" in refs


def test_render_uses_isolated_mirror_and_fleet():
    original = (ROOT / "gitops/apps/dawo-sextant.yaml").read_text()
    rendered = prepare.render_manifest(original, "example.org", "client", "twinbox-dawo-test")
    assert "twinbox-dawo-test/fleet.git" in rendered
    assert "targetRevision: dawo-sextant-4e91a08e" in rendered
    assert "__ZONE_NAME__" not in rendered
