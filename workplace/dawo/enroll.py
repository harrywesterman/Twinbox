"""Initialize a cloned personal VM from a root-only guest-agent request."""

import ipaddress
import json
import os
import pwd
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import quote, urlsplit


def validate(request):
    peer = str(ipaddress.ip_address(request["peer"]))
    url = urlsplit(request["managementUrl"])
    if url.scheme != "https" or not url.netloc or url.username or url.password:
        raise ValueError("Invalid NetBird management URL")
    key = request["setupKey"]
    if not isinstance(key, str) or not key or "\n" in key:
        raise ValueError("Invalid setup key")
    hostname = request["hostname"]
    if not re.fullmatch(r"twinbox-dawo-[a-f0-9]{16}", hostname):
        raise ValueError("Invalid hostname")
    return peer, request["managementUrl"], key, hostname


def write_fleet_credentials(runtime, sextant):
    repo = urlsplit(sextant["fleetRepoUrl"])
    if repo.scheme != "https" or not repo.hostname or repo.username or repo.password:
        raise ValueError("Invalid fleet repository URL")
    if not re.fullmatch(r"twinbox-dawo-[a-f0-9]{16}", sextant["tag"]):
        raise ValueError("Invalid Sextant tag")
    netrc = runtime / "fleet.netrc"
    netrc.write_text(
        f"machine {repo.hostname} login {sextant['tag']} password {sextant['credential']}\n"
    )
    netrc.chmod(0o600)
    git_netrc = runtime / ".netrc"
    if not git_netrc.exists():
        git_netrc.symlink_to(netrc)
    git_credentials = runtime / "git-credentials"
    username = quote(sextant["tag"], safe="")
    password = quote(sextant["credential"], safe="")
    git_credentials.write_text(f"https://{username}:{password}@{repo.netloc}\n")
    git_credentials.chmod(0o600)
    return netrc, git_credentials


def fleet_directory(state, sextant):
    directory = state / "fleet"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    netrc, credentials = write_fleet_credentials(directory, sextant)
    metadata = directory / "fleet.json"
    metadata.write_text(
        json.dumps(
            {
                "repoUrl": sextant["fleetRepoUrl"],
                "tag": sextant["tag"],
                "branch": sextant["branch"],
            }
        )
    )
    metadata.chmod(0o600)
    return netrc, credentials


