import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createWorkspaceManager,
  canRebindUnprovisioned,
  decodeDexUserId,
  matchDexUser,
  matchVerifiedUser,
  ownerPeers,
  workspacePeers,
  workspaceName,
} from "../workplace-vms.mjs";

test("only an unprovisioned failed creation can be rebound", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workplace-rebind-"));
  try {
    const subject = "alice";
    const state = {
      name: workspaceName(subject),
      subject,
      userId: "old",
      status: "error",
      pendingAction: "create",
      error: "No connected NetBird peer for this account",
    };
    assert.equal(canRebindUnprovisioned(state, subject), true);
    for (const change of [
      { vmid: 123 },
      { keyId: "key" },
      { status: "ready" },
      { pendingAction: "delete" },
      { subject: "bob" },
    ]) {
      assert.equal(canRebindUnprovisioned({ ...state, ...change }, subject), false);
    }
    await fs.writeFile(
      path.join(directory, workspaceName(subject) + ".json"),
      JSON.stringify(state)
    );
    const manager = createWorkspaceManager({ config: { proxmox: { node: "test" } }, directory });
    assert.equal((await manager.readForUser(subject, "new")).userId, "new");
    assert.equal((await manager.read(subject)).userId, "old");
    await fs.writeFile(
      path.join(directory, workspaceName(subject) + ".json"),
      JSON.stringify({ ...state, vmid: 123 })
    );
    assert.equal((await manager.readForUser(subject, "new")).userId, "old");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("Dex identity requires the exact trusted issuer, connector and active subject", () => {
  const encode = (subject, connector) => {
    const a = Buffer.from(subject);
    const b = Buffer.from(connector);
    return Buffer.concat([Buffer.from([10, a.length]), a, Buffer.from([18, b.length]), b])
      .toString("base64")
      .replace(/=+$/, "");
  };
  const provider = {
    id: "connector",
    type: "oidc",
    issuer: "https://auth.example/application/o/netbird/",
  };
  const user = {
    id: encode("alice-sub", "connector"),
    idp_id: "connector",
    status: "active",
    email: "",
  };
  assert.deepEqual(decodeDexUserId(user.id), { subject: "alice-sub", connector: "connector" });
  assert.equal(matchDexUser([user], [provider], "alice-sub", provider.issuer), user.id);
  assert.equal(matchDexUser([user], [provider], "bob-sub", provider.issuer), "");
  assert.equal(matchDexUser([user], [provider], "alice-sub", "https://other.example/"), "");
  assert.equal(
    matchDexUser([{ ...user, idp_id: "other" }], [provider], "alice-sub", provider.issuer),
    ""
  );
  assert.equal(matchDexUser([user, user], [provider], "alice-sub", provider.issuer), "");
  for (const flags of [
    { is_blocked: true },
    { is_service_user: true },
    { pending_approval: true },
    { status: "invited" },
  ]) {
    assert.equal(
      matchDexUser([{ ...user, ...flags }], [provider], "alice-sub", provider.issuer),
      ""
    );
  }
  assert.equal(decodeDexUserId(user.id + "AAAA"), null);
  assert.equal(decodeDexUserId("not a dex id"), null);
});

test("workspace names and NetBird peers are bound to the identity", () => {
  assert.equal(workspaceName("alice"), workspaceName("alice"));
  assert.notEqual(workspaceName("alice"), workspaceName("bob"));
  assert.deepEqual(ownerPeers([{ user_id: "bob", connected: true, ip: "peer" }], "alice"), []);
});

test("workspace peer selection requires the VM group and matching peer name", () => {
  const peers = [
    { id: "vm", name: "workspace", hostname: "system-host", connected: true },
    { id: "other", name: "workspace", connected: true },
  ];
  const group = { name: "workspace-vm", peers: [{ id: "vm" }] };
  assert.deepEqual(workspacePeers(peers, group, "workspace"), [peers[0]]);
  assert.deepEqual(workspacePeers(peers, { ...group, name: "other-vm" }, "workspace"), []);
  assert.deepEqual(workspacePeers(peers, undefined, "workspace"), []);
});

test("verified email mapping requires one active regular NetBird user", () => {
  const alice = { id: "alice-id", email: "Alice@example.org", status: "active" };
  assert.equal(matchVerifiedUser([alice], " alice@example.org "), "alice-id");
  assert.equal(matchVerifiedUser([alice], ""), "");
  assert.equal(matchVerifiedUser([alice, { ...alice, id: "other" }], alice.email), "");
  assert.equal(matchVerifiedUser([{ ...alice, is_service_user: true }], alice.email), "");
  assert.equal(matchVerifiedUser([{ ...alice, is_blocked: true }], alice.email), "");
  assert.equal(matchVerifiedUser([{ ...alice, pending_approval: true }], alice.email), "");
  assert.equal(matchVerifiedUser([{ ...alice, status: "invited" }], alice.email), "");
});

test("create, start, stop and delete only the owner's workspace", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workplace-test-"));
  const peers = [{ id: "alice-peer", user_id: "alice-id", connected: true, ip: "192.0.2.1" }];
  const groups = [{ id: "workspace-group", name: "workspaces", peers: [] }];
  const policies = [];
  const services = [];
  const devices = [];
  const guestRequests = [];
  const guestCommands = [];
  const setupKeys = [];
  let vm = null;
  let taskPolls = 0;
  let switchRestarted = false;
  const fetcher = async (url, options) => {
    if (url.includes("/api2/") && options.method === "POST") {
      assert.notEqual(options.body, undefined);
    }
    if (url.includes("/api/v1/"))
      assert.equal(new URL(url).hostname, "sextant.sextant.svc.cluster.local");
    const route = new URL(url).pathname;
    const method = options.method;
    const body = options.body ? JSON.parse(options.body) : {};
    let data;
    if (route.endsWith("/devices") && method === "GET") data = devices;
    else if (route.endsWith("/devices") && method === "POST") {
      devices.push(body);
      data = { credential: "device-credential" };
    } else if (route.endsWith("/cluster/resources")) data = vm ? [vm] : [];
    else if (route.endsWith("/cluster/nextid")) data = 123;
    else if (route.endsWith("/clone")) {
      assert.equal(body.pool, "dawo");
      vm = { name: body.name, vmid: 123 };
      data = "task";
    } else if (route.endsWith("/status") && route.includes("/tasks/")) {
      taskPolls++;
      data = taskPolls <= 301 ? { status: "running" } : { status: "stopped", exitstatus: "OK" };
    } else if (route.endsWith("/config")) data = vm;
    else if (route.endsWith("/status/current")) data = { status: vm.status || "stopped" };
    else if (route.endsWith("/status/start")) {
      vm.status = "running";
      data = "task";
    } else if (route.endsWith("/status/shutdown")) {
      assert.equal(body.forceStop, 0);
      vm.status = "stopped";
      data = "task";
    } else if (route.endsWith("/agent/ping")) data = {};
    else if (route.endsWith("/agent/file-write")) {
      const request = JSON.parse(body.content);
      guestRequests.push(request);
      if (request.setupKey) {
        peers.push({
          id: "vm-peer",
          name: vm.name,
          hostname: "system-host",
          connected: true,
          ip: "192.0.2.2",
          dns_label: "vm.netbird.example",
        });
        const group = groups.find((entry) => entry.name === vm.name + "-vm");
        group.peers = [{ id: "vm-peer" }];
      }
      data = {};
    } else if (route.endsWith("/agent/exec")) {
      guestCommands.push(body.command);
      if (body.command.includes("restart")) switchRestarted = true;
      data = { pid: 1 };
    } else if (route.endsWith("/agent/exec-status")) {
      const command = guestCommands.at(-1);
      data = {
        exited: true,
        exitcode: command.includes("is-active") && !switchRestarted ? 3 : 0,
      };
    } else if (route.endsWith("/peers")) data = peers;
    else if (route.endsWith("/reverse-proxies/domains"))
      data = [{ type: "free", domain: "example.org", validated: true, supports_private: true }];
    else if (route.endsWith("/reverse-proxies/services") && method === "GET") data = services;
    else if (route.endsWith("/reverse-proxies/services") && method === "POST") {
      data = { id: "viewer", ...body };
      services.push(data);
    } else if (route.includes("/reverse-proxies/services/") && method === "DELETE") {
      services.length = 0;
      data = {};
    } else if (route.endsWith("/groups") && method === "GET") data = groups;
    else if (route.endsWith("/groups") && method === "POST") {
      data = { id: String(groups.length), ...body };
      groups.push(data);
    } else if (route.includes("/groups/") && method === "PUT") {
      const group = groups.find((entry) => route.endsWith("/" + entry.id));
      if (group) group.peers = body.peers;
      data = {};
    } else if (route.endsWith("/policies") && method === "GET") data = policies;
    else if (route.endsWith("/policies") && method === "POST") {
      data = { id: "policy", ...body };
      policies.push(data);
    } else if (route.endsWith("/setup-keys")) {
      setupKeys.push(body);
      data = { id: "key", key: "temporary" };
    } else if (method === "DELETE") {
      if (route.endsWith("/123")) vm = null;
      data = {};
    } else throw new Error("Unexpected route " + route);
    return { ok: true, json: async () => ({ data }) };
  };
  const unwrap = async (url, options) => {
    const response = await fetcher(url, options);
    if (url.includes("/api/") && !url.includes("/api2/")) {
      const payload = await response.json();
      return { ...response, json: async () => payload.data };
    }
    return response;
  };
  const manager = createWorkspaceManager({
    config: {
      proxmox: {
        url: "https://pve.example",
        token: "test",
        node: "node",
        template: 100,
        pool: "dawo",
      },
      netbird: {
        url: "https://bird.example",
        managementUrl: "https://bird.example",
        token: "test",
        workspaceGroupId: "workspace-group",
      },
      sextant: {
        url: "https://sextant.example",
        apiUrl: "http://sextant.sextant.svc.cluster.local",
        token: "test",
        hardware: "vm",
      },
    },
    directory,
    fetcher: unwrap,
    sleep: async () => {},
  });
  try {
    await manager.operate("alice", "alice-id", "create");
    await manager.idle();
    assert.equal((await manager.read("alice")).status, "ready");
    const workspace = await manager.read("alice");
    assert.deepEqual(setupKeys[0].auto_groups, [workspace.targetGroup, "workspace-group"]);
    assert.deepEqual(groups[0].peers, ["vm-peer"]);
    assert.equal(workspace.url, "https://" + workspace.name + ".example.org/");
    assert.equal(services[0].private, true);
    assert.deepEqual(services[0].access_groups, [workspace.sourceGroup]);
    assert.equal(guestRequests.at(-1).viewerProxy.secret, workspace.viewerProxy.secret);
    assert.ok(taskPolls > 301);
    assert.ok(guestCommands.some((command) => command.includes("set-environment")));
    assert.ok(guestCommands.some((command) => command.includes("restart")));
    assert.equal(policies[0].rules[0].bidirectional, false);
    assert.deepEqual(policies[0].rules[0].ports, ["7443"]);
    assert.equal(policies[0].rules[1].protocol, "udp");
    const saved = await fs.readFile(path.join(directory, workspaceName("alice") + ".json"), "utf8");
    assert.doesNotMatch(saved, /temporary|device-credential/);
    await assert.rejects(manager.operate("alice", "bob-id", "delete"), /identity/);
    assert.equal(await manager.read("bob"), null);
    peers[0].ip = "192.0.2.3";
    await manager.reconcile();
    await manager.idle();
    assert.deepEqual((await manager.read("alice")).peerAddresses, ["192.0.2.3"]);
    assert.deepEqual(guestRequests.at(-1).peers, ["192.0.2.3"]);
    for (const [action, status] of [
      ["stop", "stopped"],
      ["start", "running"],
    ]) {
      await manager.operate("alice", "alice-id", action);
      await manager.idle();
      assert.equal((await manager.read("alice")).status, status);
    }
    await manager.operate("alice", "alice-id", "delete");
    await manager.idle();
    assert.equal(await manager.read("alice"), null);
    assert.equal(services.length, 0);
    assert.equal(vm, null);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
