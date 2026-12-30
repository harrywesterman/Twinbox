"""Validate the guest enrollment boundary before invoking NetBird."""

import base64
import http.server
import importlib.util
import json
import os
import shutil
import ssl
import subprocess
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

SPEC = importlib.util.spec_from_file_location(
    "enroll", Path(__file__).resolve().parents[1] / "workplace/dawo/enroll.py"
)
enroll = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(enroll)
UPDATE_SPEC = importlib.util.spec_from_file_location(
    "fleet_update", Path(__file__).resolve().parents[1] / "workplace/dawo/fleet_update.py"
)
fleet_update = importlib.util.module_from_spec(UPDATE_SPEC)
UPDATE_SPEC.loader.exec_module(fleet_update)


def test_enrollment_rejects_unsafe_requests():
    request = {
        "peer": "2001:db8::1",
        "managementUrl": "https://netbird.example.org",
        "setupKey": "one-use-key",
        "hostname": "twinbox-dawo-0123456789abcdef",
    }
    assert enroll.validate(request)[1:] == (
        request["managementUrl"],
        request["setupKey"],
        request["hostname"],
    )
    for field, value in (
        ("peer", "not-an-address"),
        ("managementUrl", "http://netbird.example.org"),
        ("managementUrl", "https://user:password@netbird.example.org"),
        ("setupKey", "bad\nkey"),
        ("hostname", "../other"),
    ):
        with pytest.raises(ValueError):
            enroll.validate({**request, field: value})


def test_fleet_credentials_are_private_and_available_to_git(tmp_path):
    sextant = {
        "fleetRepoUrl": "https://sextant.example.org/fleet.git",
        "tag": "twinbox-dawo-0123456789abcdef",
        "credential": "test:token",
    }
    netrc, credentials = enroll.write_fleet_credentials(tmp_path, sextant)
    assert netrc.stat().st_mode & 0o777 == 0o600
    assert credentials.stat().st_mode & 0o777 == 0o600
    result = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=sextant.example.org\n\n",
        text=True,
        capture_output=True,
        check=True,
        env={
            **os.environ,
            "HOME": str(tmp_path),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "credential.helper",
            "GIT_CONFIG_VALUE_0": f"store --file={credentials}",
            "GIT_TERMINAL_PROMPT": "0",
        },
    )
    assert f"username={sextant['tag']}" in result.stdout
    assert "password=test:token" in result.stdout


@pytest.mark.parametrize("with_proxy", [False, True])
def test_initial_enrollment_also_configures_owner_and_fleet(tmp_path, monkeypatch, with_proxy):
    runtime = tmp_path / "run"
    runtime.mkdir()
    request = {
        "peer": "192.0.2.1",
        "peers": ["192.0.2.1"],
        "setupKey": "one-use-key",
        "managementUrl": "https://netbird.example.org",
        "hostname": "twinbox-dawo-0123456789abcdef",
        "sextant": {
            "url": "https://sextant.example.org",
            "fleetRepoUrl": "https://sextant.example.org/fleet.git",
            "tag": "twinbox-dawo-0123456789abcdef",
            "branch": "main",
            "credential": "test-token",
        },
    }
    if with_proxy:
        request["viewerProxy"] = {"host": "vm.example.org", "secret": "a" * 64}
        monkeypatch.setattr(enroll.pwd, "getpwnam", lambda _: SimpleNamespace(pw_uid=1000))
        monkeypatch.setattr(enroll.os, "chown", lambda *args: None)
    (runtime / "request.json").write_text(json.dumps(request))
    paths = {
        "/run/twinbox": runtime,
        "/var/lib/twinbox": tmp_path / "state",
        "/var/lib/sextant-agent": tmp_path / "sextant",
        "/etc/twinbox/peer.json": tmp_path / "etc/peer.json",
    }
    monkeypatch.setattr(enroll, "Path", lambda value: paths.get(value, Path(value)))
    calls = []

    def run(command, **_kwargs):
        calls.append(command)
        if command[:2] == ["netbird", "status"]:
            return SimpleNamespace(
                returncode=0, stdout='{"netbirdIp":"192.0.2.2/24","fqdn":"vm.netbird.example"}'
            )
        if command[:2] == ["git", "ls-remote"]:
            return SimpleNamespace(returncode=0, stdout="a" * 40 + "\trefs/heads/main\n")
        return SimpleNamespace(returncode=1 if "is-active" in command else 0)

    monkeypatch.setattr(enroll.subprocess, "run", run)
    enroll.main()
    assert any(command[:2] == ["netbird", "up"] for command in calls)
    assert any(command[0] == "systemd-run" for command in calls)
    assert any("?rev=" + "a" * 40 in argument for command in calls for argument in command)
    assert any("--setenv=PATH=/run/current-system/sw/bin" in command for command in calls)
    assert json.loads((tmp_path / "etc/peer.json").read_text())["peers"] == request["peers"]
    assert (
        json.loads((tmp_path / "etc/peer.json").read_text())["authority"]
        == "vm.netbird.example:7443"
    )
    assert (tmp_path / "etc").stat().st_mode & 0o777 == 0o755
    assert (tmp_path / "etc/peer.json").stat().st_mode & 0o777 == (0o600 if with_proxy else 0o644)
    if with_proxy:
        assert (
            json.loads((tmp_path / "etc/peer.json").read_text())["proxy"] == request["viewerProxy"]
        )
    assert (tmp_path / "sextant/credential").read_text() == "test-token"
    fleet = tmp_path / "state/fleet"
    assert fleet.stat().st_mode & 0o777 == 0o700
    assert (fleet / "fleet.netrc").stat().st_mode & 0o777 == 0o600
    assert json.loads((fleet / "fleet.json").read_text())["tag"] == request["hostname"]
    assert not (runtime / "request.json").exists()
    assert not (runtime / "setup-key").exists()


