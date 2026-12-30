#!/usr/bin/env python3
"""Validate a site bootstrap and prepare private files for the DAWO VM installer."""

import argparse
import json
import os
import re
import ssl
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote, urlsplit


def https_url(value):
    if not isinstance(value, str):
        raise ValueError("Missing HTTPS URL")
    url = urlsplit(value)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
    ):
        raise ValueError("Invalid HTTPS URL")
    return value.rstrip("/")


def required(value):
    if not isinstance(value, str) or not value.strip() or "\n" in value or "\r" in value:
        raise ValueError("Missing or invalid bootstrap field")
    return value


def prepare(seed, zone):
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", zone):
        raise ValueError("Invalid cluster zone")
    runtime = seed["runtime"]
    pve, bird, sextant = (runtime[key] for key in ("proxmox", "netbird", "sextant"))
    for item in (pve, bird, sextant):
        https_url(item["url"])
        required(item["token"])
    https_url(bird["managementUrl"])
    required(pve["node"])
    if type(pve["template"]) is not int or pve["template"] <= 0:
        raise ValueError("Invalid Proxmox template ID")
    if sextant["url"].rstrip("/") != f"https://sextant.{zone}":
        raise ValueError("Sextant URL must match the cluster zone")
    if sextant["fleetRepoUrl"] != f"https://sextant.{zone}/fleet.git":
        raise ValueError("Invalid Sextant fleet repository")
    if sextant.get("hardware") != "vm" or sextant.get("branch", "main") != "main":
        raise ValueError("VM fleet must use hardware vm and branch main")
    if not sextant.get("apiUrl"):
        raise ValueError("Cluster Sextant API URL required")
    if sextant.get("apiUrl"):
        api = urlsplit(sextant["apiUrl"])
        if (
            api.scheme != "http"
            or not (api.hostname or "").endswith(".svc.cluster.local")
            or api.username
            or api.password
            or api.path not in ("", "/")
            or api.query
            or api.fragment
        ):
            raise ValueError("Invalid cluster Sextant API URL")
    client = required(seed["oidcClientId"])
    if not re.fullmatch(r"[A-Za-z0-9_-]+", client):
        raise ValueError("Invalid OIDC client ID")
    group = required(seed["netbirdAdminGroupId"])
    if not re.fullmatch(r"[A-Za-z0-9_-]+", group):
        raise ValueError("Invalid NetBird group ID")
    workspace_group = required(bird.get("workspaceGroupId"))
    if not re.fullmatch(r"[A-Za-z0-9_-]+", workspace_group) or workspace_group == group:
        raise ValueError("Invalid workspace group")
    secrets = seed["sextantSecrets"]
    for key in (
        "SEXTANT_API_TOKEN",
        "SEXTANT_CHECKIN_TOKEN",
        "SEXTANT_SESSION_KEY",
        "SEXTANT_OIDC_CLIENT_SECRET",
        "SEXTANT_SECRET_KEY",
    ):
        required(secrets.get(key))
    if secrets["SEXTANT_API_TOKEN"] != sextant["token"]:
        raise ValueError("Sextant API tokens do not match")
    import base64

    try:
        if len(base64.b64decode(secrets["SEXTANT_SECRET_KEY"], validate=True)) != 32:
            raise ValueError("Invalid Sextant encryption key")
    except (ValueError, TypeError) as error:
        raise ValueError("Invalid Sextant encryption key") from error
    fleet = seed["fleetNetrc"]
    if (
        not isinstance(fleet, str)
        or not re.search(r"\bmachine\s+\S+", fleet)
        or not re.search(r"\bpassword\s+\S+", fleet)
    ):
        raise ValueError("Invalid fleet netrc")
    ca = seed.get("ca")
    if ca is not None and (not isinstance(ca, str) or "-----BEGIN CERTIFICATE-----" not in ca):
        raise ValueError("Invalid CA certificate")
    return runtime, secrets, {"netrc": fleet}, client, group, ca


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def check_services(runtime, group, ca=None, check_template=True):
    context = ssl.create_default_context(cadata=ca) if ca else ssl.create_default_context()
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=context))

    def get(url, authorization):
        request = urllib.request.Request(url, headers={"Authorization": authorization})
        try:
            with opener.open(request, timeout=30) as response:
                return json.load(response)
        except (OSError, ValueError, urllib.error.URLError) as error:
            raise ValueError("DAWO prerequisite API unavailable or unauthorized") from error

    bird = runtime["netbird"]
    groups = get(bird["url"].rstrip("/") + "/api/groups", "Token " + bird["token"])
    if not isinstance(groups, list) or not all(
        any(item.get("id") == identifier for item in groups)
        for identifier in (group, bird["workspaceGroupId"])
    ):
        raise ValueError("NetBird administration group not found")
    if check_template:
        pve = runtime["proxmox"]
        node = quote(pve["node"], safe="")
        config = get(
            f"{pve['url'].rstrip('/')}/api2/json/nodes/{node}/qemu/{pve['template']}/config",
            "PVEAPIToken=" + pve["token"],
        )
        if not isinstance(config.get("data"), dict) or config["data"].get("template") != 1:
            raise ValueError("Selected Proxmox VM is not a template")


