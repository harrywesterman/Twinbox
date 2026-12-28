import test from "node:test";
import assert from "node:assert/strict";

import {
  buildProvisionSuggestionAnswerUpdates,
  buildSuggestedProvisionInputs,
  mergeSuggestedProvisionDraft,
} from "../src/provision-defaults.js";

const stepInputs = [
  { id: "name", default: "twinbox-cluster" },
  { id: "start_vmid", default: 200 },
  { id: "vip_ip", default: "" },
  { id: "node_prefix_length", default: "" },
  { id: "gateway_ip", default: "" },
  { id: "dns_servers", default: "1.1.1.1,8.8.8.8" },
  { id: "dns_domain", default: "localdomain" },
];

test("mergeSuggestedProvisionDraft refreshes auto-filled values when the suggestion changes", () => {
  const previousSuggested = buildSuggestedProvisionInputs({
    name_suggestion: "twinbox-development",
    start_vmid: 119,
    vip_ip: "192.168.2.54",
    node_prefix_length: 24,
    gateway_ip: "192.168.2.1",
    dns_servers: ["1.1.1.1"],
    dns_domain: "",
  });

  const currentDraft = {
    name: "twinbox-development",
    start_vmid: 119,
    vip_ip: "192.168.2.54",
    node_prefix_length: 24,
    gateway_ip: "192.168.2.1",
    dns_servers: "1.1.1.1",
    dns_domain: "",
  };

  const nextSuggested = {
    name_suggestion: "twinbox-development",
    start_vmid: 119,
    vip_ip: "192.168.2.54",
    node_prefix_length: 24,
    gateway_ip: "192.168.2.1",
    dns_servers: ["1.1.1.1"],
    dns_domain: "",
  };

  const merged = mergeSuggestedProvisionDraft({
    currentDraft,
    previousSuggested,
    suggestionData: nextSuggested,
    stepInputs,
  });

  assert.equal(merged.start_vmid, 119);
});

test("mergeSuggestedProvisionDraft preserves manual overrides while updating untouched fields", () => {
  const previousSuggested = buildSuggestedProvisionInputs({
    name_suggestion: "twinbox-development",
    start_vmid: 119,
    vip_ip: "192.168.2.54",
    node_prefix_length: 24,
    gateway_ip: "172.18.0.1",
    dns_servers: ["127.0.0.11"],
    dns_domain: "localdomain",
  });

  const currentDraft = {
    name: "twinbox-development",
    start_vmid: 119,
    vip_ip: "192.168.2.54",
    node_prefix_length: 24,
    gateway_ip: "192.168.2.1",
    dns_servers: "1.1.1.1",
    dns_domain: "",
  };

  const nextSuggested = {
    name_suggestion: "twinbox-development",
    start_vmid: 119,
    vip_ip: "192.168.2.54",
    node_prefix_length: 24,
    gateway_ip: "192.168.2.1",
    dns_servers: ["1.1.1.1"],
    dns_domain: "",
  };

  const merged = mergeSuggestedProvisionDraft({
    currentDraft,
    previousSuggested,
    suggestionData: nextSuggested,
    stepInputs,
  });

  assert.equal(merged.gateway_ip, "192.168.2.1");
  assert.equal(merged.dns_servers, "1.1.1.1");
  assert.equal(merged.dns_domain, "");
});

test("mergeSuggestedProvisionDraft never overwrites dirty fields", () => {
  const merged = mergeSuggestedProvisionDraft({
    currentDraft: {
      dns_domain: "",
      gateway_ip: "192.168.2.1",
    },
    previousSuggested: {
      dns_domain: "corp.internal",
      gateway_ip: "172.18.0.1",
    },
    suggestionData: {
      dns_domain: "corp.internal",
      gateway_ip: "192.168.2.1",
    },
    stepInputs,
    dirtyFields: {
      dns_domain: true,
    },
  });

  assert.equal(merged.dns_domain, "");
  assert.equal(merged.gateway_ip, "192.168.2.1");
});

test("mergeSuggestedProvisionDraft replaces first-load defaults with a live suggestion", () => {
  const merged = mergeSuggestedProvisionDraft({
    currentDraft: {
      name: "twinbox-cluster",
      start_vmid: 200,
      vip_ip: "",
      node_prefix_length: "",
      gateway_ip: "",
      dns_servers: "1.1.1.1,8.8.8.8",
      dns_domain: "",
    },
    previousSuggested: {},
    suggestionData: {
      name_suggestion: "twinbox-lab",
      start_vmid: 212,
      vip_ip: "192.168.2.54",
      node_prefix_length: 24,
      gateway_ip: "192.168.2.1",
      dns_servers: ["1.1.1.1", "8.8.8.8"],
      dns_domain: "",
    },
    stepInputs,
  });

  assert.equal(merged.name, "twinbox-lab");
  assert.equal(merged.vip_ip, "192.168.2.54");
  assert.equal(merged.gateway_ip, "192.168.2.1");
});

test("buildProvisionSuggestionAnswerUpdates persists the suggested cluster name and start VMID", () => {
  const updates = buildProvisionSuggestionAnswerUpdates({
    suggestionData: {
      name_suggestion: "twinbox-prd",
      start_vmid: 115,
      vip_ip: "192.168.2.210",
      node_prefix_length: 24,
      gateway_ip: "192.168.2.1",
      dns_servers: ["1.1.1.1", "8.8.8.8"],
      dns_domain: "",
    },
    currentDraft: {},
    dirtyFields: {},
    vmIpMap: { "cp-1": "192.168.2.211" },
  });

  assert.equal(updates.name, "twinbox-prd");
  assert.equal(updates.start_vmid, 115);
  assert.equal(updates.vip_ip, "192.168.2.210");
  assert.equal(updates.node_prefix_length, 24);
  assert.equal(updates.gateway_ip, "192.168.2.1");
  assert.equal(updates.dns_servers, "1.1.1.1,8.8.8.8");
  assert.equal(updates.dns_domain, "");
  assert.deepEqual(updates.vm_ip_map, { "cp-1": "192.168.2.211" });
});

test("buildProvisionSuggestionAnswerUpdates keeps manually edited cluster name and start VMID", () => {
  const updates = buildProvisionSuggestionAnswerUpdates({
    suggestionData: {
      name_suggestion: "twinbox-prd",
      start_vmid: 115,
      vip_ip: "192.168.2.210",
      node_prefix_length: 24,
      gateway_ip: "192.168.2.1",
      dns_servers: ["1.1.1.1"],
      dns_domain: "",
    },
    currentDraft: {
      name: "custom-cluster",
      start_vmid: 300,
    },
    dirtyFields: {
      name: true,
      start_vmid: true,
    },
  });

  assert.equal(updates.name, undefined);
  assert.equal(updates.start_vmid, undefined);
  assert.equal(updates.vip_ip, "192.168.2.210");
});