def test_fleet_update_checks_revision_and_only_marks_success(tmp_path, monkeypatch):
    metadata = {
        "repoUrl": "https://sextant.example.org/fleet.git",
        "tag": "twinbox-dawo-0123456789abcdef",
        "branch": "main",
    }
    (tmp_path / "fleet.json").write_text(json.dumps(metadata))
    revision = "a" * 40
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return SimpleNamespace(stdout=revision + "\trefs/heads/main\n")

    monkeypatch.setattr(fleet_update.subprocess, "run", run)
    fleet_update.update(tmp_path)
    assert calls[0][0][:3] == ["git", "ls-remote", "--exit-code"]
    assert calls[1][0] == [
        "nixos-rebuild",
        "switch",
        "--flake",
        f"git+{metadata['repoUrl']}?rev={revision}#{metadata['tag']}",
    ]
    assert str(tmp_path / "fleet.netrc") in calls[1][1]["env"]["NIX_CONFIG"]
    fleet_update.update(tmp_path)
    assert len(calls) == 3
    (tmp_path / "revision").unlink()

    def fail_build(command, **kwargs):
        if command[0] == "nixos-rebuild":
            raise subprocess.CalledProcessError(1, command)
        return run(command, **kwargs)

    monkeypatch.setattr(fleet_update.subprocess, "run", fail_build)
    with pytest.raises(subprocess.CalledProcessError):
        fleet_update.update(tmp_path)
    assert not (tmp_path / "revision").exists()


@pytest.mark.parametrize(
    "change",
    [
        {"repoUrl": "http://sextant.example.org/fleet.git"},
        {"repoUrl": "https://user@sextant.example.org/fleet.git"},
        {"tag": "../other"},
        {"branch": "main;command"},
    ],
)
def test_fleet_update_rejects_unsafe_metadata(tmp_path, change):
    metadata = {
        "repoUrl": "https://sextant.example.org/fleet.git",
        "tag": "twinbox-dawo-0123456789abcdef",
        "branch": "main",
        **change,
    }
    (tmp_path / "fleet.json").write_text(json.dumps(metadata))
    with pytest.raises(ValueError):
        fleet_update.update(tmp_path)


def test_fleet_update_reads_authenticated_git_after_restart(tmp_path, monkeypatch):
    if not shutil.which("openssl") or not shutil.which("git"):
        pytest.skip("Git and OpenSSL are required")
    cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        check=True,
        capture_output=True,
    )
    source = tmp_path / "source"
    subprocess.run(["git", "init", "-b", "main", str(source)], check=True, capture_output=True)
    (source / "fleet.json").write_text("{}")
    subprocess.run(["git", "-C", str(source), "add", "."], check=True)
    subprocess.run(
        [
            "git",
            "-C",
            str(source),
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "-m",
            "Fleet",
        ],
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "clone", "--bare", str(source), str(tmp_path / "fleet.git")],
        check=True,
        capture_output=True,
    )
    subprocess.run(["git", "-C", str(tmp_path / "fleet.git"), "update-server-info"], check=True)
    tag = "twinbox-dawo-0123456789abcdef"
    credential = "test:token"
    authorization = "Basic " + base64.b64encode(f"{tag}:{credential}".encode()).decode()

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(tmp_path), **kwargs)

        def do_GET(self):
            if self.headers.get("Authorization") != authorization:
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="fleet"')
                self.end_headers()
                return
            super().do_GET()

        def log_message(self, *_args):
            pass

    server = http.server.ThreadingHTTPServer(("localhost", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        repo = f"https://localhost:{server.server_port}/fleet.git"
        directory = tmp_path / "state"
        enroll.fleet_directory(
            directory,
            {
                "fleetRepoUrl": repo,
                "tag": tag,
                "branch": "main",
                "credential": credential,
            },
        )
        binary = tmp_path / "nixos-rebuild"
        binary.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$TEST_REBUILD_ARGS"\n')
        binary.chmod(0o755)
        args = tmp_path / "args"
        monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
        monkeypatch.setenv("GIT_SSL_NO_VERIFY", "1")
        monkeypatch.setenv("TEST_REBUILD_ARGS", str(args))
        fleet_update.update(directory / "fleet")
        revision = (directory / "fleet/revision").read_text()
        assert args.read_text().splitlines() == [
            "switch",
            "--flake",
            f"git+{repo}?rev={revision}#{tag}",
        ]
        args.unlink()
        fleet_update.update(directory / "fleet")
        assert not args.exists()
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
