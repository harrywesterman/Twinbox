import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

import YAML from "yaml";

import { normalizeStepManifest } from "../../lib/step-manifest.mjs";
import { buildDashyConfig } from "../../lib/dashy-config.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("admin tiles from app steps and Gatus have local icons in Dashy", () => {
  const file = path.join(repoRoot, "categories/apps/steps/install-matrix/step.yaml");
  const manifest = YAML.parse(fs.readFileSync(file, "utf8"));
  const matrix = normalizeStepManifest(manifest, file, "apps");
  const gatus = loadStep("install-gatus");
  for (const status of ["succeeded", "configured"]) {
    const config = buildDashyConfig({
      steps: [matrix, gatus],
      stepStateById: new Map([
        [matrix.id, { status }],
        [gatus.id, { status }],
      ]),
      cluster: { id: "prd", dns_domain: "example.com" },
      excludeStepIds: [matrix.id],
      workspaceRoot: repoRoot,
    });
    const items = config.sections.flatMap((section) => section.items);
    assert(!items.some((item) => item.title === "Element"));
    assert.equal(items.find((item) => item.title === "Element Admin")?.icon, "install-matrix.svg");
    const tile = items.find((item) => item.title === "Twinbox Status");
    assert.equal(tile?.url, "https://status.example.com");
    assert.equal(tile?.icon, "install-gatus.svg");
  }
  manifest.dashy.items[1].admin_only = "true";
  assert.throws(
    () => normalizeStepManifest(manifest, file, "apps"),
    /admin_only must be a boolean/
  );
});

function loadStep(stepId) {
  const file = path.join(repoRoot, "categories", "talos-cluster", "steps", stepId, "step.yaml");
  const manifest = YAML.parse(fs.readFileSync(file, "utf8"));
  return normalizeStepManifest(manifest, file, "talos-cluster");
}

test("real step manifests normalize Dashy metadata", () => {
  const managementStep = loadStep("install-management-consoles");
  const seaweedfsStep = loadStep("install-seaweedfs-object-store");
  const pbsStep = loadStep("install-proxmox-backup-server");

  assert.equal(managementStep.dashy.items.length, 3);
  assert.deepEqual(
    managementStep.dashy.items.map((item) => item.title),
    ["Proxmox", "Web Wizard", "Forgejo"]
  );
  assert.deepEqual(
    seaweedfsStep.dashy.items.map((item) => item.title),
    ["SeaweedFS App S3 Admin"]
  );
  assert.deepEqual(
    pbsStep.dashy.items.map((item) => item.title),
    ["Proxmox Backup Server"]
  );
});

test("buildDashyConfig renders fixed, static, dynamic, and multi-item entries", () => {
  const steps = [
    loadStep("provision-nodes"),
    loadStep("install-argocd"),
    loadStep("install-authentik-idp"),
    loadStep("install-grafana"),
    loadStep("install-prometheus"),
    loadStep("install-loki"),
    loadStep("install-seaweedfs-object-store"),
    loadStep("install-management-consoles"),
    loadStep("install-pgadmin4"),
    loadStep("install-twinbox-portal"),
    loadStep("install-velero-ui"),
    loadStep("provision-netbird-bastion"),
    loadStep("install-adguard"),
  ];

  const stepStateById = new Map([
    ["provision-nodes", { status: "succeeded", outputs: {} }],
    ["install-argocd", { status: "succeeded", outputs: {} }],
    ["install-authentik-idp", { status: "succeeded", outputs: {} }],
    ["install-grafana", { status: "succeeded", outputs: {} }],
    ["install-prometheus", { status: "succeeded", outputs: {} }],
    ["install-loki", { status: "succeeded", outputs: {} }],
    ["install-seaweedfs-object-store", { status: "succeeded", outputs: {} }],
    ["install-management-consoles", { status: "succeeded", outputs: {} }],
    ["install-pgadmin4", { status: "succeeded", outputs: {} }],
    ["install-twinbox-portal", { status: "succeeded", outputs: {} }],
    ["install-velero-ui", { status: "succeeded", outputs: {} }],
    ["provision-netbird-bastion", { status: "succeeded", outputs: {} }],
    ["install-adguard", { status: "succeeded", outputs: {} }],
  ]);

  const config = buildDashyConfig({
    steps,
    stepStateById,
    cluster: {
      id: "tst",
      slug: "tst",
      dns_domain: "example.com",
      cluster_instance_id: "tst-1",
    },
    workspaceRoot: repoRoot,
  });

  const platformSection = config.sections.find((section) => section.name === "Platform");
  assert(platformSection, "expected Platform section");
  assert.deepEqual(
    platformSection.items.find((item) => item.title === "Sextant"),
    {
      title: "Sextant",
      description: "DAWO fleetbeheer",
      icon: "fas fa-compass",
      url: "https://sextant.tst.example.com",
    }
  );
  assert.deepEqual(platformSection.displayData, { sortBy: "alphabetical" });

  assert(
    platformSection.items.some(
      (item) => item.title === "Hubble" && item.url === "https://hubble.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Argo CD" && item.url === "https://argocd.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Authentik" && item.url === "https://authentik.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Grafana" && item.url === "https://grafana.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Loki" && item.url === "https://grafana.tst.example.com/explore"
    )
  );
  assert(
    platformSection.items.some(
      (item) =>
        item.title === "SeaweedFS App S3 Admin" && item.url === "https://s3-admin.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Twinbox Portal" && item.url === "https://portal.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Velero UI" && item.url === "https://velero-ui.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "pgAdmin 4" && item.url === "https://pgadmin4.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "AdGuard" && item.url === "https://adguard.tst.example.com"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "Cloudflare" && item.url === "https://dash.cloudflare.com/"
    )
  );
  assert(
    platformSection.items.some(
      (item) => item.title === "GitHub" && item.url === "https://github.com/harrywesterman/Twinbox"
    )
  );

  const iconByTitle = new Map(
    config.sections.flatMap((section) => section.items.map((item) => [item.title, item.icon]))
  );
  for (const title of [
    "Hubble",
    "Argo CD",
    "Authentik",
    "Grafana",
    "Prometheus",
    "Loki",
    "Proxmox",
    "SeaweedFS App S3 Admin",
    "Web Wizard",
    "Twinbox Portal",
    "Velero UI",
    "pgAdmin 4",
    "AdGuard",
    "Cloudflare",
    "GitHub",
  ]) {
    assert.match(iconByTitle.get(title), /\.(?:svg|png)$/);
  }

  assert.equal(config.appConfig.faviconApi, "local");
  assert.equal(config.appConfig.iconSize, "large");
  assert.equal(config.appConfig.layout, "vertical");
  assert.equal(config.appConfig.theme, "nord-frost");
  assert.equal(config.pageInfo.title, "Admin");
  assert.equal(config.pageInfo.description, "Twinbox Admin start pagina");
});

