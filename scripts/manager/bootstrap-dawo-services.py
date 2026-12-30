#!/usr/bin/env python3
"""Provision isolated NetBird and Forgejo resources for a DAWO VM site."""

import argparse
import base64
import hashlib
import io
import json
import os
import re
import subprocess
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

SEXTANT_REV = "4e91a08e246cc305d01e370c8a45f7e8930f604c"
SEXTANT_SHA = "d331ec921d10224667d493c819503063b7867350b0678d6d8144458461c34898"
MIRROR_TAG = "dawo-sextant-4e91a08e"
FORGE = "http://forgejo:3000/api/v1"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def api(base, auth, path, method="GET", data=None, missing=False):
    request = urllib.request.Request(
        base.rstrip("/") + path,
        data=json.dumps(data).encode() if data is not None else None,
        headers={"Authorization": auth, "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=60) as response:
            body = response.read()
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        if missing and error.code == 404:
            return None
        raise ValueError(f"Service API returned HTTP {error.code}") from error


def basic(user, password):
    return "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()


def download(url, checksum):
    with urllib.request.urlopen(url, timeout=120) as response:
        data = response.read(64 * 1024 * 1024 + 1)
    if len(data) > 64 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != checksum:
        raise ValueError("Source archive checksum mismatch")
    return data


def git(work, args, user, password):
    with tempfile.TemporaryDirectory() as directory:
        askpass = Path(directory) / "askpass"
        askpass.write_text(
            '#!/bin/sh\ncase "$1" in *Username*) printf "%s" "$DAWO_GIT_USER";; *) printf "%s" "$DAWO_GIT_PASSWORD";; esac\n'
        )
        askpass.chmod(0o700)
        env = {
            **os.environ,
            "GIT_ASKPASS": str(askpass),
            "GIT_TERMINAL_PROMPT": "0",
            "DAWO_GIT_USER": user,
            "DAWO_GIT_PASSWORD": password,
            "GIT_AUTHOR_NAME": "Twinbox DAWO",
            "GIT_AUTHOR_EMAIL": "dawo@localhost",
            "GIT_COMMITTER_NAME": "Twinbox DAWO",
            "GIT_COMMITTER_EMAIL": "dawo@localhost",
            "GIT_AUTHOR_DATE": "2025-01-01T00:00:00Z",
            "GIT_COMMITTER_DATE": "2025-01-01T00:00:00Z",
        }
        return subprocess.run(
            ["git", "-c", "credential.helper=", "-C", str(work), *args],
            env=env,
            check=True,
            capture_output=True,
            text=True,
            timeout=600,
        ).stdout


def initialize_repo(directory, files, remote, user, password, tag=None):
    """Only call for an empty remote. Never force-push or replace an existing branch."""
    for name, content in files.items():
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    git(directory, ["init", "-b", "main"], user, password)
    git(directory, ["add", "."], user, password)
    git(directory, ["commit", "-m", "Initialize Twinbox DAWO repository"], user, password)
    if tag:
        git(directory, ["tag", tag], user, password)
    git(directory, ["push", remote, "main", *([tag] if tag else [])], user, password)


def provision(seed, zone, admin):
    runtime = seed["runtime"]
    bird = runtime["netbird"]
    bird_url = bird["url"].rstrip("/") + "/api"
    auth = "Token " + bird["token"]
    groups = api(bird_url, auth, "/groups")
    admin_id = seed.get("netbirdAdminGroupId")
    if not any(group["id"] == admin_id for group in groups):
        raise ValueError("Configured NetBird admin group does not exist")
    name = seed["forgejoOrganization"] + "-workspaces"
    matches = [group for group in groups if group["name"] == name]
    if len(matches) > 1:
        raise ValueError("Ambiguous workspace group")
    group = (
        matches[0]
        if matches
        else api(bird_url, auth, "/groups", "POST", {"name": name, "peers": []})
    )
    bird["workspaceGroupId"] = group["id"]

    user, password, org = (
        seed[key] for key in ("forgejoUser", "forgejoBotPassword", "forgejoOrganization")
    )
    if not all(re.fullmatch(r"[a-z0-9][a-z0-9-]+", value) for value in (user, org)):
        raise ValueError("Invalid Forgejo identity")
    admin_auth = basic(admin["FORGEJO_ADMIN_USER"], admin["FORGEJO_ADMIN_PASSWORD"])
    bot_auth = basic(user, password)
    if api(FORGE, admin_auth, f"/users/{user}", missing=True) is None:
        api(
            FORGE,
            admin_auth,
            "/admin/users",
            "POST",
            {
                "username": user,
                "password": password,
                "email": f"{user}@{zone}",
                "must_change_password": False,
                "send_notify": False,
            },
        )
    if api(FORGE, bot_auth, "/user")["login"] != user:
        raise ValueError("Forgejo bot identity mismatch")
    if api(FORGE, admin_auth, f"/orgs/{org}", missing=True) is None:
        api(FORGE, admin_auth, "/orgs", "POST", {"username": org, "visibility": "private"})
    for repo in ("fleet", "dawo-sextant-upstream"):
        if api(FORGE, admin_auth, f"/repos/{org}/{repo}", missing=True) is None:
            api(
                FORGE,
                admin_auth,
                f"/orgs/{org}/repos",
                "POST",
                {
                    "name": repo,
                    "private": True,
                    "auto_init": False,
                },
            )
        api(
            FORGE,
            admin_auth,
            f"/repos/{org}/{repo}/collaborators/{user}",
            "PUT",
            {
                "permission": "write" if repo == "fleet" else "read",
            },
        )
    # Seed with the administrator, while the console receives only the scoped bot token.
    for repo in ("fleet", "dawo-sextant-upstream"):
        remote = f"http://forgejo:3000/{org}/{repo}.git"
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            refs = git(
                work,
                ["ls-remote", remote],
                admin["FORGEJO_ADMIN_USER"],
                admin["FORGEJO_ADMIN_PASSWORD"],
            )
            if refs.strip():
                if repo == "dawo-sextant-upstream" and f"refs/tags/{MIRROR_TAG}" not in refs:
                    raise ValueError("Existing upstream mirror lacks the pinned tag")
                if repo == "fleet":
                    git(
                        work, ["init"], admin["FORGEJO_ADMIN_USER"], admin["FORGEJO_ADMIN_PASSWORD"]
                    )
                    git(
                        work,
                        ["fetch", "--depth", "1", remote, "main"],
                        admin["FORGEJO_ADMIN_USER"],
                        admin["FORGEJO_ADMIN_PASSWORD"],
                    )
                    revision = git(
                        work,
                        ["show", "FETCH_HEAD:twinbox-revision"],
                        admin["FORGEJO_ADMIN_USER"],
                        admin["FORGEJO_ADMIN_PASSWORD"],
                    ).strip()
                    if revision != seed["releaseRevision"]:
                        raise ValueError("Existing fleet belongs to another release")
                continue
            if repo == "dawo-sextant-upstream":
                archive = download(
                    f"https://codeberg.org/DAWO/DAWO-Sextant/archive/{SEXTANT_REV}.tar.gz",
                    SEXTANT_SHA,
                )
                with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as source:
                    source.extractall(work, filter="data")
                files = Path(directory) / "dawo-sextant"
                initialize_repo(
                    files,
                    {},
                    remote,
                    admin["FORGEJO_ADMIN_USER"],
                    admin["FORGEJO_ADMIN_PASSWORD"],
                    MIRROR_TAG,
                )
            else:
                release = seed["releaseRevision"]
                if not re.fullmatch(r"[a-f0-9]{40}", release):
                    raise ValueError("Invalid release revision")
                base = (
                    f"https://github.com/harrywesterman/Twinbox/releases/download/dawo-vm-{release}"
                )
                with urllib.request.urlopen(
                    base + "/dawo-fleet-base.sha256", timeout=60
                ) as response:
                    checksum = response.read(128).decode().strip()
                if not re.fullmatch(r"[a-f0-9]{64}", checksum):
                    raise ValueError("Invalid fleet checksum")
                archive = download(base + "/dawo-fleet-base.tar.gz", checksum)
                expected = {
                    "catalog.json",
                    "flake.nix",
                    "flake.lock",
                    "fleet.json",
                    "hardware-profiles.json",
                    "twinbox-revision",
                }
                with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as source:
                    if {
                        member.name for member in source.getmembers() if member.isfile()
                    } != expected:
                        raise ValueError("Invalid fleet bundle")
                    files = {name: source.extractfile(name).read() for name in expected}
                if files["twinbox-revision"].decode().strip() != release:
                    raise ValueError("Fleet revision mismatch")
                for name in ("flake.nix", "fleet.json"):
                    files[name] = (
                        files[name]
                        .decode()
                        .replace("__PORTAL_URL__", f"https://portal.{zone}")
                        .replace("__NEXTCLOUD_URL__", f"https://nextcloud.{zone}")
                        .replace("__SEXTANT_URL__", f"https://sextant.{zone}")
                    ).encode()
                initialize_repo(
                    work,
                    files,
                    remote,
                    admin["FORGEJO_ADMIN_USER"],
                    admin["FORGEJO_ADMIN_PASSWORD"],
                )

    token = seed.get("forgejoToken")
    if token:
        identity = api(FORGE, "token " + token, "/user")
        if identity["login"] != user:
            raise ValueError("Forgejo token identity mismatch")
    else:
        tokens = api(FORGE, bot_auth, f"/users/{user}/tokens")
        for existing in tokens:
            if existing["name"] == "twinbox-dawo-fleet":
                api(FORGE, bot_auth, f"/users/{user}/tokens/{existing['id']}", "DELETE")
        token = api(
            FORGE,
            bot_auth,
            f"/users/{user}/tokens",
            "POST",
            {
                "name": "twinbox-dawo-fleet",
                "scopes": ["write:repository", "read:user"],
            },
        )["sha1"]
        seed["forgejoToken"] = token
    seed["fleetNetrc"] = f"machine forgejo.{zone} login {user} password {token}\n"
    return seed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=Path, required=True)
    parser.add_argument("--forgejo-admin", type=Path, required=True)
    parser.add_argument("--zone", required=True)
    args = parser.parse_args()
    try:
        seed = provision(
            json.loads(args.seed.read_text()), args.zone, json.loads(args.forgejo_admin.read_text())
        )
        args.seed.write_text(json.dumps(seed))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, tarfile.TarError):
        parser.exit(1, "DAWO service bootstrap failed. Check Forgejo, NetBird and the release.\n")


if __name__ == "__main__":
    main()
