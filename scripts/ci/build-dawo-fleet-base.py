#!/usr/bin/env python3
"""Build the site-independent, locked DAWO VM fleet seed for a release."""

import argparse
import hashlib
import io
import json
import re
import subprocess
import tarfile
import tempfile
import urllib.request
from pathlib import Path

REVISION = "4e91a08e246cc305d01e370c8a45f7e8930f604c"
ARCHIVE_SHA256 = "d331ec921d10224667d493c819503063b7867350b0678d6d8144458461c34898"
ROOT = Path(__file__).resolve().parents[2]


def build(revision, output):
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("Invalid Twinbox revision")
    url = f"https://codeberg.org/DAWO/DAWO-Sextant/archive/{REVISION}.tar.gz"
    with urllib.request.urlopen(url, timeout=120) as response:
        archive = response.read()
    if hashlib.sha256(archive).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Sextant archive checksum mismatch")
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as source:
            catalog = source.extractfile("dawo-sextant/internal/starter/overlay/catalog.json")
            (work / "catalog.json").write_bytes(catalog.read())
        flake = (ROOT / "workplace/dawo/sextant/fleet-flake.nix").read_text()
        flake = flake.replace(
            "git+https://github.com/harrywesterman/Twinbox.git?dir=workplace/dawo",
            f"git+https://github.com/harrywesterman/Twinbox.git?rev={revision}&dir=workplace/dawo",
        )
        flake = flake.replace("https://portal.example.org", "__PORTAL_URL__")
        flake = flake.replace("https://nextcloud.example.org", "__NEXTCLOUD_URL__")
        (work / "flake.nix").write_text(flake)
        (work / "fleet.json").write_text(
            json.dumps(
                {
                    "version": 3,
                    "console": {"url": "__SEXTANT_URL__"},
                    "org": {},
                    "groups": {},
                    "devices": {},
                },
                indent=2,
            )
            + "\n"
        )
        (work / "hardware-profiles.json").write_bytes(
            (ROOT / "workplace/dawo/sextant/hardware-profiles.example.json").read_bytes()
        )
        (work / "twinbox-revision").write_text(revision)
        subprocess.run(["nix", "flake", "lock", f"path:{work}"], check=True)
        # Evaluate the same fleet with a representative device before publishing.
        original_flake = (work / "flake.nix").read_text()
        original_fleet = (work / "fleet.json").read_text()
        try:
            (work / "flake.nix").write_text(
                original_flake.replace("__PORTAL_URL__", "https://portal.example.org").replace(
                    "__NEXTCLOUD_URL__", "https://nextcloud.example.org"
                )
            )
            sample = json.loads(original_fleet)
            sample["console"]["url"] = "https://sextant.example.org"
            sample["devices"]["twinbox-dawo-example"] = {
                "hardware": "vm",
                "class": "desktop",
                "groups": [],
            }
            (work / "fleet.json").write_text(json.dumps(sample))
            subprocess.run(
                [
                    "nix",
                    "eval",
                    "--raw",
                    "--no-update-lock-file",
                    f"path:{work}#nixosConfigurations.twinbox-dawo-example.config.system.build.toplevel.drvPath",
                ],
                check=True,
            )
        finally:
            (work / "flake.nix").write_text(original_flake)
            (work / "fleet.json").write_text(original_fleet)
        with tarfile.open(output, "w:gz") as bundle:
            for name in (
                "catalog.json",
                "flake.nix",
                "flake.lock",
                "fleet.json",
                "hardware-profiles.json",
                "twinbox-revision",
            ):
                bundle.add(work / name, arcname=name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    build(args.revision, args.output)