def fleet_revision(sextant, credentials):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", sextant["branch"]):
        raise ValueError("Invalid fleet branch")
    env = {
        **os.environ,
        "GIT_CONFIG_COUNT": "1",
        "GIT_CONFIG_KEY_0": "credential.helper",
        "GIT_CONFIG_VALUE_0": "store --file=" + str(credentials),
        "GIT_TERMINAL_PROMPT": "0",
    }
    result = subprocess.run(
        [
            "git",
            "ls-remote",
            "--exit-code",
            sextant["fleetRepoUrl"],
            "refs/heads/" + sextant["branch"],
        ],
        check=True,
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    fields = result.stdout.split()
    if len(fields) != 2 or not re.fullmatch(r"[a-f0-9]{40}", fields[0]):
        raise ValueError("Invalid fleet revision")
    if fields[1] != "refs/heads/" + sextant["branch"]:
        raise ValueError("Unexpected fleet branch")
    return fields[0]


def main():
    os.umask(0o077)
    runtime = Path("/run/twinbox")
    state = Path("/var/lib/twinbox")
    state.mkdir(parents=True, exist_ok=True)
    request_path = runtime / "request.json"
    if request_path.exists():
        request = json.loads(request_path.read_text())
        if "setupKey" in request:
            peer, management, key, hostname = validate(request)
            key_path = runtime / "setup-key"
            key_path.write_text(key)
            try:
                subprocess.run(
                    [
                        "netbird",
                        "up",
                        "--management-url",
                        management,
                        "--hostname",
                        hostname,
                        "--setup-key-file",
                        str(key_path),
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=120,
                )
            finally:
                key_path.unlink(missing_ok=True)
        if "peer" in request:
            peer = str(ipaddress.ip_address(request["peer"]))
        peers = [str(ipaddress.ip_address(value)) for value in request.get("peers", [peer])]
        if not peers:
            raise ValueError("No authorized peers")
        owner = {"peers": peers}
        if "viewerProxy" in request:
            proxy = request["viewerProxy"]
            if not re.fullmatch(r"[a-z0-9][a-z0-9.-]+", proxy.get("host", "")) or not re.fullmatch(
                r"[a-f0-9]{64}", proxy.get("secret", "")
            ):
                raise ValueError("Invalid viewer proxy")
            owner["proxy"] = proxy
        elif (state / "owner.json").exists():
            previous = json.loads((state / "owner.json").read_text())
            if previous.get("proxy"):
                owner["proxy"] = previous["proxy"]
        (state / "owner.json").write_text(json.dumps(owner))
        if "sextant" in request:
            sextant = request["sextant"]
            if urlsplit(sextant["url"]).scheme != "https":
                raise ValueError("Invalid Sextant URL")
            directory = Path("/var/lib/sextant-agent")
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            (directory / "credential").write_text(sextant["credential"])
            (directory / "joined.json").write_text(
                json.dumps(
                    {
                        "tag": sextant["tag"],
                        "url": sextant["url"],
                        "branch": sextant["branch"],
                    }
                )
            )
            subprocess.run(
                ["systemctl", "start", "sextant-agent.service"],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=60,
            )
            if sextant.get("fleetRepoUrl"):
                netrc, git_credentials = fleet_directory(state, sextant)
                switch = subprocess.run(
                    ["systemctl", "is-active", "--quiet", "twinbox-fleet-switch.service"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                if switch.returncode != 0:
                    revision = fleet_revision(sextant, git_credentials)
                    subprocess.run(
                        ["systemctl", "reset-failed", "twinbox-fleet-switch.service"],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    subprocess.run(
                        [
                            "systemd-run",
                            "--no-block",
                            "--unit=twinbox-fleet-switch",
                            "--property=Type=oneshot",
                            "--remain-after-exit",
                            "--setenv=PATH=/run/current-system/sw/bin",
                            "--setenv=HOME=/root",
                            "--setenv=GIT_CONFIG_COUNT=1",
                            "--setenv=GIT_CONFIG_KEY_0=credential.helper",
                            "--setenv=GIT_CONFIG_VALUE_0=store --file=" + str(git_credentials),
                            "--setenv=GIT_TERMINAL_PROMPT=0",
                            "--setenv=NIX_CONFIG=experimental-features = nix-command flakes\nnetrc-file = "
                            + str(netrc),
                            "/run/current-system/sw/bin/nixos-rebuild",
                            "switch",
                            "--flake",
                            "git+"
                            + sextant["fleetRepoUrl"]
                            + "?rev="
                            + revision
                            + "#"
                            + sextant["tag"],
                        ],
                        check=True,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
        request_path.unlink()
    if not (state / "owner.json").exists():
        return
    owner = json.loads((state / "owner.json").read_text())
    peers = owner["peers"]
    for _ in range(60):
        result = subprocess.run(["netbird", "status", "--json"], capture_output=True, text=True)
        if result.returncode == 0:
            status = json.loads(result.stdout)
            address = status.get("netbirdIp", "").split("/")[0]
            if address:
                address = str(ipaddress.ip_address(address))
                hostname = status.get("fqdn", "").rstrip(".").lower()
                if (
                    not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", hostname)
                    or "." not in hostname
                ):
                    time.sleep(2)
                    continue
                config = {
                    "bind": address,
                    "peers": peers,
                    "port": 7443,
                    "authority": f"{hostname}:7443",
                }
                if owner.get("proxy"):
                    config["proxy"] = owner["proxy"]
                target = Path("/etc/twinbox/peer.json")
                target.parent.mkdir(parents=True, exist_ok=True)
                # The gateway runs as the workplace user. The enrollment umask
                # is 077, so mkdir alone would leave this directory root-only.
                target.parent.chmod(0o755)
                temporary = target.with_suffix(".tmp")
                temporary.write_text(json.dumps(config))
                if owner.get("proxy"):
                    os.chown(temporary, pwd.getpwnam("workplace").pw_uid, -1)
                    temporary.chmod(0o600)
                else:
                    temporary.chmod(0o644)
                temporary.replace(target)
                return
        time.sleep(2)
    raise RuntimeError("NetBird did not assign an address")


if __name__ == "__main__":
    main()
