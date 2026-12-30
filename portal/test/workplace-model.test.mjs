import test from "node:test";
import assert from "node:assert/strict";
import { workplaceStatus } from "../src/workplace-model.js";

test("workplace status uses clear labels for each lifecycle state", () => {
  assert.equal(workplaceStatus("ready").label, "Beschikbaar");
  assert.equal(workplaceStatus("running").tone, "online");
  assert.equal(workplaceStatus("stopped").label, "Gestopt");
  assert.equal(workplaceStatus("error").tone, "error");
  assert.equal(workplaceStatus(null).label, "Nog niet aangemaakt");
  assert.equal(workplaceStatus("ready", { busy: true }).label, "Bezig");
  assert.equal(workplaceStatus(null, { enabled: false }).label, "Niet geconfigureerd");
});
