"""Update a personal VM from its authenticated, validated Sextant fleet."""

import json
import os
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit


def update(directory):
    metadata = json.loads((directory / "fleet.json").read_text())
    repo, tag, branch = (metadata[key] for key in ("repoUrl", "tag", "branch"))
    url = urlsplit(repo)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
        or not re.fullmatch(r"twinbox-dawo-[a-f0-9]{16}", tag)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", branch)
    ):
        raise ValueError("Invalid fleet configuration")
    env = {
        **os.environ,
        "GIT_CONFIG_COUNT": "1",
        "GIT_CONFIG_KEY_0": "credential.helper",
        "GIT_CONFIG_VALUE_0": "store --file=" + str(directory / "git-credentials"),
        "GIT_TERMINAL_PROMPT": "0",
        "NIX_CONFIG": "experimental-features = nix-command flakes\nnetrc-file = "
        + str(directory / "fleet.netrc"),
    }
    result = subprocess.run(
        ["git", "ls-remote", "--exit-code", repo, "refs/heads/" + branch],
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )
    revision = result.stdout.split()[0]
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("Invalid fleet revision")
    marker = directory / "revision"
    if marker.exists() and marker.read_text() == revision:
        return
    subprocess.run(
        ["nixos-rebuild", "switch", "--flake", f"git+{repo}?rev={revision}#{tag}"],
        check=True,
        env=env,
    )
    marker.write_text(revision)


if __name__ == "__main__":
    update(Path("/var/lib/twinbox/fleet"))