def verify_proxy(runtime, groups, zone, ca=None):
    context = ssl.create_default_context(cadata=ca) if ca else ssl.create_default_context()
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=context))
    bird = runtime["netbird"]
    request = urllib.request.Request(
        bird["url"].rstrip("/") + "/api/reverse-proxies/services",
        headers={"Authorization": "Token " + bird["token"]},
    )
    with opener.open(request, timeout=30) as response:
        services = json.load(response)
    if not isinstance(services, list):
        raise ValueError("Invalid NetBird proxy response")
    matches = [
        service
        for service in services
        if service.get("name") == "sextant" and service.get("domain") == f"sextant.{zone}"
    ]
    if len(matches) != 1 or not matches[0].get("enabled") or not matches[0].get("private"):
        raise ValueError("Sextant proxy is not private and enabled")
    if set(matches[0].get("access_groups") or []) != set(groups):
        raise ValueError("Sextant proxy access groups do not match")


def render_manifest(text, zone, client, organization=None):
    repo = os.environ.get("TWINBOX_GIT_REPO_URL", "https://github.com/harrywesterman/Twinbox.git")
    revision = os.environ.get("TWINBOX_GIT_TARGET_REVISION", "main")
    https_url(repo)
    if not re.fullmatch(r"[A-Za-z0-9._/-]+", revision):
        raise ValueError("Invalid Twinbox revision")
    text = re.sub(
        r"(?m)^([ \t]*(?:- )?repoURL: )https://github\.com/harrywesterman/Twinbox\.git\n([ \t]*targetRevision: )main$",
        lambda match: match[1] + repo + "\n" + match[2] + revision,
        text,
    )
    if organization:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]+", organization):
            raise ValueError("Invalid Forgejo organization")
        text = text.replace("twinbox-dawo-fleet", organization)
        text = text.replace(
            "targetRevision: 6cf0b6be76c4c7431ff04929e7ed57be185422bb",
            "targetRevision: dawo-sextant-4e91a08e",
        )
    return text.replace("__ZONE_NAME__", zone).replace("__SEXTANT_OIDC_CLIENT_ID__", client)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=Path, required=True)
    parser.add_argument("--zone", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--validate-only", action="store_true")
    parser.add_argument("--before-import", action="store_true")
    parser.add_argument("--verify-proxy", action="store_true")
    args = parser.parse_args()
    try:
        seed = json.loads(args.seed.read_text())
        runtime, secrets, fleet, client, group, ca = prepare(seed, args.zone)
        if args.validate_only:
            return
        if args.before_import:
            check_services(runtime, group, ca, check_template=False)
            return
        if args.verify_proxy:
            verify_proxy(runtime, [group, runtime["netbird"]["workspaceGroupId"]], args.zone, ca)
            return
        check_services(runtime, group, ca)
        for name, value in (
            ("runtime", {"TWINBOX_WORKPLACE_CONFIG_JSON": json.dumps(runtime)}),
            ("sextant", secrets),
            ("fleet", fleet),
        ):
            (args.output / (name + ".json")).write_text(json.dumps(value))
        if ca:
            (args.output / "ca.json").write_text(json.dumps({"ca.crt": ca}))
        root = Path(__file__).resolve().parents[2]
        for name in ("dawo-workplace-secrets", "dawo-sextant"):
            manifest = (root / "gitops/apps" / (name + ".yaml")).read_text()
            manifest = render_manifest(manifest, args.zone, client, seed.get("forgejoOrganization"))
            (args.output / (name + ".yaml")).write_text(manifest)
        if seed.get("forgejoOrganization"):
            import base64

            def encode(value):
                return base64.b64encode(value.encode()).decode()

            credentials = {
                "apiVersion": "v1",
                "kind": "Secret",
                "metadata": {
                    "name": seed["forgejoOrganization"],
                    "namespace": "argocd",
                    "labels": {"argocd.argoproj.io/secret-type": "repo-creds"},
                },
                "type": "Opaque",
                "data": {
                    "url": encode(f"https://forgejo.{args.zone}/{seed['forgejoOrganization']}"),
                    "username": encode(seed["forgejoUser"]),
                    "password": encode(seed["forgejoToken"]),
                },
            }
            (args.output / "argocd-repo-creds.json").write_text(json.dumps(credentials))
        (args.output / "group").write_text(group)
        (args.output / "workspace-group").write_text(runtime["netbird"]["workspaceGroupId"])
    except (KeyError, TypeError, ValueError, OSError):
        # Do not expose credentials or HTTP response bodies in job logs.
        parser.exit(
            1, "DAWO bootstrap validation failed. Check the OpenBao seed and API connectivity.\n"
        )


if __name__ == "__main__":
    main()
