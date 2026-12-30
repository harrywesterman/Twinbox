#!/usr/bin/env python3
"""Prepare persistent, randomly generated DAWO site credentials before provisioning."""

import argparse
import base64
import hashlib
import json
import re
import secrets
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit


def initialize(seed, zone):
    runtime = seed["runtime"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", zone):
        raise ValueError("Invalid zone")
    release = seed["releaseRevision"]
    if not re.fullmatch(r"[a-f0-9]{40}", release):
        raise ValueError("Invalid release revision")
    for service in ("proxmox", "netbird"):
        config = runtime[service]
        for key in ("url", "managementUrl") if service == "netbird" else ("url",):
            url = urlsplit(config[key])
            if (
                url.scheme != "https"
                or not url.hostname
                or url.username
                or url.password
                or url.query
                or url.fragment
            ):
                raise ValueError("Invalid service URL")
        if not isinstance(config["token"], str) or not config["token"].strip():
            raise ValueError("Missing service token")
    pve = runtime["proxmox"]
    if (
        not isinstance(pve["node"], str)
        or not pve["node"].strip()
        or type(pve["template"]) is not int
        or pve["template"] <= 0
    ):
        raise ValueError("Invalid Proxmox configuration")
    if not isinstance(seed.get("netbirdAdminGroupId"), str) or not re.fullmatch(
        r"[A-Za-z0-9_-]+", seed["netbirdAdminGroupId"]
    ):
        raise ValueError("Invalid NetBird admin group")
    provision = seed.get("templateProvision")
    if provision is not None and provision.get("imageReleaseRevision") != release:
        base = f"https://github.com/harrywesterman/Twinbox/releases/download/dawo-vm-{release}"
        with urllib.request.urlopen(base + "/dawo-image-manifest.json", timeout=60) as response:
            manifest = json.load(response)
        if (
            manifest.get("revision") != release
            or not re.fullmatch(r"[a-f0-9]{64}", manifest.get("sha256", ""))
            or not manifest.get("parts")
            or not all(
                re.fullmatch(r"dawo\.raw\.xz\.part-\d{3}", part) for part in manifest["parts"]
            )
        ):
            raise ValueError("Invalid image release manifest")
        provision["sha256"] = manifest["sha256"]
        provision["parts"] = [base + "/" + part for part in manifest["parts"]]
        provision["imageReleaseRevision"] = release
    suffix = hashlib.sha256(zone.encode()).hexdigest()[:12]
    seed.setdefault("forgejoOrganization", "twinbox-dawo-" + suffix)
    seed.setdefault("forgejoUser", "dawo-bot-" + suffix)
    seed.setdefault("forgejoBotPassword", secrets.token_urlsafe(36))
    seed.setdefault("oidcClientId", secrets.token_hex(16))
    values = seed.setdefault("sextantSecrets", {})
    for key in (
        "SEXTANT_API_TOKEN",
        "SEXTANT_CHECKIN_TOKEN",
        "SEXTANT_SESSION_KEY",
        "SEXTANT_OIDC_CLIENT_SECRET",
    ):
        values.setdefault(key, secrets.token_hex(32))
    values.setdefault("SEXTANT_SECRET_KEY", base64.b64encode(secrets.token_bytes(32)).decode())
    sextant = runtime.setdefault("sextant", {})
    sextant.update(
        {
            "url": f"https://sextant.{zone}",
            "apiUrl": "http://sextant.sextant.svc.cluster.local",
            "fleetRepoUrl": f"https://sextant.{zone}/fleet.git",
            "token": values["SEXTANT_API_TOKEN"],
            "hardware": "vm",
            "branch": "main",
        }
    )
    return seed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=Path, required=True)
    parser.add_argument("--zone", required=True)
    args = parser.parse_args()
    try:
        seed = initialize(json.loads(args.seed.read_text()), args.zone)
        args.seed.write_text(json.dumps(seed))
    except (ValueError, KeyError, TypeError, OSError):
        parser.exit(1, "Invalid DAWO site configuration.\n")


if __name__ == "__main__":
    main()
