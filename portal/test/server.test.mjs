import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { workplaceApiFixture } from "./fixtures/workplace-api.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "twinbox-portal-test-"));
const configPath = path.join(workspaceRoot, "portal-config.json");
const dataDir = path.join(workspaceRoot, "data");
const sessionSecret = "portal-test-secret";
const fakeState = {
  users: [],
  groups: [],
  webauthnDevices: [],
  nextUserId: 10,
  nextGroupId: 200,
};
const managerState = {
  jobs: new Map(),
  clusters: new Map(),
  upgrades: new Map(),
  nextJobId: 1,
};
const issuedAuthCodes = new Map();

let authentikSigningKey;
let authentikJwk;

function writePortalConfig(config) {
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function seedAuthentikState() {
  fakeState.users = [
    {
      pk: "1",
      username: "portal-admin",
      name: "Portal Admin",
      email: "admin@example.com",
      is_active: true,
      type: "internal",
    },
    {
      pk: "2",
      username: "alex",
      name: "Alex Example",
      email: "alex@example.com",
      is_active: true,
      type: "internal",
    },
    {
      pk: "3",
      username: "twinbox-automation",
      name: "Twinbox Automation",
      email: "",
      is_active: true,
      type: "service_account",
    },
  ];
  fakeState.groups = [
    {
      pk: "100",
      name: "employees",
      is_superuser: false,
      users: ["2"],
    },
    {
      pk: "101",
      name: "family",
      is_superuser: false,
      users: [],
    },
    {
      pk: "102",
      name: "admins",
      is_superuser: true,
      users: ["1"],
    },
    {
      pk: "103",
      name: "twinbox-automation-superusers",
      is_superuser: true,
      users: ["3"],
    },
  ];
  fakeState.webauthnDevices = [];
  fakeState.nextUserId = 10;
  fakeState.nextGroupId = 200;
}

function createSignedSessionCookie(session) {
  const body = Buffer.from(JSON.stringify(session)).toString("base64url");
  const signature = crypto.createHmac("sha256", sessionSecret).update(body).digest("base64url");
  return `twinbox_portal_session=${encodeURIComponent(`${body}.${signature}`)}`;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      resolve(text ? JSON.parse(text) : {});
    });
    req.on("error", reject);
  });
}

function readRequestText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

function sendNoContent(res) {
  res.statusCode = 204;
  res.end();
}

function findUser(userId) {
  return fakeState.users.find((user) => user.pk === String(userId));
}

function findGroup(groupId) {
  return fakeState.groups.find((group) => group.pk === String(groupId));
}

function cloneUser(user) {
  return JSON.parse(JSON.stringify(user));
}

function cloneGroup(group) {
  return JSON.parse(JSON.stringify(group));
}

function cloneJob(job) {
  return JSON.parse(JSON.stringify(job));
}

const authentikServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/api/v3/.well-known/openid-configuration") {
    sendJson(res, 200, {
      authorization_endpoint: `${authentikServerOrigin}/authorize`,
      token_endpoint: `${authentikServerOrigin}/token`,
      userinfo_endpoint: `${authentikServerOrigin}/userinfo`,
      jwks_uri: `${authentikServerOrigin}/jwks`,
      issuer: `${authentikServerOrigin}/api/v3`,
    });
    return;
  }

  if (req.method === "GET" && pathname === "/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri") || "";
    const state = url.searchParams.get("state") || "";
    const code = `code-${crypto.randomBytes(12).toString("hex")}`;

    issuedAuthCodes.set(code, {
      clientId: url.searchParams.get("client_id") || "",
      codeChallenge: url.searchParams.get("code_challenge") || "",
      nonce: url.searchParams.get("nonce") || "",
      redirectUri,
    });

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set("code", code);
    callbackUrl.searchParams.set("state", state);

    res.statusCode = 302;
    res.setHeader("Location", callbackUrl.toString());
    res.end();
    return;
  }

  if (req.method === "GET" && pathname === "/jwks") {
    sendJson(res, 200, { keys: [authentikJwk] });
    return;
  }

  if (req.method === "POST" && pathname === "/token") {
    const body = new URLSearchParams(await readRequestText(req));
    const code = body.get("code") || "";
    const record = issuedAuthCodes.get(code);

    if (!record) {
      sendJson(res, 400, { error: "invalid_grant" });
      return;
    }

    if (body.get("client_id") !== record.clientId) {
      sendJson(res, 400, { error: "invalid_client" });
      return;
    }

    if (body.get("redirect_uri") !== record.redirectUri) {
      sendJson(res, 400, { error: "invalid_redirect_uri" });
      return;
    }

    const codeVerifier = body.get("code_verifier") || "";
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    if (codeChallenge !== record.codeChallenge) {
      sendJson(res, 400, { error: "invalid_code_verifier" });
      return;
    }

    issuedAuthCodes.delete(code);

    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({
      sub: "portal-admin-1",
      name: "Portal Admin",
      email: "admin@example.com",
      email_verified: true,
      preferred_username: "portal-admin",
      groups: ["admins"],
      nonce: record.nonce,
    })
      .setProtectedHeader({ alg: "RS256", kid: authentikJwk.kid })
      .setIssuer(`${authentikServerOrigin}/api/v3`)
      .setAudience(record.clientId)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(authentikSigningKey);

    sendJson(res, 200, {
      access_token: "portal-access-token",
      id_token: idToken,
      token_type: "Bearer",
      expires_in: 300,
    });
    return;
  }

  if (req.method === "GET" && pathname === "/userinfo") {
    sendJson(res, 200, {
      sub: "portal-admin-1",
      name: "Portal Admin",
      email: "admin@example.com",
      preferred_username: "portal-admin",
      groups: ["admins"],
    });
    return;
  }

  if (req.headers.authorization !== "Bearer portal-token") {
    sendJson(res, 401, { error: "missing token" });
    return;
  }

  if (req.method === "GET" && pathname === "/api/v3/core/users/") {
    sendJson(res, 200, { results: fakeState.users.map((user) => cloneUser(user)) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/v3/core/users/") {
    const body = await readRequestBody(req);
    const newUser = {
      pk: String(fakeState.nextUserId),
      username: body.username,
      name: body.name,
      email: body.email || "",
      is_active: body.is_active !== false,
      type: "internal",
      attributes: body.attributes || {},
    };
    fakeState.nextUserId += 1;
    fakeState.users.push(newUser);
    sendJson(res, 201, cloneUser(newUser));
    return;
  }

  if (req.method === "GET" && /^\/api\/v3\/core\/users\/[^/]+\/$/.test(pathname)) {
    const userId = pathname.split("/").filter(Boolean).at(-1);
    const user = findUser(userId);
    if (!user) {
      sendJson(res, 404, { error: "user not found" });
      return;
    }
    sendJson(res, 200, cloneUser(user));
    return;
  }

  if (req.method === "PATCH" && /^\/api\/v3\/core\/users\/[^/]+\/$/.test(pathname)) {
    const userId = pathname.split("/").filter(Boolean).at(-1);
    const user = findUser(userId);
    if (!user) {
      sendJson(res, 404, { error: "user not found" });
      return;
    }
    const body = await readRequestBody(req);
    Object.assign(user, body);
    sendJson(res, 200, cloneUser(user));
    return;
  }

  if (req.method === "DELETE" && /^\/api\/v3\/core\/users\/[^/]+\/$/.test(pathname)) {
    const userId = pathname.split("/").filter(Boolean).at(-1);
    const user = findUser(userId);
    if (!user) {
      sendJson(res, 404, { error: "user not found" });
      return;
    }
    fakeState.users = fakeState.users.filter((entry) => entry.pk !== String(userId));
    fakeState.groups = fakeState.groups.map((group) => ({
      ...group,
      users: group.users.filter((entry) => entry !== String(userId)),
    }));
    sendNoContent(res);
    return;
  }

  if (req.method === "POST" && /^\/api\/v3\/core\/users\/[^/]+\/set_password\/$/.test(pathname)) {
    const userId = pathname.split("/").filter(Boolean).at(-2);
    const user = findUser(userId);
    if (!user) {
      sendJson(res, 404, { error: "user not found" });
      return;
    }
    const body = await readRequestBody(req);
    user.password = body.password;
    sendNoContent(res);
    return;
  }

  if (req.method === "GET" && pathname === "/api/v3/core/groups/") {
    sendJson(res, 200, { results: fakeState.groups.map((group) => cloneGroup(group)) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/v3/core/groups/") {
    const body = await readRequestBody(req);
    const newGroup = {
      pk: String(fakeState.nextGroupId),
      name: body.name,
      is_superuser: body.is_superuser === true,
      users: [],
    };
    fakeState.nextGroupId += 1;
    fakeState.groups.push(newGroup);
    sendJson(res, 201, cloneGroup(newGroup));
    return;
  }

  if (req.method === "GET" && /^\/api\/v3\/core\/groups\/[^/]+\/$/.test(pathname)) {
    const groupId = pathname.split("/").filter(Boolean).at(-1);
    const group = findGroup(groupId);
    if (!group) {
      sendJson(res, 404, { error: "group not found" });
      return;
    }
    sendJson(res, 200, cloneGroup(group));
    return;
  }

  if (req.method === "PATCH" && /^\/api\/v3\/core\/groups\/[^/]+\/$/.test(pathname)) {
    const groupId = pathname.split("/").filter(Boolean).at(-1);
    const group = findGroup(groupId);
    if (!group) {
      sendJson(res, 404, { error: "group not found" });
      return;
    }
    const body = await readRequestBody(req);
    Object.assign(group, body);
    sendJson(res, 200, cloneGroup(group));
    return;
  }

  if (req.method === "POST" && /^\/api\/v3\/core\/groups\/[^/]+\/add_user\/$/.test(pathname)) {
    const groupId = pathname.split("/").filter(Boolean).at(-2);
    const group = findGroup(groupId);
    const body = await readRequestBody(req);
    if (!group) {
      sendJson(res, 404, { error: "group not found" });
      return;
    }
    if (!group.users.includes(String(body.pk))) {
      group.users.push(String(body.pk));
    }
    sendNoContent(res);
    return;
  }

  if (req.method === "POST" && /^\/api\/v3\/core\/groups\/[^/]+\/remove_user\/$/.test(pathname)) {
    const groupId = pathname.split("/").filter(Boolean).at(-2);
    const group = findGroup(groupId);
    const body = await readRequestBody(req);
    if (!group) {
      sendJson(res, 404, { error: "group not found" });
      return;
    }
    group.users = group.users.filter((userId) => userId !== String(body.pk));
    sendNoContent(res);
    return;
  }

  if (req.method === "GET" && pathname === "/api/v3/authenticators/admin/webauthn/") {
    const userId = url.searchParams.get("user") || "";
    sendJson(res, 200, {
      results: fakeState.webauthnDevices.filter((device) => String(device.user) === userId),
    });
    return;
  }

  if (
    req.method === "DELETE" &&
    /^\/api\/v3\/authenticators\/admin\/webauthn\/[^/]+\/$/.test(pathname)
  ) {
    const deviceId = pathname.split("/").filter(Boolean).at(-1);
    fakeState.webauthnDevices = fakeState.webauthnDevices.filter(
      (device) => String(device.pk) !== String(deviceId)
    );
    sendNoContent(res);
    return;
  }

  sendJson(res, 404, { error: `Unhandled fake Authentik route: ${req.method} ${pathname}` });
});

const managerServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/api/apps/catalog") {
    sendJson(res, 200, {
      active_cluster: {
        id: "cluster-test",
        cluster_instance_id: "cluster-test-instance",
        slug: "tst",
        dns_domain: "example.com",
      },
      categories: [
        {
          id: "apps",
          title: "Apps",
          summary: "Install user-facing applications and collaboration tools.",
          order: 30,
          status: "ready",
          steps: [
            {
              id: "install-immich",
              title: "Install Immich",
              summary: "Photo and video library",
              description: "Immich is our first app test target.",
              app_state: "ready",
              placeholder: false,
              accent: "#ec4899",
              iconText: "I",
              latest_job: null,
              dependencies: [
                {
                  id: "install-longhorn-storage",
                  title: "Install Longhorn Storage",
                  state: "done",
                },
              ],
            },
            {
              id: "install-paperless",
              title: "Install Paperless",
              summary: "Document archive",
              description: "Placeholder app.",
              app_state: "planned",
              placeholder: true,
              accent: "#84cc16",
              iconText: "IP",
              latest_job: null,
              dependencies: [],
            },
          ],
        },
      ],
      bundles: [
        {
          id: "media",
          title: "Media",
          summary: "Photo and video tools",
          order: 10,
          apps: ["install-immich"],
        },
      ],
      errors: [],
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/clusters/cluster-test") {
    const cluster = managerState.clusters.get("cluster-test") || {
      id: "cluster-test",
      cluster_instance_id: "cluster-test-instance",
      slug: "tst",
      dns_domain: "example.com",
      observability_profile: "full",
      observability_status: "ready",
      observability_error: null,
      observability_last_job_id: null,
    };
    sendJson(res, 200, cluster);
    return;
  }

  if (req.method === "GET" && pathname === "/api/clusters/cluster-test/pressure") {
    sendJson(res, 200, {
      summary: {
        level: "very-busy",
        label: "Heel druk",
        percent: 96,
        generatedAt: "2026-08-23T18:15:00.000Z",
        degraded: false,
      },
      signals: [
        {
          id: "compute",
          label: "Rekenen",
          level: "very-busy",
          levelLabel: "Heel druk",
          percent: 96,
        },
      ],
      errors: [],
    });
    return;
  }

  if (req.method === "PUT" && pathname === "/api/clusters/cluster-test/observability") {
    const body = await readRequestBody(req);
    const profile = ["minimal", "full", "off"].includes(
      String(body.profile || "")
        .trim()
        .toLowerCase()
    )
      ? String(body.profile).trim().toLowerCase()
      : "full";
    const cluster = {
      id: "cluster-test",
      cluster_instance_id: "cluster-test-instance",
      slug: "tst",
      dns_domain: "example.com",
      observability_profile: profile,
      observability_status: "applying",
      observability_error: null,
      observability_last_job_id: `job-${managerState.nextJobId}`,
    };
    managerState.clusters.set("cluster-test", cluster);
    sendJson(res, 202, {
      cluster,
      cluster_id: "cluster-test",
      cluster_instance_id: "cluster-test-instance",
      observability_profile: profile,
      observability_status: "applying",
      job_id: `job-${managerState.nextJobId}`,
    });
    managerState.nextJobId += 1;
    return;
  }

  if (req.method === "GET" && pathname === "/api/clusters/cluster-test/upgrades") {
    sendJson(
      res,
      200,
      managerState.upgrades.get("cluster-test") || {
        cluster_id: "cluster-test",
        phase: "idle",
        status: "idle",
        paths: { talos: [], kubernetes: [] },
        checkpoints: { talos: [], kubernetes: [] },
      }
    );
    return;
  }

  if (
    req.method === "POST" &&
    /^\/api\/clusters\/cluster-test\/upgrades\/(refresh|talos|kubernetes|resume|pause)$/.test(
      pathname
    )
  ) {
    const action = pathname.split("/").at(-1);
    const jobId = `job-${managerState.nextJobId}`;
    managerState.nextJobId += 1;
    const state = {
      cluster_id: "cluster-test",
      phase: action === "refresh" ? "inspect" : action,
      status:
        action === "pause" ? "pause_requested" : action === "refresh" ? "inspecting" : "pending",
      active_job_id: jobId,
      paths: { talos: ["v1.13.3"], kubernetes: ["v1.36.1"] },
      checkpoints: { talos: [], kubernetes: [] },
    };
    managerState.upgrades.set("cluster-test", state);
    managerState.jobs.set(jobId, { id: jobId, type: `upgrade_${action}`, status: "running" });
    sendJson(res, action === "pause" ? 200 : 202, { job_id: jobId, state });
    return;
  }

  if (req.method === "POST" && /^\/api\/apps\/[^/]+\/(install|uninstall)$/.test(pathname)) {
    const stepId = pathname.split("/").filter(Boolean).at(-2);
    const action = pathname.endsWith("/uninstall") ? "uninstall" : "install";
    const body = await readRequestBody(req);
    const jobId = `job-${managerState.nextJobId}`;
    managerState.nextJobId += 1;
    const job = {
      id: jobId,
      type: action === "uninstall" ? "uninstall_step" : "run_step",
      status: "running",
      step: "started",
      cluster_id: body.cluster_id || "cluster-test",
      cluster_instance_id: body.cluster_instance_id || "cluster-test-instance",
      payload: {
        step_id: stepId,
      },
    };
    managerState.jobs.set(jobId, job);
    sendJson(res, 202, {
      step_id: stepId,
      cluster_id: job.cluster_id,
      cluster_instance_id: job.cluster_instance_id,
      job_id: jobId,
      job_type: job.type,
    });
    return;
  }

  if (req.method === "GET" && /^\/api\/jobs\/[^/]+$/.test(pathname)) {
    const jobId = pathname.split("/").filter(Boolean).at(-1);
    const job = managerState.jobs.get(jobId);
    if (!job) {
      sendJson(res, 404, { error: "job not found" });
      return;
    }
    sendJson(res, 200, cloneJob(job));
    return;
  }

  if (req.method === "GET" && /^\/api\/jobs\/[^/]+\/logs$/.test(pathname)) {
    const jobId = pathname.split("/").filter(Boolean).at(-2);
    const job = managerState.jobs.get(jobId);
    if (!job) {
      sendJson(res, 404, { error: "job not found" });
      return;
    }
    sendJson(res, 200, {
      lines: [
        { line: `[2026-04-18 12:00:00] queued run_step` },
        { line: `[2026-04-18 12:00:01] running job type=run_step` },
      ],
    });
    return;
  }

  if (req.method === "POST" && /^\/api\/jobs\/[^/]+\/cancel$/.test(pathname)) {
    const jobId = pathname.split("/").filter(Boolean).at(-2);
    const job = managerState.jobs.get(jobId);
    if (!job) {
      sendJson(res, 404, { error: "job not found" });
      return;
    }
    job.status = "canceled";
    job.step = "canceled";
    sendJson(res, 200, cloneJob(job));
    return;
  }

  if (req.method === "POST" && pathname === "/api/agents/provider/test") {
    sendJson(res, 502, { error: "provider test failed" });
    return;
  }

  if (req.method === "GET" && pathname === "/api/agents/provider") {
    sendJson(res, 200, {
      config: {
        displayName: "Local AI",
        baseUrl: "http://local-ai.test/v1",
        model: "local-model",
      },
      hasApiKey: false,
    });
    return;
  }

  sendJson(res, 404, { error: `Unhandled fake manager route: ${req.method} ${pathname}` });
});

const mailuState = {
  tokens: [
    {
      id: "tok-alex",
      email: "alex@example.com",
      comment: "Apple Mail",
      AuthorizedIP: [],
      Created: "2026-08-23 10:00:00",
    },
    {
      id: "tok-nextcloud",
      email: "alex@example.com",
      comment: "Nextcloud Mail",
      AuthorizedIP: [],
      Created: "2026-08-23 10:30:00",
    },
  ],
  requests: [],
  nextTokenId: 2,
};

function resetMailuState() {
  mailuState.tokens = [
    {
      id: "tok-alex",
      email: "alex@example.com",
      comment: "Apple Mail",
      AuthorizedIP: [],
      Created: "2026-08-23 10:00:00",
    },
    {
      id: "tok-nextcloud",
      email: "alex@example.com",
      comment: "Nextcloud Mail",
      AuthorizedIP: [],
      Created: "2026-08-23 10:30:00",
    },
  ];
  mailuState.requests = [];
  mailuState.nextTokenId = 2;
}

const mailuServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;
  mailuState.requests.push({ method: req.method, pathname });

  if (req.headers.authorization !== "Bearer mailu-test-token") {
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/v1/user/")) {
    const email = decodeURIComponent(pathname.split("/").at(-1) || "");
    if (["admin@example.com", "alex@example.com"].includes(email)) {
      sendJson(res, 200, { email });
      return;
    }
    sendJson(res, 404, { error: "not found" });
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/api/v1/tokenuser/")) {
    const email = decodeURIComponent(pathname.split("/").at(-1) || "");
    sendJson(
      res,
      200,
      mailuState.tokens.filter((token) => token.email === email)
    );
    return;
  }

  if (req.method === "POST" && pathname.startsWith("/api/v1/tokenuser/")) {
    const email = decodeURIComponent(pathname.split("/").at(-1) || "");
    const body = await readRequestBody(req);
    const token = {
      id: `tok-${mailuState.nextTokenId}`,
      email,
      comment: body.comment || "Mail client",
      AuthorizedIP: Array.isArray(body.AuthorizedIP) ? body.AuthorizedIP : [],
      Created: "2026-08-23 11:00:00",
      token: "one-time-mail-token",
    };
    mailuState.nextTokenId += 1;
    mailuState.tokens.push({ ...token });
    sendJson(res, 200, token);
    return;
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/v1/token/")) {
    const tokenId = decodeURIComponent(pathname.split("/").at(-1) || "");
    const beforeCount = mailuState.tokens.length;
    mailuState.tokens = mailuState.tokens.filter((token) => token.id !== tokenId);
    sendJson(res, beforeCount === mailuState.tokens.length ? 404 : 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: `Unhandled fake Mailu route: ${req.method} ${pathname}` });
});

