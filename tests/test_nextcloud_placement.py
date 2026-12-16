from pathlib import Path

import yaml


def test_nextcloud_host_selection_is_opt_in_and_cron_follows_app():
    path = Path(__file__).resolve().parents[1] / "gitops/optional-apps/nextcloud.yaml"
    sources = yaml.safe_load(path.read_text())["spec"]["template"]["spec"]["sources"]
    values = next(s["helm"]["values"] for s in sources if s.get("chart") == "nextcloud")
    condition = '{{ with index .metadata.labels "twinbox.io/nextcloud-proxmox-host" }}'
    before, override = values.split(condition)
    selector, after = override.split("{{ end }}", 1)
    assert "nodeSelector:" not in before + after
    assert yaml.safe_load(selector.replace("{{ . | quote }}", '"host-a"')) == {
        "nodeSelector": {"twinbox.io/proxmox-host": "host-a"}
    }
    assert "podAffinity:" in after
    assert "topologyKey: kubernetes.io/hostname" in after
