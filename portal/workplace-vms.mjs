import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers";
import { URL } from "node:url";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const segment = (value) => encodeURIComponent(String(value));

export function workspaceName(subject) {
  return "twinbox-dawo-" + crypto.createHash("sha256").update(subject).digest("hex").slice(0, 16);
}

export function ownerPeers(peers, userId) {
  if (!userId) return [];
  return peers.filter((peer) => peer.user_id === userId && peer.connected && peer.ip);
}

export function workspacePeers(peers, group, name) {
  if (!Array.isArray(peers) || !Array.isArray(group?.peers) || group.name !== name + "-vm")
    return [];
  const members = new Set(group.peers.map((peer) => (typeof peer === "string" ? peer : peer.id)));
  return peers.filter(
    (peer) => members.has(peer.id) && (peer.name === name || peer.hostname === name)
  );
}

export function canRebindUnprovisioned(state, subject) {
  const allowed = new Set(["name", "subject", "userId", "status", "pendingAction", "error"]);
  return Boolean(
    state &&
    state.subject === subject &&
    state.name === workspaceName(subject) &&
    state.status === "error" &&
    state.pendingAction === "create" &&
    state.error === "No connected NetBird peer for this account" &&
    Object.keys(state).every((key) => allowed.has(key))
  );
}

export function matchVerifiedUser(users, email) {
  if (!Array.isArray(users) || typeof email !== "string" || !email.trim()) return "";
  const matches = users.filter(
    (user) =>
      user.is_service_user !== true &&
      typeof user.email === "string" &&
      user.email.trim().toLowerCase() === email.trim().toLowerCase()
  );
  if (matches.length !== 1) return "";
  const user = matches[0];
  if (user.is_blocked || user.pending_approval || user.status !== "active") return "";
  return typeof user.id === "string" ? user.id.trim() : "";
}

// NetBird's embedded Dex uses a base64-encoded protobuf containing the
// upstream subject and connector ID. Only accept its canonical two-field form.
export function decodeDexUserId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(id) || id.length > 1024) return null;
  const bytes = Buffer.from(id, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== id.replace(/=+$/, "")) return null;
  let offset = 0;
  function field(tag) {
    if (bytes[offset++] !== tag) throw new Error("Invalid Dex ID");
    let length = 0;
    let shift = 0;
    let byte;
    do {
      if (offset >= bytes.length || shift > 14) throw new Error("Invalid Dex ID");
      byte = bytes[offset++];
      length |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    if (!length || offset + length > bytes.length) throw new Error("Invalid Dex ID");
    const value = bytes.subarray(offset, offset + length).toString("utf8");
    offset += length;
    return value;
  }
  try {
    const subject = field(10);
    const connector = field(18);
    return offset === bytes.length ? { subject, connector } : null;
  } catch {
    return null;
  }
}

export function matchDexUser(users, providers, subject, expectedIssuer) {
  if (!subject || !expectedIssuer || !Array.isArray(users) || !Array.isArray(providers)) return "";
  const normalize = (value) => String(value || "").replace(/\/$/, "");
  const trusted = providers.filter(
    (provider) =>
      provider.type === "oidc" && normalize(provider.issuer) === normalize(expectedIssuer)
  );
  if (trusted.length !== 1 || !trusted[0].id) return "";
  const matches = users.filter((user) => {
    const decoded = decodeDexUserId(user.id);
    return (
      decoded?.subject === subject &&
      decoded.connector === trusted[0].id &&
      user.idp_id === trusted[0].id
    );
  });
  if (matches.length !== 1) return "";
  const user = matches[0];
  return user.status === "active" &&
    !user.is_service_user &&
    !user.is_blocked &&
    !user.pending_approval
    ? user.id
    : "";
}