let portalServer;
let portalOrigin = "";
let authentikServerOrigin = "";
let managerServerOrigin = "";
let mailuServerOrigin = "";

async function startServer(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

async function requestPortal(pathname, { method = "GET", body, cookie } = {}) {
  const response = await fetch(`${portalOrigin}${pathname}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  return {
    status: response.status,
    headers: response.headers,
    payload,
  };
}

test.before(async () => {
  seedAuthentikState();
  const keyPair = await generateKeyPair("RS256");
  authentikSigningKey = keyPair.privateKey;
  authentikJwk = await exportJWK(keyPair.publicKey);
  authentikJwk.kid = "authentik-test-key";
  authentikJwk.use = "sig";
  authentikJwk.alg = "RS256";
  writePortalConfig({
    settings: {
      authentikAdminUrl: "https://authentik.tst.example.com/if/admin/",
      authentikUserUrl:
        'https://authentik.tst.example.com/if/user/#/settings;{"page":"page-details"}',
      authentikOtpUrl:
        'https://authentik.tst.example.com/if/user/#/settings;{"page":"page-credentials","ak-user-settings-mfa-page":0}',
    },
    userAdmin: {
      manageableGroups: [
        { name: "admins", label: "Admins" },
        { name: "Twinbox app installations", label: "Twinbox app installations" },
        { name: "Twinbox user management", label: "Twinbox user management" },
        { name: "employees", label: "Employees" },
        { name: "family", label: "Family" },
      ],
    },
    apps: [
      {
        id: "immich",
        slug: "immich",
        title: "Immich",
        label: "Immich",
        section: "Apps",
        url: "https://immich.example.com",
        route: "/apps/immich",
        accent: "#ec4899",
        summary: "Photo and video library",
        description: "Photo and video library",
        capabilities: [],
        adminOnly: false,
        status: "succeeded",
        sourceStepId: "install-immich",
        sourceStepTitle: "Install Immich",
        iconText: "I",
        iconUrl: "/assets/step-icons/install-immich.svg",
        iconAlt: "Immich icon",
        liveUrl: "https://immich.example.com",
        mobileLinks: [
          {
            platform: "iPhone",
            label: "App Store",
            url: "https://apps.apple.com/us/app/immich/id1613945652",
          },
          {
            platform: "Android",
            label: "Google Play",
            url: "https://play.google.com/store/apps/details?id=app.alextran.immich",
          },
        ],
      },
      {
        id: "paperless",
        slug: "paperless",
        title: "Paperless",
        label: "Paperless",
        section: "Apps",
        url: "https://paperless.example.com",
        route: "/apps/paperless",
        accent: "#84cc16",
        summary: "Document archive",
        description: "Document archive",
        capabilities: [],
        adminOnly: false,
        status: "succeeded",
        sourceStepId: "install-paperless",
        sourceStepTitle: "Install Paperless",
        iconText: "P",
        iconUrl: "/assets/step-icons/install-paperless.svg",
        iconAlt: "Paperless icon",
        liveUrl: "https://paperless.example.com",
      },
    ],
    appSections: [
      {
        name: "Apps",
        items: [
          {
            id: "immich",
            title: "Immich",
            iconUrl: "/assets/step-icons/install-immich.svg",
          },
        ],
      },
    ],
  });

  authentikServerOrigin = await startServer(authentikServer);
  managerServerOrigin = await startServer(managerServer);
  mailuServerOrigin = await startServer(mailuServer);
  process.env.NODE_ENV = "test";
  process.env.PORTAL_CONFIG_PATH = configPath;
  process.env.PORTAL_DATA_DIR = dataDir;
  process.env.PORTAL_SESSION_SECRET = sessionSecret;
  process.env.PORTAL_OIDC_CLIENT_ID = "portal-client";
  process.env.PORTAL_OIDC_ISSUER = `${authentikServerOrigin}/api/v3`;
  process.env.AUTHENTIK_API_TOKEN = "portal-token";
  process.env.AUTHENTIK_API_BASE = `${authentikServerOrigin}/api/v3`;
  process.env.PORTAL_MANAGER_BASE_URL = managerServerOrigin;
  process.env.MAILU_PUBLIC_HOST = "mail.tst.example.com";
  process.env.MAILU_API_BASE_URL = `${mailuServerOrigin}/api`;
  process.env.MAILU_API_TOKEN = "mailu-test-token";

  const moduleUrl = `${pathToFileURL(path.join(repoRoot, "portal", "server.mjs")).href}?test=${Date.now()}`;
  const { app } = await import(moduleUrl);
  portalServer = http.createServer(app);
  portalOrigin = await startServer(portalServer);
});

test.after(async () => {
  await new Promise((resolve) => portalServer.close(resolve));
  await new Promise((resolve) => authentikServer.close(resolve));
  await new Promise((resolve) => managerServer.close(resolve));
  await new Promise((resolve) => mailuServer.close(resolve));
  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

test("admin endpoints require an authenticated admin session", async () => {
  seedAuthentikState();

  const unauthenticated = await requestPortal("/api/admin/users");
  assert.equal(unauthenticated.status, 401);

  const unauthenticatedApps = await requestPortal("/api/admin/apps/catalog");
  assert.equal(unauthenticatedApps.status, 401);
  const unauthenticatedObservability = await requestPortal("/api/admin/observability");
  assert.equal(unauthenticatedObservability.status, 401);
  const unauthenticatedUpdates = await requestPortal("/api/admin/updates");
  assert.equal(unauthenticatedUpdates.status, 401);

  const memberCookie = createSignedSessionCookie({
    sub: "member-1",
    name: "Regular Member",
    email: "member@example.com",
    preferredUsername: "member",
    groups: ["employees"],
    isAdmin: false,
  });

  const forbidden = await requestPortal("/api/admin/users", { cookie: memberCookie });
  assert.equal(forbidden.status, 403);

  const forbiddenApps = await requestPortal("/api/admin/apps/catalog", { cookie: memberCookie });
  assert.equal(forbiddenApps.status, 403);

  const forbiddenObservability = await requestPortal("/api/admin/observability", {
    cookie: memberCookie,
  });
  assert.equal(forbiddenObservability.status, 403);
  const forbiddenUpdates = await requestPortal("/api/admin/updates", { cookie: memberCookie });
  assert.equal(forbiddenUpdates.status, 403);
});

test("status endpoint includes simple cluster pressure for signed-in users", async () => {
  const memberCookie = createSignedSessionCookie({
    sub: "member-1",
    name: "Regular Member",
    groups: ["employees"],
    isAdmin: false,
  });

  const status = await requestPortal("/api/status", { cookie: memberCookie });

  assert.equal(status.status, 200);
  assert.equal(status.payload.pressure.summary.level, "very-busy");
  assert.equal(status.payload.pressure.summary.label, "Heel druk");
  assert.equal(status.payload.pressure.signals[0].label, "Rekenen");
});

test("mail settings require a signed-in user and expose client settings", async () => {
  resetMailuState();

  const unauthenticated = await requestPortal("/api/mail/settings");
  assert.equal(unauthenticated.status, 401);

  const memberCookie = createSignedSessionCookie({
    sub: "member-1",
    name: "Alex Example",
    email: "alex@example.com",
    preferredUsername: "alex",
    groups: ["employees"],
    isAdmin: false,
  });
  const settings = await requestPortal("/api/mail/settings", { cookie: memberCookie });

  assert.equal(settings.status, 200);
  assert.equal(settings.payload.installed, true);
  assert.equal(settings.payload.email, "alex@example.com");
  assert.equal(settings.payload.username, "alex@example.com");
  assert.deepEqual(settings.payload.imap, {
    host: "mail.tst.example.com",
    port: 993,
    security: "SSL/TLS",
  });
  assert.deepEqual(settings.payload.smtp, {
    host: "mail.tst.example.com",
    port: 587,
    security: "STARTTLS",
  });
});

test("mail token endpoints create and revoke tokens for the session mailbox only", async () => {
  resetMailuState();
  const memberCookie = createSignedSessionCookie({
    sub: "member-1",
    name: "Alex Example",
    email: "alex@example.com",
    preferredUsername: "alex",
    groups: ["employees"],
    isAdmin: false,
  });

  const listing = await requestPortal("/api/mail/tokens", { cookie: memberCookie });
  assert.equal(listing.status, 200);
  assert.equal(listing.payload.email, "alex@example.com");
  assert.deepEqual(
    listing.payload.tokens.map((token) => token.id),
    ["tok-alex"]
  );

  const created = await requestPortal("/api/mail/tokens", {
    method: "POST",
    cookie: memberCookie,
    body: { email: "admin@example.com", comment: "Android Mail" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.payload.email, "alex@example.com");
  assert.equal(created.payload.token, "one-time-mail-token");
  assert.equal(created.payload.record.email, "alex@example.com");
  assert.equal(created.payload.record.comment, "Android Mail");
  assert.equal(
    mailuState.requests.some(
      (request) =>
        request.method === "POST" && request.pathname === "/api/v1/tokenuser/alex%40example.com"
    ),
    true
  );
  assert.equal(
    mailuState.requests.some((request) => request.pathname.includes("admin%40example.com")),
    false
  );

  const forbiddenDelete = await requestPortal("/api/mail/tokens/tok-other", {
    method: "DELETE",
    cookie: memberCookie,
  });
  assert.equal(forbiddenDelete.status, 404);

  const protectedDelete = await requestPortal("/api/mail/tokens/tok-nextcloud", {
    method: "DELETE",
    cookie: memberCookie,
  });
  assert.equal(protectedDelete.status, 403);

  const deleted = await requestPortal("/api/mail/tokens/tok-alex", {
    method: "DELETE",
    cookie: memberCookie,
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(
    mailuState.tokens.map((token) => token.id),
    ["tok-nextcloud", "tok-2"]
  );
});

test("apple mail profile endpoint creates a session-scoped token and returns mobileconfig", async () => {
  resetMailuState();

  const unauthenticated = await requestPortal("/api/mail/apple-profile", {
    method: "POST",
    body: { comment: "Apple Mail MacBook" },
  });
  assert.equal(unauthenticated.status, 401);

  const previousToken = process.env.MAILU_API_TOKEN;
  process.env.MAILU_API_TOKEN = "";
  const memberCookie = createSignedSessionCookie({
    sub: "member-1",
    name: 'Alex & "Mac" <User>',
    email: "alex@example.com",
    preferredUsername: "alex",
    groups: ["employees"],
    isAdmin: false,
  });
  const notInstalled = await requestPortal("/api/mail/apple-profile", {
    method: "POST",
    cookie: memberCookie,
    body: { comment: "Apple Mail MacBook" },
  });
  assert.equal(notInstalled.status, 400);
  assert.equal(notInstalled.payload.error, "Mailu is not installed");
  process.env.MAILU_API_TOKEN = previousToken;

  const profile = await requestPortal("/api/mail/apple-profile", {
    method: "POST",
    cookie: memberCookie,
    body: { email: "admin@example.com", comment: "Apple Mail MacBook & iMac" },
  });

  assert.equal(profile.status, 201);
  assert.match(profile.headers.get("content-type"), /^application\/x-apple-aspen-config(;|$)/);
  assert.equal(
    profile.headers.get("content-disposition"),
    'attachment; filename="twinbox-mail-alex-example.com.mobileconfig"'
  );
  assert.equal(profile.headers.get("cache-control"), "no-store");
  assert.match(profile.payload, /<key>PayloadType<\/key>\s+<string>Configuration<\/string>/);
  assert.match(
    profile.payload,
    /<key>PayloadType<\/key>\s+<string>com\.apple\.mail\.managed<\/string>/
  );
  assert.match(profile.payload, /Alex &amp; &quot;Mac&quot; &lt;User&gt;/);
  assert.match(profile.payload, /<key>EmailAddress<\/key>\s+<string>alex@example\.com<\/string>/);
  assert.match(
    profile.payload,
    /<key>IncomingMailServerHostName<\/key>\s+<string>mail\.tst\.example\.com<\/string>/
  );
  assert.match(
    profile.payload,
    /<key>IncomingMailServerPortNumber<\/key>\s+<integer>993<\/integer>/
  );
  assert.match(
    profile.payload,
    /<key>OutgoingMailServerHostName<\/key>\s+<string>mail\.tst\.example\.com<\/string>/
  );
  assert.match(
    profile.payload,
    /<key>OutgoingMailServerPortNumber<\/key>\s+<integer>587<\/integer>/
  );
  assert.match(profile.payload, /<key>OutgoingMailServerUseSSL<\/key>\s+<true\/>/);
  assert.match(
    profile.payload,
    /<key>IncomingPassword<\/key>\s+<string>one-time-mail-token<\/string>/
  );
  assert.match(
    profile.payload,
    /<key>OutgoingPassword<\/key>\s+<string>one-time-mail-token<\/string>/
  );
  assert.equal(mailuState.tokens.at(-1).email, "alex@example.com");
  assert.equal(mailuState.tokens.at(-1).comment, "Apple Mail MacBook & iMac");
  assert.equal(
    mailuState.requests.some((request) => request.pathname.includes("admin%40example.com")),
    false
  );
});

test("admin can inspect cluster updates and queue a refresh", async () => {
  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    groups: ["admins"],
    isAdmin: true,
  });
  const current = await requestPortal("/api/admin/updates", { cookie: adminCookie });
  assert.equal(current.status, 200);
  assert.equal(current.payload.cluster_id, "cluster-test");

  const refresh = await requestPortal("/api/admin/updates/refresh", {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(refresh.status, 202);
  assert.match(refresh.payload.job_id, /^job-/);
  assert.equal(refresh.payload.state.status, "inspecting");
});

test("admin can create a user with a temporary password and approved groups", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const created = await requestPortal("/api/admin/users", {
    method: "POST",
    cookie: adminCookie,
    body: {
      username: "mia",
      name: "Mia Example",
      email: "mia@example.com",
      groupNames: ["employees"],
    },
  });

  assert.equal(created.status, 201);
  assert.match(created.payload.temporaryPassword, /^Tbx-/);
  assert.equal(created.payload.user.username, "mia");
  assert.deepEqual(created.payload.user.groupNames, ["employees"]);

  const storedUser = fakeState.users.find((user) => user.username === "mia");
  assert.equal(storedUser.attributes["twinbox.io/passwordless-onboarding"], true);

  const listing = await requestPortal("/api/admin/users", { cookie: adminCookie });
  assert.equal(listing.status, 200);
  assert(listing.payload.users.some((user) => user.username === "mia"));
  assert(!listing.payload.users.some((user) => user.username === "twinbox-automation"));

  const newUser = listing.payload.users.find((user) => user.username === "mia");
  assert.equal(newUser.hasPasskey, false);
  assert(Array.isArray(listing.payload.groups));
});

test("admin can restart passwordless onboarding and replace existing passkeys", async () => {
  seedAuthentikState();
  fakeState.webauthnDevices = [
    {
      pk: "device-1",
      user: "2",
      name: "Alex passkey",
    },
  ];

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const restarted = await requestPortal("/api/admin/users/2/restart-passwordless-onboarding", {
    method: "POST",
    cookie: adminCookie,
  });

  assert.equal(restarted.status, 200);
  assert.match(restarted.payload.temporaryPassword, /^Tbx-/);
  assert.equal(fakeState.webauthnDevices.length, 0);

  const storedUser = findUser("2");
  assert.equal(storedUser.attributes["twinbox.io/passwordless-onboarding"], true);
  assert.equal(storedUser.password, restarted.payload.temporaryPassword);
});

test("existing users are not automatically marked for passwordless onboarding", async () => {
  seedAuthentikState();

  assert.equal(findUser("1").attributes, undefined);
  assert.equal(findUser("2").attributes, undefined);
});

test("admin can disable and reactivate a regular user", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const disabled = await requestPortal("/api/admin/users/2/disable", {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.payload.user.isActive, false);

  const enabled = await requestPortal("/api/admin/users/2/enable", {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.payload.user.isActive, true);
});

test("group updates allow explicitly approved admin memberships", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const updated = await requestPortal("/api/admin/users/2/groups", {
    method: "PUT",
    cookie: adminCookie,
    body: {
      groupNames: ["admins", "family"],
    },
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.payload.user.groupNames, ["admins", "family"]);

  const blocked = await requestPortal("/api/admin/users/2/groups", {
    method: "PUT",
    cookie: adminCookie,
    body: {
      groupNames: ["twinbox-automation-superusers"],
    },
  });
  assert.equal(blocked.status, 400);
});

test("delegated app installers can use app endpoints but not user management", async () => {
  seedAuthentikState();

  const appManagerCookie = createSignedSessionCookie({
    sub: "app-manager-1",
    name: "App Manager",
    email: "app-manager@example.com",
    preferredUsername: "app-manager",
    groups: ["Twinbox app installations"],
    isAdmin: false,
  });

  const catalog = await requestPortal("/api/admin/apps/catalog", { cookie: appManagerCookie });
  assert.equal(catalog.status, 200);

  const queued = await requestPortal("/api/admin/apps/install-immich/install", {
    method: "POST",
    cookie: appManagerCookie,
  });
  assert.equal(queued.status, 202);

  const appJob = await requestPortal(`/api/admin/apps/jobs/${queued.payload.job_id}`, {
    cookie: appManagerCookie,
  });
  assert.equal(appJob.status, 200);
  assert.equal(appJob.payload.payload.step_id, "install-immich");

  const appLogs = await requestPortal(`/api/admin/apps/jobs/${queued.payload.job_id}/logs`, {
    cookie: appManagerCookie,
  });
  assert.equal(appLogs.status, 200);

  const upgradeJobId = "job-upgrade-secret";
  managerState.jobs.set(upgradeJobId, {
    id: upgradeJobId,
    type: "upgrade_talos",
    status: "running",
    payload: {
      step_id: "install-immich",
    },
  });

  const blockedUpgradeJob = await requestPortal(`/api/admin/apps/jobs/${upgradeJobId}`, {
    cookie: appManagerCookie,
  });
  assert.equal(blockedUpgradeJob.status, 403);

  const blockedUpgradeLogs = await requestPortal(`/api/admin/apps/jobs/${upgradeJobId}/logs`, {
    cookie: appManagerCookie,
  });
  assert.equal(blockedUpgradeLogs.status, 403);

  const blockedUpgradeCancel = await requestPortal(`/api/admin/apps/jobs/${upgradeJobId}/cancel`, {
    method: "POST",
    cookie: appManagerCookie,
  });
  assert.equal(blockedUpgradeCancel.status, 403);
  assert.equal(managerState.jobs.get(upgradeJobId).status, "running");

  const users = await requestPortal("/api/admin/users", { cookie: appManagerCookie });
  assert.equal(users.status, 403);

  const observability = await requestPortal("/api/admin/observability", {
    cookie: appManagerCookie,
  });
  assert.equal(observability.status, 403);
});

test("delegated user managers can manage users but not install apps", async () => {
  seedAuthentikState();

  const userManagerCookie = createSignedSessionCookie({
    sub: "user-manager-1",
    name: "User Manager",
    email: "user-manager@example.com",
    preferredUsername: "user-manager",
    groups: ["Twinbox user management"],
    isAdmin: false,
  });

  const created = await requestPortal("/api/admin/users", {
    method: "POST",
    cookie: userManagerCookie,
    body: {
      username: "noor",
      name: "Noor Example",
      email: "noor@example.com",
      groupNames: ["Twinbox app installations"],
    },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.payload.user.groupNames, ["Twinbox app installations"]);

  const deleted = await requestPortal(`/api/admin/users/${created.payload.user.id}`, {
    method: "DELETE",
    cookie: userManagerCookie,
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.payload.ok, true);
  assert.equal(
    fakeState.users.some((user) => user.username === "noor"),
    false
  );

  const catalog = await requestPortal("/api/admin/apps/catalog", { cookie: userManagerCookie });
  assert.equal(catalog.status, 403);
});

test("user deletion blocks self and service accounts", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const selfDelete = await requestPortal("/api/admin/users/1", {
    method: "DELETE",
    cookie: adminCookie,
  });
  assert.equal(selfDelete.status, 400);

  const serviceAccountDelete = await requestPortal("/api/admin/users/3", {
    method: "DELETE",
    cookie: adminCookie,
  });
  assert.equal(serviceAccountDelete.status, 400);

  assert(findUser("1"));
  assert(findUser("3"));
});

test("admin can load the app catalog and queue an install job", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const catalog = await requestPortal("/api/admin/apps/catalog", { cookie: adminCookie });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.payload.categories[0].steps[0].title, "Install Immich");
  assert.equal(catalog.payload.bundles[0].title, "Media");

  const queued = await requestPortal("/api/admin/apps/install-immich/install", {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(queued.status, 202);
  assert.match(queued.payload.job_id, /^job-/);

  const logs = await requestPortal(`/api/admin/apps/jobs/${queued.payload.job_id}/logs`, {
    cookie: adminCookie,
  });
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(logs.payload.lines));
  assert(logs.payload.lines.length > 0);
});

test("admin can queue an uninstall job for installed apps", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const uninstall = await requestPortal("/api/admin/apps/install-immich/uninstall", {
    method: "POST",
    cookie: adminCookie,
  });

  assert.equal(uninstall.status, 202);
  assert.match(uninstall.payload.job_id, /^job-/);
  assert.equal(uninstall.payload.job_type, "uninstall_step");
});

test("portal config exposes a single Apps section and image icons", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const config = await requestPortal("/api/portal-config", { cookie: adminCookie });
  assert.equal(config.status, 200);
  assert.equal(config.payload.session.isAdmin, true);
  assert.equal(config.payload.session.canManageApps, true);
  assert.equal(config.payload.session.canManageUsers, true);
  assert.equal(config.payload.apps.length, 2);
  assert.equal(config.payload.appSections.length, 1);
  assert.equal(config.payload.appSections[0].name, "Apps");
  assert.equal(
    config.payload.settings.authentikUserUrl,
    'https://authentik.tst.example.com/if/user/#/settings;{"page":"page-details"}'
  );
  assert.equal(
    config.payload.settings.authentikAdminUrl,
    "https://authentik.tst.example.com/if/admin/"
  );
  assert.equal(
    config.payload.settings.authentikOtpUrl,
    'https://authentik.tst.example.com/if/user/#/settings;{"page":"page-credentials","ak-user-settings-mfa-page":0}'
  );
  assert.deepEqual(config.payload.apps.find((card) => card.title === "Immich")?.mobileLinks, [
    {
      platform: "iPhone",
      label: "App Store",
      url: "https://apps.apple.com/us/app/immich/id1613945652",
    },
    {
      platform: "Android",
      label: "Google Play",
      url: "https://play.google.com/store/apps/details?id=app.alextran.immich",
    },
  ]);
  assert.equal(
    config.payload.apps.find((card) => card.title === "Immich")?.iconUrl,
    "/assets/step-icons/install-immich.svg"
  );
  assert.equal(config.payload.apps.find((card) => card.title === "Immich")?.iconAlt, "Immich icon");
  assert.deepEqual(
    config.payload.apps.find((card) => card.title === "Paperless")?.mobileLinks,
    undefined
  );
});

test("admin can read and update observability state", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const current = await requestPortal("/api/admin/observability", { cookie: adminCookie });
  assert.equal(current.status, 200);
  assert.equal(current.payload.cluster.id, "cluster-test");
  assert.equal(current.payload.cluster.observability_profile, "full");

  const updated = await requestPortal("/api/admin/observability", {
    method: "PUT",
    cookie: adminCookie,
    body: {
      profile: "minimal",
    },
  });
  assert.equal(updated.status, 202);
  assert.equal(updated.payload.observability_profile, "minimal");
  assert.equal(updated.payload.cluster.observability_profile, "minimal");
});

test("GET /api/admin/agents returns degraded when no agent token", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const res = await requestPortal("/api/admin/agents", { cookie: adminCookie });
  assert.equal(res.status, 200);
  assert.equal(res.payload.degraded, true);
});

test("GET /api/admin/agents/events returns error when no agent token", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const res = await requestPortal("/api/admin/agents/events", { cookie: adminCookie });
  assert.equal(res.status, 503);
});

test("GET /api/admin/agents/providers reads manager provider config without agent token", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const res = await requestPortal("/api/admin/agents/providers", { cookie: adminCookie });
  assert.equal(res.status, 200);
  assert.equal(res.payload.config.displayName, "Local AI");
  assert.equal(res.payload.config.baseUrl, "http://local-ai.test/v1");
  assert.equal(res.payload.config.model, "local-model");
  assert.equal(res.payload.hasApiKey, false);
});

test("POST /api/admin/agents/providers/test with invalid url returns error", async () => {
  seedAuthentikState();

  const adminCookie = createSignedSessionCookie({
    sub: "admin-1",
    name: "Portal Admin",
    email: "admin@example.com",
    preferredUsername: "portal-admin",
    groups: ["admins"],
    isAdmin: true,
  });

  const res = await requestPortal("/api/admin/agents/providers/test", {
    method: "POST",
    cookie: adminCookie,
    body: { baseUrl: "not-a-url", model: "test" },
  });
  assert.equal(res.status, 502);
});

test("admin path redirects to Authentik login", async () => {
  const response = await fetch(`${portalOrigin}/admin`, {
    redirect: "manual",
  });

  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location"), portalOrigin);
  assert.equal(location.pathname, "/auth/login");
  assert.equal(location.searchParams.get("returnTo"), "/admin");
});

test("admin apps path redirects to Authentik login when no session is present", async () => {
  const response = await fetch(`${portalOrigin}/admin/apps`, {
    redirect: "manual",
  });

  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location"), portalOrigin);
  assert.equal(location.pathname, "/auth/login");
  assert.equal(location.searchParams.get("returnTo"), "/admin/apps");
});

test("login requests the reduced Authentik scope set", async () => {
  const response = await fetch(`${portalOrigin}/auth/login`, {
    redirect: "manual",
  });

  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.searchParams.get("scope"), "openid profile email groups");
});

test("login uses PORTAL_BASE_URL for OIDC redirects behind an HTTP proxy hop", async () => {
  const previousBaseUrl = process.env.PORTAL_BASE_URL;
  process.env.PORTAL_BASE_URL = "https://portal.example.test";

  const moduleUrl = `${pathToFileURL(path.join(repoRoot, "portal", "server.mjs")).href}?base-url-test=${Date.now()}`;
  const { app: baseUrlApp } = await import(moduleUrl);
  const baseUrlServer = http.createServer(baseUrlApp);
  const baseUrlOrigin = await startServer(baseUrlServer);

  try {
    const response = await fetch(`${baseUrlOrigin}/auth/login`, {
      redirect: "manual",
      headers: {
        "X-Forwarded-Host": "portal.example.test",
        "X-Forwarded-Proto": "http",
      },
    });

    assert.equal(response.status, 302);
    const location = new URL(response.headers.get("location"));
    assert.equal(
      location.searchParams.get("redirect_uri"),
      "https://portal.example.test/auth/callback"
    );
    assert.match(response.headers.get("set-cookie") || "", /;\s*Secure\b/);
  } finally {
    await new Promise((resolve) => baseUrlServer.close(resolve));
    if (previousBaseUrl === undefined) {
      delete process.env.PORTAL_BASE_URL;
    } else {
      process.env.PORTAL_BASE_URL = previousBaseUrl;
    }
  }
});

test("auth callback succeeds even when the browser does not return the oauth cookie", async () => {
  const loginResponse = await fetch(`${portalOrigin}/auth/login?returnTo=%2Fadmin`, {
    redirect: "manual",
  });

  assert.equal(loginResponse.status, 302);
  const authorizeUrl = new URL(loginResponse.headers.get("location"));
  assert.equal(authorizeUrl.pathname, "/authorize");

  const authorizeResponse = await fetch(authorizeUrl, {
    redirect: "manual",
  });

  assert.equal(authorizeResponse.status, 302);
  const callbackUrl = new URL(authorizeResponse.headers.get("location"));
  assert.equal(callbackUrl.pathname, "/auth/callback");

  const callbackResponse = await fetch(callbackUrl, {
    redirect: "manual",
  });

  assert.equal(callbackResponse.status, 302);
  const redirectUrl = new URL(callbackResponse.headers.get("location"), portalOrigin);
  assert.equal(redirectUrl.pathname, "/admin");
});

test("authenticated workplace lifecycle isolates users and cleans up resources", async () => {
  const previousConfig = process.env.TWINBOX_WORKPLACE_CONFIG_JSON;
  const previousData = process.env.PORTAL_DATA_DIR;
  const previousBase = process.env.PORTAL_BASE_URL;
  const originalFetch = globalThis.fetch;
  const fixture = workplaceApiFixture(new URL(portalOrigin).hostname);
  process.env.PORTAL_DATA_DIR = path.join(workspaceRoot, "workplace-data");
  process.env.PORTAL_BASE_URL = "https://portal.example.test";
  process.env.TWINBOX_WORKPLACE_CONFIG_JSON = JSON.stringify({
    proxmox: { url: "https://pve.example", token: "test", node: "node", template: 100 },
    netbird: {
      url: "https://bird.example",
      managementUrl: "https://bird.example",
      token: "test",
    },
    sextant: {
      url: "https://sextant.example",
      fleetRepoUrl: "https://sextant.example/fleet.git",
      token: "test",
      hardware: "vm",
    },
  });
  globalThis.fetch = async (input, options) => {
    if (/^https:\/\/(bird|pve|sextant)\.example\//.test(String(input))) {
      return fixture.fetchApi(input, options);
    }
    return originalFetch(input, options);
  };
  let server;
  try {
    const moduleUrl = `${pathToFileURL(path.join(repoRoot, "portal", "server.mjs")).href}?workplace-test=${Date.now()}`;
    const { app } = await import(moduleUrl);
    server = http.createServer(app);
    const origin = await startServer(server);
    const login = await fetch(origin + "/auth/login", { redirect: "manual" });
    const authorize = await fetch(login.headers.get("location"), { redirect: "manual" });
    const callbackUrl = new URL(authorize.headers.get("location"));
    callbackUrl.protocol = new URL(origin).protocol;
    callbackUrl.host = new URL(origin).host;
    const callback = await fetch(callbackUrl, { redirect: "manual" });
    assert.equal(callback.status, 302);
    const cookie = callback.headers
      .getSetCookie()
      .find((value) => value.startsWith("twinbox_portal_session="))
      .split(";")[0];
    const session = await fetch(origin + "/api/session", { headers: { Cookie: cookie } });
    assert.equal((await session.json()).session.workplaceEnabled, true);
    const legacyCookie = createSignedSessionCookie({
      sub: "portal-admin-1",
      email: "admin@example.com",
    });
    const legacySession = await fetch(origin + "/api/session", {
      headers: { Cookie: legacyCookie },
    });
    assert.equal((await legacySession.json()).session.workplaceEnabled, true);
    const legacyWorkplace = await fetch(origin + "/api/workplace", {
      headers: { Cookie: legacyCookie },
    });
    assert.equal(legacyWorkplace.status, 403);
    assert.equal((await legacyWorkplace.json()).code, "netbird_identity_required");
    const reauth = await fetch(origin + "/auth/login?reauth=1&returnTo=%2Fworkplace", {
      headers: { Cookie: legacyCookie },
      redirect: "manual",
    });
    assert.equal(reauth.status, 302);
    assert.equal(new URL(reauth.headers.get("location")).searchParams.get("response_type"), "code");
    const workplace = await fetch(origin + "/api/workplace", { headers: { Cookie: cookie } });
    assert.equal(workplace.status, 200);
    assert.equal((await workplace.json()).enabled, true);
    const denied = await fetch(origin + "/api/workplace/create", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://other.example" },
    });
    assert.equal(denied.status, 403);
    async function action(name, sessionCookie = cookie, confirm = false) {
      return fetch(origin + "/api/workplace/" + name, {
        method: "POST",
        headers: {
          Cookie: sessionCookie,
          Origin: "https://portal.example.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirm }),
      });
    }
    async function waitForStatus(expected) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const response = await fetch(origin + "/api/workplace", { headers: { Cookie: cookie } });
        const result = await response.json();
        assert.equal(response.status, 200);
        if (!result.busy && (result.workspace?.status || null) === expected) return result;
        if (result.workspace?.status === "error") throw new Error(result.workspace.error);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("Workplace action did not finish");
    }
    assert.equal((await action("create")).status, 202);
    const ready = await waitForStatus("ready");
    assert.ok(ready.workspace.url);
    assert.equal(fixture.devices.length, 1);
    assert.ok(fixture.guestRequests[0].setupKey);
    assert.ok(fixture.guestRequests[0].sextant.credential);
    const otherCookie = createSignedSessionCookie({ sub: "other", netbirdUserId: "netbird-other" });
    const other = await fetch(origin + "/api/workplace", { headers: { Cookie: otherCookie } });
    assert.equal((await other.json()).workspace, null);
    assert.equal((await action("delete", otherCookie, true)).status, 400);
    assert.equal((await action("delete")).status, 400);
    assert.equal((await action("stop")).status, 202);
    await waitForStatus("stopped");
    assert.equal((await action("start")).status, 202);
    await waitForStatus("running");
    assert.equal((await action("delete", cookie, true)).status, 202);
    await waitForStatus(null);
    assert.equal(fixture.vm, null);
    assert.equal(fixture.devices.length, 0);
    assert.equal(fixture.groups.length, 0);
    assert.equal(fixture.policies.length, 0);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = originalFetch;
    if (previousConfig === undefined) delete process.env.TWINBOX_WORKPLACE_CONFIG_JSON;
    else process.env.TWINBOX_WORKPLACE_CONFIG_JSON = previousConfig;
    if (previousData === undefined) delete process.env.PORTAL_DATA_DIR;
    else process.env.PORTAL_DATA_DIR = previousData;
    if (previousBase === undefined) delete process.env.PORTAL_BASE_URL;
    else process.env.PORTAL_BASE_URL = previousBase;
  }
});

test("portal image copies server helper modules into the runtime image", async () => {
  const dockerfile = await fs.promises.readFile(
    path.join(repoRoot, "portal", "Dockerfile"),
    "utf8"
  );
  assert.match(
    dockerfile,
    /COPY authentik-admin\.mjs \.\/[\s\S]*CMD \["node", "server\.mjs"\]/,
    "expected the runtime image to include the portal helper module"
  );
  const entrypoint = await fs.promises.readFile(
    new URL("../entrypoint.sh", import.meta.url),
    "utf8"
  );
  assert.match(entrypoint, /NODE_EXTRA_CA_CERTS=\/etc\/twinbox\/workplace-ca\/ca\.crt/);
  assert.match(
    dockerfile,
    /COPY mail-profile\.mjs \.\//,
    "expected the runtime image to include the Apple Mail profile builder"
  );
  assert.match(
    dockerfile,
    /@rolldown\/binding-linux-x64-musl@\$\(node -p "require\('rolldown\/package\.json'\)\.version"\)/,
    "expected the Alpine build stage to install rolldown's musl binding"
  );
  assert.match(
    dockerfile,
    /COPY src\/it-department-model\.js \.\/src\/it-department-model\.js/,
    "expected the runtime image to include the IT department scene model"
  );
});

test("portal app launches open in a new tab", async () => {
  const source = await fs.promises.readFile(
    path.join(repoRoot, "portal", "src", "App.jsx"),
    "utf8"
  );
  assert.match(source, /window\.open\(url,\s*"_blank",\s*"noopener,noreferrer"\)/);
});

test("portal menu popover sits above the page content", async () => {
  const css = await fs.promises.readFile(path.join(repoRoot, "portal", "src", "App.css"), "utf8");
  assert.match(
    css,
    /\.topbar\s*\{[\s\S]*z-index:\s*30;[\s\S]*\}/,
    "expected the header to establish a stacking layer"
  );
  assert.match(
    css,
    /\.topbar-actions\s*\{[\s\S]*z-index:\s*40;[\s\S]*\}/,
    "expected the action cluster to sit above the page content"
  );
  assert.match(
    css,
    /\.menu-popover\s*\{[\s\S]*z-index:\s*50;[\s\S]*\}/,
    "expected the menu popover to render on top of cards"
  );
});