test("buildDashyConfig hides steps that are not completed", () => {
  const steps = [loadStep("provision-nodes"), loadStep("install-pgadmin4")];

  const stepStateById = new Map([
    ["provision-nodes", { status: "failed", outputs: {} }],
    ["install-pgadmin4", { status: "skipped", outputs: {} }],
  ]);

  const config = buildDashyConfig({
    steps,
    stepStateById,
    cluster: {
      id: "tst",
      slug: "tst",
      dns_domain: "example.com",
      cluster_instance_id: "tst-1",
    },
    workspaceRoot: repoRoot,
  });

  const titles = config.sections.flatMap((section) => section.items.map((item) => item.title));
  assert(!titles.includes("Hubble"));
  assert(!titles.includes("pgAdmin 4"));
  assert(titles.includes("Cloudflare"));
  assert(titles.includes("GitHub"));
});

test("buildDashyConfig uses local icon filenames from manager-web assets in worker runtime layout", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "twinbox-dashy-icons-"));
  const iconRoot = path.join(tempRoot, "manager-web", "src", "assets", "step-icons");
  fs.mkdirSync(iconRoot, { recursive: true });

  for (const fileName of ["install-argocd.svg", "cloudflare.svg", "github.svg", "hetzner.svg"]) {
    fs.copyFileSync(
      path.join(repoRoot, "manager-web", "src", "assets", "step-icons", fileName),
      path.join(iconRoot, fileName)
    );
  }

  try {
    const config = buildDashyConfig({
      steps: [loadStep("install-argocd")],
      stepStateById: new Map([["install-argocd", { status: "succeeded", outputs: {} }]]),
      cluster: {
        id: "tst",
        slug: "tst",
        dns_domain: "example.com",
        cluster_instance_id: "tst-1",
      },
      workspaceRoot: tempRoot,
    });

    const iconByTitle = new Map(
      config.sections.flatMap((section) => section.items.map((item) => [item.title, item.icon]))
    );
    assert.equal(iconByTitle.get("Argo CD"), "install-argocd.svg");
    assert.equal(iconByTitle.get("Cloudflare"), "cloudflare.svg");
    assert.equal(iconByTitle.get("GitHub"), "github.svg");
    assert(![...iconByTitle.values()].some((icon) => icon.includes("webwizard.")));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("buildDashyConfig skips zone-based URLs until the public zone is known", () => {
  const steps = [loadStep("provision-nodes")];
  const stepStateById = new Map([["provision-nodes", { status: "succeeded", outputs: {} }]]);

  const config = buildDashyConfig({
    steps,
    stepStateById,
    cluster: {
      id: "tst",
      slug: "tst",
      dns_domain: "",
      cluster_instance_id: "tst-1",
    },
    workspaceRoot: repoRoot,
  });

  const platformSection = config.sections.find((section) => section.name === "Platform");
  assert(platformSection, "expected Platform section");
  assert(!platformSection.items.some((item) => item.title === "Hubble"));
  assert(platformSection.items.some((item) => item.title === "Cloudflare"));
  assert(platformSection.items.some((item) => item.title === "GitHub"));
});

test("normalizeStepManifest rejects Dashy items with conflicting URL sources", () => {
  const file = path.join(
    repoRoot,
    "categories",
    "talos-cluster",
    "steps",
    "install-pgadmin4",
    "step.yaml"
  );
  const manifest = YAML.parse(fs.readFileSync(file, "utf8"));
  manifest.dashy.items[0].output_url_key = "access_url";

  assert.throws(
    () => normalizeStepManifest(manifest, file, "talos-cluster"),
    /must not define both url_template and output_url_key/
  );
});