export function createWorkspaceManager({
  config,
  directory,
  portalIssuer,
  fetcher = globalThis.fetch,
  sleep = delay,
}) {
  let queue = Promise.resolve();
  const active = new Set();
  const filename = (subject) => path.join(directory, workspaceName(subject) + ".json");
  async function read(subject) {
    try {
      return JSON.parse(await fs.readFile(filename(subject), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  async function save(subject, state) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = filename(subject) + ".tmp";
    await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await fs.rename(temporary, filename(subject));
  }
  async function request(base, authorization, route, method = "GET", body, timeout = 30000) {
    const response = await fetcher(base.replace(/\/$/, "") + route, {
      method,
      headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: globalThis.AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error("External API request failed (" + response.status + ")");
    if (response.status === 204) return null;
    return response.json();
  }
  const pve = async (route, method, body) => {
    const result = await request(
      config.proxmox.url + "/api2/json",
      "PVEAPIToken=" + config.proxmox.token,
      route,
      method,
      method === "POST" && body === undefined ? {} : body
    );
    return result.data;
  };
  const bird = (route, method, body) =>
    request(config.netbird.url + "/api", "Token " + config.netbird.token, route, method, body);
  const sextant = (route, method = "GET", body) =>
    request(
      (config.sextant.apiUrl || config.sextant.url) + "/api/v1",
      "Bearer " + config.sextant.token,
      route,
      method,
      body,
      method === "GET" ? 30000 : 900000
    );
  const node = "/nodes/" + segment(config.proxmox.node);
  const vm = (state) => node + "/qemu/" + state.vmid;
  async function task(upid) {
    if (!upid) throw new Error("Missing Proxmox task");
    for (let attempt = 0; attempt < 900; attempt++) {
      const status = await pve(node + "/tasks/" + segment(upid) + "/status");
      if (status.status === "stopped") {
        if (status.exitstatus !== "OK") throw new Error("Proxmox task failed");
        return;
      }
      await sleep(2000);
    }
    throw new Error("Proxmox task timed out");
  }
  async function checkVm(state) {
    const current = await pve(vm(state) + "/config");
    if (current.name !== state.name || Number(state.vmid) === Number(config.proxmox.template)) {
      throw new Error("VM identity mismatch");
    }
  }
  async function guestCommand(state, command, allowFailure = false) {
    const result = await pve(vm(state) + "/agent/exec", "POST", {
      command,
    });
    for (let i = 0; i < 120; i++) {
      const status = await pve(vm(state) + "/agent/exec-status?pid=" + result.pid);
      if (status.exited) {
        if (status.exitcode !== 0 && !allowFailure) throw new Error("Guest enrollment failed");
        return status.exitcode;
      }
      await sleep(2000);
    }
    throw new Error("Guest enrollment timed out");
  }
  async function guest(state, requestBody) {
    if (requestBody.sextant) {
      // Older templates launch the fleet switch through systemd-run without a Git PATH.
      await guestCommand(state, [
        "/run/current-system/sw/bin/systemctl",
        "set-environment",
        "PATH=/run/current-system/sw/bin",
      ]);
    }
    await pve(vm(state) + "/agent/file-write", "POST", {
      file: "/run/twinbox/request.json",
      content: JSON.stringify(requestBody),
    });
    await guestCommand(state, [
      "/run/current-system/sw/bin/systemctl",
      "start",
      "twinbox-personal-enroll.service",
    ]);
  }
  async function waitGuest(state) {
    for (let i = 0; i < 120; i++) {
      try {
        await pve(vm(state) + "/agent/ping", "POST");
        return;
      } catch {
        await sleep(2000);
      }
    }
    throw new Error("Guest agent unavailable");
  }
  async function waitFleet(state) {
    let retries = 0;
    const systemctl = "/run/current-system/sw/bin/systemctl";
    const unit = "twinbox-fleet-switch.service";
    for (let attempt = 0; attempt < 360; attempt++) {
      if ((await guestCommand(state, [systemctl, "is-active", "--quiet", unit], true)) === 0)
        return;
      if ((await guestCommand(state, [systemctl, "is-failed", "--quiet", unit], true)) === 0) {
        if (retries++ >= 3) throw new Error("Sextant configuration switch failed");
        await sleep(30000);
        await guestCommand(state, [systemctl, "reset-failed", unit]);
        await guestCommand(state, [systemctl, "restart", "--no-block", unit]);
      }
      await sleep(5000);
    }
    throw new Error("Sextant configuration switch timed out");
  }
  async function ensureNetwork(state, userId) {
    const peers = await bird("/peers");
    const sources = ownerPeers(peers, userId);
    const groups = await bird("/groups");
    if (!sources.length) {
      const source = groups.find((entry) => entry.name === state.name + "-owner");
      if (source)
        await bird("/groups/" + segment(source.id), "PUT", { name: source.name, peers: [] });
      throw new Error("No connected NetBird peer for this account");
    }
    for (const [field, suffix, members] of [
      ["sourceGroup", "-owner", sources.map((peer) => peer.id)],
      ["targetGroup", "-vm", null],
    ]) {
      const name = state.name + suffix;
      let group = groups.find((entry) => entry.name === name);
      if (!group) group = await bird("/groups", "POST", { name, peers: members || [] });
      if (members) await bird("/groups/" + segment(group.id), "PUT", { name, peers: members });
      state[field] = group.id;
    }
    if (config.netbird.workspaceGroupId) {
      const shared = groups.find((entry) => entry.id === config.netbird.workspaceGroupId);
      if (!shared) throw new Error("Workspace NetBird group unavailable");
      const target = groups.find((entry) => entry.id === state.targetGroup);
      const members = (shared.peers || []).map((peer) =>
        typeof peer === "string" ? peer : peer.id
      );
      const missing = workspacePeers(peers, target, state.name)
        .map((peer) => peer.id)
        .filter((id) => !members.includes(id));
      if (missing.length) {
        await bird("/groups/" + segment(shared.id), "PUT", {
          name: shared.name,
          peers: [...members, ...missing],
        });
      }
    }
    const policies = await bird("/policies");
    const existing = policies.find((entry) => entry.name === state.name);
    if (!existing)
      await bird("/policies", "POST", {
        name: state.name,
        enabled: true,
        rules: [
          {
            name: state.name + "-viewer",
            enabled: true,
            action: "accept",
            bidirectional: false,
            protocol: "tcp",
            ports: ["7443"],
            sources: [state.sourceGroup],
            destinations: [state.targetGroup],
          },
          {
            name: state.name + "-webrtc",
            enabled: true,
            action: "accept",
            bidirectional: true,
            protocol: "udp",
            port_ranges: [{ start: 1024, end: 65535 }],
            sources: [state.sourceGroup],
            destinations: [state.targetGroup],
          },
        ],
      });
    state.peer = sources[0].ip;
    return sources;
  }
  async function enrollSextant(state, subject) {
    const devices = await sextant("/devices");
    const existing = devices.find((device) => device.tag === state.name);
    if (
      existing &&
      (existing.assignedUser !== subject || existing.hardware !== config.sextant.hardware)
    ) {
      throw new Error("Sextant device identity mismatch");
    }
    const result = existing
      ? await sextant("/devices/" + segment(state.name) + "/credential", "POST")
      : await sextant("/devices", "POST", {
          tag: state.name,
          hardware: config.sextant.hardware,
          class: "desktop",
          assignedUser: subject,
          groups: config.sextant.groups || [],
        });
    state.sextantEnrolled = true;
    await save(subject, state);
    if (!result.credential) throw new Error("Sextant credential unavailable");
    return {
      url: config.sextant.url,
      tag: state.name,
      branch: config.sextant.branch || "main",
      fleetRepoUrl: config.sextant.fleetRepoUrl,
      credential: result.credential,
    };
  }
  async function run(subject, userId, action, state) {
    if (action === "create") {
      state ||= { name: workspaceName(subject), subject, userId, status: "provisioning" };
      state.pendingAction = "create";
      await save(subject, state);
      await ensureNetwork(state, userId);
      await save(subject, state);
      const resources = await pve("/cluster/resources?type=vm");
      let existing = resources.find((entry) => entry.name === state.name);
      if (!existing) {
        state.vmid = Number(await pve("/cluster/nextid"));
        await save(subject, state);
        const upid = await pve(node + "/qemu/" + config.proxmox.template + "/clone", "POST", {
          newid: state.vmid,
          name: state.name,
          full: 1,
          ...(config.proxmox.pool ? { pool: config.proxmox.pool } : {}),
        });
        await task(upid);
      } else {
        if (Number(existing.vmid) !== Number(state.vmid)) throw new Error("VM name collision");
      }
      await checkVm(state);
      const current = await pve(vm(state) + "/status/current");
      if (current.status !== "running") await task(await pve(vm(state) + "/status/start", "POST"));
      await waitGuest(state);
      const sextantIdentity = await enrollSextant(state, subject);
      await save(subject, state);
      if (state.keyId) {
        await bird("/setup-keys/" + segment(state.keyId), "DELETE");
        delete state.keyId;
        await save(subject, state);
      }
      const key = await bird("/setup-keys", "POST", {
        name: state.name,
        type: "one-off",
        expires_in: 86400,
        usage_limit: 1,
        auto_groups: [
          state.targetGroup,
          ...(config.netbird.workspaceGroupId ? [config.netbird.workspaceGroupId] : []),
        ],
        ephemeral: false,
      });
      state.keyId = key.id;
      await save(subject, state);
      await guest(state, {
        setupKey: key.key,
        managementUrl: config.netbird.managementUrl,
        hostname: state.name,
        peer: state.peer,
        peers: (await ensureNetwork(state, userId)).map((p) => p.ip),
        sextant: sextantIdentity,
      });
      await waitFleet(state);
      const sources = await ensureNetwork(state, userId);
      state.peerAddresses = sources.map((p) => p.ip).sort();
      // Re-run enrollment after the fleet switch so the current module writes
      // the NetBird DNS authority even when the template used an older one.
      await guest(state, { peer: state.peer, peers: state.peerAddresses });
      await updateAddress(state, subject);
      await bird("/setup-keys/" + segment(state.keyId), "DELETE");
      delete state.keyId;
      delete state.pendingAction;
      state.status = "ready";
    } else {
      if (state.userId !== userId) throw new Error("Workspace identity changed");
      if (action !== "refresh") {
        state.pendingAction = action;
        await save(subject, state);
      }
      if (!state.vmDeleted && state.vmid) {
        const resources = await pve("/cluster/resources?type=vm");
        const exists = resources.some((entry) => Number(entry.vmid) === Number(state.vmid));
        if (exists) await checkVm(state);
        else if (action === "delete") state.vmDeleted = true;
        else throw new Error("Workspace VM not found");
      }
      if (action === "delete") {
        const services = await bird("/reverse-proxies/services");
        const viewer = services.find(
          (entry) =>
            entry.name === state.name && entry.domain === state.viewerProxy?.host && entry.private
        );
        if (viewer) await bird("/reverse-proxies/services/" + segment(viewer.id), "DELETE");
        if (!state.vmDeleted && state.vmid) {
          const current = await pve(vm(state) + "/status/current");
          if (current.status === "running")
            await task(
              await pve(vm(state) + "/status/shutdown", "POST", { timeout: 120, forceStop: 0 })
            );
          await task(await pve(vm(state) + "?purge=1&destroy-unreferenced-disks=1", "DELETE"));
          state.vmDeleted = true;
          await save(subject, state);
        }
        const policies = await bird("/policies");
        const policy = policies.find((entry) => entry.name === state.name);
        if (policy) await bird("/policies/" + segment(policy.id), "DELETE");
        const peers = await bird("/peers");
        const groups = await bird("/groups");
        const targetGroup = groups.find((entry) => entry.id === state.targetGroup);
        for (const peer of workspacePeers(peers, targetGroup, state.name)) {
          await bird("/peers/" + segment(peer.id), "DELETE");
        }
        for (const group of groups.filter((entry) =>
          [state.name + "-owner", state.name + "-vm"].includes(entry.name)
        )) {
          await bird("/groups/" + segment(group.id), "DELETE");
        }
        if (state.keyId) {
          await bird("/setup-keys/" + segment(state.keyId), "DELETE");
          delete state.keyId;
          await save(subject, state);
        }
        if (state.sextantEnrolled) {
          await sextant("/devices/" + segment(state.name), "DELETE");
          state.sextantEnrolled = false;
          await save(subject, state);
        }
        await fs.unlink(filename(subject));
        return;
      }
      if (action === "start" || action === "stop") {
        if (!state.vmid) throw new Error("Workspace VM not found");
        const current = await pve(vm(state) + "/status/current");
        const desired = action === "start" ? "running" : "stopped";
        if (current.status !== desired) {
          const endpoint = action === "stop" ? "shutdown" : "start";
          await task(
            await pve(
              vm(state) + "/status/" + endpoint,
              "POST",
              action === "stop" ? { timeout: 120, forceStop: 0 } : undefined
            )
          );
        }
        state.status = desired;
      }
      if (action === "refresh" && state.status !== "stopped") {
        const sources = await ensureNetwork(state, userId);
        const addresses = sources.map((p) => p.ip).sort();
        if (JSON.stringify(addresses) !== JSON.stringify(state.peerAddresses)) {
          await waitGuest(state);
          await guest(state, { peer: state.peer, peers: addresses });
          state.peerAddresses = addresses;
        }
        await updateAddress(state, subject);
        delete state.error;
      }
    }
    if (action !== "refresh") delete state.pendingAction;
    await save(subject, state);
  }
  async function updateAddress(state, subject) {
    const peers = await bird("/peers");
    const groups = await bird("/groups");
    const group = groups.find((entry) => entry.id === state.targetGroup);
    const targets = workspacePeers(peers, group, state.name).filter((peer) => peer.connected);
    const target = targets.length === 1 ? targets[0] : null;
    const hostname = String(target?.dns_label || "")
      .replace(/\.$/, "")
      .toLowerCase();
    if (
      !target?.id ||
      !/^[0-9.]+$/.test(target.ip || "") ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(hostname) ||
      !hostname.includes(".")
    )
      throw new Error("Workspace NetBird DNS name unavailable");
    const domains = await bird("/reverse-proxies/domains");
    const zones = domains.filter(
      (entry) => entry.type === "free" && entry.validated && entry.supports_private
    );
    if (zones.length !== 1 || !/^[a-z0-9][a-z0-9.-]+$/.test(zones[0].domain))
      throw new Error("NetBird private HTTPS domain unavailable");
    const host = state.name + "." + zones[0].domain;
    state.viewerProxy ||= { host, secret: crypto.randomBytes(32).toString("hex") };
    if (state.viewerProxy.host !== host) throw new Error("Workspace viewer domain changed");
    await save(subject, state);
    const services = await bird("/reverse-proxies/services");
    const existing = services.find((entry) => entry.name === state.name && entry.domain === host);
    if (existing && !existing.private) throw new Error("Workspace viewer service is not private");
    const payload = {
      name: state.name,
      domain: host,
      enabled: true,
      private: true,
      access_groups: [state.sourceGroup],
      mode: "http",
      pass_host_header: true,
      targets: [
        {
          target_type: "peer",
          target_id: target.id,
          host: target.ip,
          port: 7443,
          protocol: "http",
          enabled: true,
          options: { custom_headers: { "X-Twinbox-Viewer": state.viewerProxy.secret } },
        },
      ],
      auth: { bearer_auth: { enabled: false } },
    };
    if (!existing) {
      await bird("/reverse-proxies/services", "POST", payload);
    } else if (
      !state.viewerConfigured ||
      !existing.enabled ||
      JSON.stringify(existing.access_groups) !== JSON.stringify(payload.access_groups) ||
      existing.targets?.[0]?.target_id !== target.id ||
      existing.targets?.[0]?.host !== target.ip
    ) {
      await bird("/reverse-proxies/services/" + segment(existing.id), "PUT", payload);
    }
    const proxyConfigured = () =>
      guestCommand(
        state,
        ["/run/current-system/sw/bin/grep", "-q", '"proxy"', "/etc/twinbox/peer.json"],
        true
      );
    if (!state.viewerConfigured || (await proxyConfigured()) !== 0) {
      await waitGuest(state);
      await guest(state, {
        peer: state.peer,
        peers: state.peerAddresses,
        viewerProxy: state.viewerProxy,
      });
      if ((await proxyConfigured()) !== 0)
        throw new Error("Workspace viewer software update required");
      const systemctl = "/run/current-system/sw/bin/systemctl";
      await guestCommand(state, [systemctl, "--user", "-M", "workplace@", "daemon-reload"]);
      await guestCommand(state, [
        systemctl,
        "--user",
        "-M",
        "workplace@",
        "restart",
        "app-org.twinbox.TailRemote.service",
      ]);
      state.viewerConfigured = true;
    }
    state.url = "https://" + host + "/";
  }
  function schedule(subject, userId, action, state) {
    if (active.has(subject)) return false;
    active.add(subject);
    queue = queue
      .then(async () => {
        try {
          await run(subject, userId, action, state);
        } catch (error) {
          const failed = (await read(subject)) || state;
          if (failed) {
            failed.error = error.message;
            if (action !== "refresh") {
              failed.status = "error";
              failed.pendingAction = action;
            }
            await save(subject, failed);
          }
        } finally {
          active.delete(subject);
        }
      })
      .catch(() => active.delete(subject));
    return true;
  }
  async function operate(subject, userId, action) {
    if (!subject || !userId) throw new Error("NetBird identity is required");
    const state = await readForUser(subject, userId);
    if (active.has(subject)) return { ...state, busy: true };
    if (state && state.userId !== userId) throw new Error("Workspace identity changed");
    if (action === "create" && state && state.pendingAction !== "create") return state;
    if (action !== "create" && !state) throw new Error("Workspace not found");
    if (action !== "create" && action !== "delete" && state?.pendingAction === "create") {
      throw new Error("Workspace provisioning is incomplete");
    }
    if (!["create", "start", "stop", "delete", "refresh"].includes(action))
      throw new Error("Invalid action");
    if (state) delete state.error;
    schedule(subject, userId, action, state);
    return { ...state, status: action === "create" ? "provisioning" : action, busy: true };
  }
  async function readForUser(subject, userId) {
    const state = await read(subject);
    if (
      userId &&
      state &&
      state.userId !== userId &&
      !active.has(subject) &&
      canRebindUnprovisioned(state, subject)
    ) {
      // The old identity was recorded before any external resources were created.
      return { ...state, userId };
    }
    return state;
  }
  async function reconcile() {
    let files;
    try {
      files = await fs.readdir(directory);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      const state = JSON.parse(await fs.readFile(path.join(directory, file), "utf8"));
      if (!state.subject || !state.userId || active.has(state.subject)) continue;
      if (state.pendingAction && state.status !== "error") {
        schedule(state.subject, state.userId, state.pendingAction, state);
      } else if (state.status === "ready" || state.status === "running") {
        schedule(state.subject, state.userId, "refresh", state);
      }
    }
  }
  async function resolveUser(email, subject) {
    const users = await bird("/users?service_user=false");
    // Twinbox provisions the Authentik NetBird application with this slug.
    // An explicit issuer supports installations with a different slug.
    let expectedIssuer = config.netbird.oidcIssuer;
    if (!expectedIssuer && portalIssuer) {
      const portal = new URL(portalIssuer);
      if (portal.protocol === "https:" && /^\/application\/o\/[^/]+\/?$/.test(portal.pathname)) {
        expectedIssuer = new URL("/application/o/netbird/", portal).href;
      }
    }
    if (subject && expectedIssuer) {
      const providers = await bird("/identity-providers");
      return matchDexUser(users, providers, subject, expectedIssuer);
    }
    return matchVerifiedUser(users, email);
  }
  return {
    read,
    readForUser,
    operate,
    reconcile,
    resolveUser,
    busy: (subject) => active.has(subject),
    idle: () => queue,
  };
}
