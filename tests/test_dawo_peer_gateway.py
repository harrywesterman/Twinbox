"""Verify the boundary between the NetBird peer and the local remote desktop."""

import http.server
import importlib.util
import json
import socket
import threading
import urllib.error
import urllib.request
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "peer_gateway", Path(__file__).resolve().parents[1] / "workplace/dawo/peer_gateway.py"
)
gateway = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gateway)


def test_only_assigned_peer_and_expected_origin_are_allowed():
    assert gateway.authorized(
        "192.0.2.1", "vm.example", "http://vm.example", "192.0.2.1", "vm.example"
    )
    assert gateway.authorized("192.0.2.1", "vm.example", None, "192.0.2.1", "vm.example")
    assert not gateway.authorized("192.0.2.2", "vm.example", None, "192.0.2.1", "vm.example")
    assert not gateway.authorized("192.0.2.1", "other.example", None, "192.0.2.1", "vm.example")
    assert not gateway.authorized(
        "192.0.2.1", "vm.example", "http://other.example", "192.0.2.1", "vm.example"
    )
    assert not gateway.authorized("invalid", "vm.example", None, "192.0.2.1", "vm.example")


def test_gateway_exposes_only_viewer_routes():
    assert gateway.allowed_path("/")
    assert gateway.allowed_path("/api/offer")
    assert gateway.allowed_path("/api/sessions/session-id")
    for path in (
        "/api/auth",
        "/api/direct",
        "/api/update/install",
        "/T/token",
        "//other.example",
        "/api/../api/auth",
        "/%61pi/auth",
    ):
        assert not gateway.allowed_path(path)


def test_proxy_requires_secret_and_exact_https_origin():
    proxy = {"host": "vm.example.org", "secret": "a" * 64}
    assert gateway.proxy_authorized(proxy["host"], "https://vm.example.org", proxy["secret"], proxy)
    assert gateway.proxy_authorized(proxy["host"], None, proxy["secret"], proxy)
    assert not gateway.proxy_authorized(
        proxy["host"], "http://vm.example.org", proxy["secret"], proxy
    )
    assert not gateway.proxy_authorized("other.example.org", None, proxy["secret"], proxy)
    assert not gateway.proxy_authorized(proxy["host"], None, "b" * 64, proxy)
    assert not gateway.proxy_authorized(proxy["host"], None, "é", proxy)


def test_gateway_authenticates_and_hides_upstream_details(tmp_path, monkeypatch):
    class Upstream(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            assert self.headers["Cookie"] == "tr_auth=test-token"
            body = json.dumps(
                {"ready": True, "direct": {"token": "private"}, "url": "private"}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    address = socket.gethostbyname("localhost")
    upstream = http.server.ThreadingHTTPServer((address, 0), Upstream)
    proxy = http.server.ThreadingHTTPServer((address, 0), gateway.Gateway)
    authority = f"{address}:{proxy.server_port}"
    proxy.authority = authority
    proxy.upstream = upstream.server_port
    proxy.token = "test-token"
    config = tmp_path / "peers.json"
    config.write_text(json.dumps({"peers": [address]}))
    monkeypatch.setenv("TWINBOX_PEER_CONFIG", str(config))
    threads = [
        threading.Thread(target=server.serve_forever, daemon=True) for server in (upstream, proxy)
    ]
    for thread in threads:
        thread.start()
    try:
        url = f"http://{authority}/api/status"
        with urllib.request.urlopen(url, timeout=5) as response:
            assert json.load(response) == {"ready": True}
        request = urllib.request.Request(url, headers={"Origin": "https://other.example"})
        try:
            urllib.request.urlopen(request, timeout=5)
        except urllib.error.HTTPError as error:
            assert error.code == 403
        else:
            raise AssertionError("Unexpected access from another origin")
    finally:
        for server in (proxy, upstream):
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join()
