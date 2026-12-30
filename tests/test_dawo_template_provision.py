import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "provision_dawo_template", ROOT / "scripts/manager/provision-dawo-template.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def seed():
    return {
        "runtime": {"proxmox": {"template": 123, "node": "node"}},
        "templateProvision": {
            "host": "pve.example.org",
            "user": "root",
            "storage": "local-lvm",
            "bridge": "vmbr0",
            "sha256": "a" * 64,
            "parts": ["https://example.org/image.part-000"],
            "knownHosts": "pve.example.org ssh-ed25519 test",
            "sshKey": "test-key",
        },
    }


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("host", "-oProxyCommand=bad"),
        ("storage", "../disk"),
        ("bridge", "bridge;command"),
        ("sha256", "bad"),
        ("parts", ["http://example.org/image"]),
        ("knownHosts", ""),
    ],
)
def test_invalid_provision(field, value):
    data = seed()
    data["templateProvision"][field] = value
    with pytest.raises(ValueError):
        module.validate_provision(data)


def test_existing_template_requires_matching_marker(monkeypatch, tmp_path):
    data = seed()

    def command(args, **_kwargs):
        return b"node" if args[-1] == "hostname -s" else b"template: 1\ndescription: other"

    monkeypatch.setattr(module, "run", command)
    with pytest.raises(ValueError, match="does not match"):
        module.provision(data, tmp_path / "import.sh")
    monkeypatch.setattr(
        module,
        "run",
        lambda args, **_kwargs: (
            b"node"
            if args[-1] == "hostname -s"
            else ("template: 1\ndescription: twinbox-dawo-sha256-" + "a" * 64).encode()
        ),
    )
    module.provision(data, tmp_path / "import.sh")
