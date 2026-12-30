#!/usr/bin/env python3
"""Import a pinned DAWO image over a host-key-pinned SSH connection."""

import argparse
import hashlib
import json
import lzma
import os
import re
import shlex
import shutil
import ssl
import subprocess
import tempfile
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit


def validate_provision(seed):
    p = seed["templateProvision"]
    host = p["host"]
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*", host):
        raise ValueError("Invalid SSH host")
    if not re.fullmatch(r"[a-z_][a-z0-9_-]*", p["user"]):
        raise ValueError("Invalid SSH user")
    for key in ("storage", "bridge"):
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", p[key]):
            raise ValueError("Invalid Proxmox storage or bridge")
    if (
        type(seed["runtime"]["proxmox"]["template"]) is not int
        or seed["runtime"]["proxmox"]["template"] <= 0
    ):
        raise ValueError("Invalid template ID")
    if not re.fullmatch(r"[a-f0-9]{64}", p["sha256"]):
        raise ValueError("Invalid image checksum")
    if not isinstance(p["parts"], list) or not p["parts"]:
        raise ValueError("Missing image parts")
    for part in p["parts"]:
        url = urlsplit(part)
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username
            or url.password
            or url.fragment
        ):
            raise ValueError("Invalid image URL")
    if not p["knownHosts"].strip() or not p["sshKey"].strip():
        raise ValueError("Missing SSH credentials")
    return p


def run(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, **kwargs).stdout


def provision(seed, import_script):
    p = validate_provision(seed)
    vmid = seed["runtime"]["proxmox"]["template"]
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        key, known = tmp / "key", tmp / "known_hosts"
        key.write_text(p["sshKey"].rstrip() + "\n")
        known.write_text(p["knownHosts"].rstrip() + "\n")
        os.chmod(key, 0o600)
        options = [
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            f"UserKnownHostsFile={known}",
            "-o",
            "ConnectTimeout=15",
            "-i",
            str(key),
        ]
        destination = p["user"] + "@" + p["host"]
        ssh = ["ssh", *options, destination]
        if run([*ssh, "hostname -s"]).decode().strip() != seed["runtime"]["proxmox"]["node"]:
            raise ValueError("SSH host does not match the selected Proxmox node")
        # A previously imported template is reusable only with the same checksum marker.
        config = run([*ssh, f"qm config {vmid} 2>/dev/null || true"]).decode()
        marker = "twinbox-dawo-sha256-" + p["sha256"]
        if config:
            if not re.search(r"(?m)^template: 1$", config) or marker not in config:
                raise ValueError("VM ID already exists and does not match the pinned template")
            return
        compressed = tmp / "image.xz"
        digest = hashlib.sha256()
        with compressed.open("wb") as output:
            for part in p["parts"]:
                with urllib.request.urlopen(
                    part, timeout=120, context=ssl.create_default_context()
                ) as response:
                    while chunk := response.read(1024 * 1024):
                        digest.update(chunk)
                        output.write(chunk)
        if digest.hexdigest() != p["sha256"]:
            raise ValueError("Image checksum mismatch")
        raw = tmp / "image.raw"
        with lzma.open(compressed, "rb") as source, raw.open("wb") as output:
            shutil.copyfileobj(source, output, 1024 * 1024)
        remote_dir = run([*ssh, "mktemp -d"]).decode().strip()
        if not re.fullmatch(r"/tmp/tmp\.[a-zA-Z0-9]+", remote_dir):
            raise ValueError("Unexpected remote temporary directory")
        try:
            run(["scp", *options, str(raw), f"{destination}:{remote_dir}/image.raw"])
            command = " ".join(
                shlex.quote(str(arg))
                for arg in (
                    "bash",
                    "-s",
                    "--",
                    remote_dir + "/image.raw",
                    vmid,
                    p["storage"],
                    p["bridge"],
                )
            )
            run([*ssh, command], input=import_script.read_bytes())
            run(
                [
                    *ssh,
                    " ".join(
                        shlex.quote(str(arg))
                        for arg in ("qm", "set", str(vmid), "--description", marker)
                    ),
                ]
            )
        finally:
            run([*ssh, "rm -rf -- " + shlex.quote(remote_dir)])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=Path, required=True)
    parser.add_argument("--import-script", type=Path, required=True)
    args = parser.parse_args()
    try:
        seed = json.loads(args.seed.read_text())
        if "templateProvision" in seed:
            provision(seed, args.import_script)
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError, lzma.LZMAError):
        parser.exit(
            1, "DAWO template provisioning failed. Check SSH, image checksum and Proxmox state.\n"
        )


if __name__ == "__main__":
    main()
