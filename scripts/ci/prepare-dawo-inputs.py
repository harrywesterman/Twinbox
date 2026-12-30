"""Use hash-verified source archives for Codeberg inputs in CI only."""

import io
import json
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

INPUTS = ("dawo", "sextant", "kconfig-declarative", "nix-maid")


def extract_archive(data, destination):
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive.getmembers():
            parts = Path(member.name).parts
            if len(parts) < 2:
                continue
            member.name = str(Path(*parts[1:]))
            archive.extract(member, destination, filter="data")


def download(url):
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except (OSError, urllib.error.URLError):
            if attempt == 4:
                raise
            time.sleep(3 * (attempt + 1))


def prepare(lock_path, directory):
    lock = json.loads(lock_path.read_text())
    for name in INPUTS:
        node = lock["nodes"][name]
        source = node["locked"]
        url = source["url"] + "/archive/" + source["rev"] + ".tar.gz"
        destination = directory / name
        extract_archive(download(url), destination)
        digest = subprocess.check_output(
            [
                "nix",
                "--extra-experimental-features",
                "nix-command",
                "hash",
                "path",
                str(destination),
            ],
            text=True,
        ).strip()
        if digest != source["narHash"]:
            raise ValueError("Source hash mismatch for " + name)
        node["locked"] = {"type": "path", "path": str(destination.resolve()), "narHash": digest}
    lock_path.write_text(json.dumps(lock, indent=2) + "\n")


if __name__ == "__main__":
    prepare(Path(sys.argv[1]), Path(sys.argv[2]))
