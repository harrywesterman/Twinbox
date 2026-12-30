"""Serve a Tailremote session to the NetBird peer assigned to this VM."""

import http.client
import http.server
import hmac
import ipaddress
import json
import os
import re
import subprocess
import threading
from urllib.parse import urlsplit


def allowed_path(path):
    route = urlsplit(path).path
    if not route.startswith("/") or route.startswith("//") or "%" in route or ".." in route:
        return False
    if not route.startswith("/api/"):
        return route != "/api" and not route.startswith(("/T/", "/t/"))
    return route in {
        "/api/status",
        "/api/offer",
        "/api/displays",
        "/api/displays/virtual/mode",
        "/api/clipboard",
        "/api/drop-target",
        "/api/files/download",
        "/api/files/upload",
    } or route.startswith(("/api/sessions/", "/api/displays/"))


def authorized(peer, host, origin, allowed_peer, authority):
    try:
        same_peer = ipaddress.ip_address(peer) == ipaddress.ip_address(allowed_peer)
    except ValueError:
        return False
    return same_peer and host == authority and origin in (None, "http://" + authority)


def proxy_authorized(host, origin, supplied, proxy):
    return bool(
        proxy
        and proxy.get("secret")
        and re.fullmatch(r"[a-f0-9]{64}", supplied or "")
        and host == proxy.get("host")
        and origin in (None, "https://" + proxy["host"])
        and hmac.compare_digest(supplied or "", proxy["secret"])
    )


class Gateway(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def proxy(self):
        server = self.server
        try:
            with open(os.environ["TWINBOX_PEER_CONFIG"], encoding="utf-8") as file:
                config = json.load(file)
        except (OSError, ValueError):
            self.send_error(503)
            return
        via_proxy = proxy_authorized(
            self.headers.get("Host"),
            self.headers.get("Origin"),
            self.headers.get("X-Twinbox-Viewer"),
            config.get("proxy"),
        )
        if not via_proxy and not any(
            authorized(
                self.client_address[0],
                self.headers.get("Host"),
                self.headers.get("Origin"),
                peer,
                config.get("authority", server.authority),
            )
            for peer in config["peers"]
        ):
            self.send_error(403)
            return
        if not allowed_path(self.path):
            self.send_error(403)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400)
            return
        if length < 0 or length > 16 * 1024 * 1024 or self.headers.get("Transfer-Encoding"):
            self.send_error(413)
            return
        headers = {
            key: value
            for key, value in self.headers.items()
            if key.lower() in ("content-type", "origin", "accept", "host", "range")
            and not (via_proxy and key.lower() in ("host", "origin"))
        }
        if via_proxy:
            headers["Host"] = config["authority"]
            if self.headers.get("Origin"):
                headers["Origin"] = "http://" + config["authority"]
        headers["Cookie"] = "tr_auth=" + server.token
        connection = http.client.HTTPConnection("localhost", server.upstream, timeout=60)
        try:
            connection.request(self.command, self.path, self.rfile.read(length), headers)
            response = connection.getresponse()
            body = response.read()
            if self.path.split("?")[0] == "/api/status" and response.status == 200:
                status = json.loads(body)
                status.pop("direct", None)
                status.pop("url", None)
                body = json.dumps(status).encode()
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() in ("content-type", "cache-control", "content-range"):
                    self.send_header(key, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (OSError, ValueError, http.client.HTTPException):
            self.send_error(502)
        finally:
            connection.close()

    do_GET = proxy
    do_POST = proxy
    do_DELETE = proxy


def main():
    # The provisioner supplies addresses resolved from the owner's NetBird peer.
    with open(os.environ["TWINBOX_PEER_CONFIG"], encoding="utf-8") as file:
        config = json.load(file)
    bind = str(ipaddress.ip_address(config["bind"]))
    process = subprocess.Popen(
        [
            os.environ["TAILREMOTE"],
            "up",
            "--direct",
            "--no-serve",
            "--web-dir",
            os.environ["TAILREMOTE_WEB"],
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        token = None
        for line in process.stdout:
            if "Auth Token:" in line:
                token = line.split("Auth Token:", 1)[1].strip()
                break
        if not token:
            raise RuntimeError("Tailremote did not start")
        threading.Thread(target=lambda: process.stdout.read(), daemon=True).start()
        with http.server.ThreadingHTTPServer((bind, config["port"]), Gateway) as server:
            server.authority = config["authority"]
            server.upstream = 7442
            server.token = token
            server.serve_forever()
    finally:
        process.terminate()
        process.wait()


if __name__ == "__main__":
    main()
