import test from "node:test";
import assert from "node:assert/strict";

import { isAdminAppJobActive, pollAdminAppJob } from "../src/admin-apps-job-poll.js";

function createJobResponder(jobs, logs = [{ line: "ok" }]) {
  const requested = [];
  function requestJson(url) {
    requested.push(url);
    if (url.endsWith("/logs")) {
      return Promise.resolve({ lines: logs });
    }
    const next = jobs.length > 1 ? jobs.shift() : jobs[0];
    if (next instanceof Error) {
      return Promise.reject(next);
    }
    return Promise.resolve(next);
  }
  return { requestJson, requested };
}

test("job activity helper recognizes active and terminal statuses", () => {
  assert.equal(isAdminAppJobActive("pending"), true);
  assert.equal(isAdminAppJobActive("running"), true);
  assert.equal(isAdminAppJobActive("cancel_requested"), true);
  assert.equal(isAdminAppJobActive("succeeded"), false);
  assert.equal(isAdminAppJobActive("failed"), false);
  assert.equal(isAdminAppJobActive("canceled"), false);
  assert.equal(isAdminAppJobActive(undefined), false);
});

test("polling forwards updates and resolves when the job reaches a terminal state", async () => {
  const { requestJson } = createJobResponder([
    { id: "job-1", status: "running" },
    { id: "job-1", status: "succeeded" },
  ]);
  const updates = [];
  const sleeps = [];

  const result = await pollAdminAppJob({
    jobId: "job-1",
    requestJson,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    onUpdate: (job, lines) => updates.push({ status: job.status, lines }),
  });

  assert.equal(result.status, "succeeded");
  assert.deepEqual(updates, [
    { status: "running", lines: [{ line: "ok" }] },
    { status: "succeeded", lines: [{ line: "ok" }] },
  ]);
  assert.deepEqual(sleeps, [2000]);
});

test("polling retries transient network failures and keeps going", async () => {
  const { requestJson, requested } = createJobResponder([
    { id: "job-1", status: "running" },
    new TypeError("Failed to fetch"),
    new TypeError("Failed to fetch"),
    { id: "job-1", status: "succeeded" },
  ]);
  let sleepCount = 0;

  const result = await pollAdminAppJob({
    jobId: "job-1",
    requestJson,
    sleep: async () => {
      sleepCount += 1;
    },
    onUpdate: () => {},
  });

  assert.equal(result.status, "succeeded");
  assert.equal(sleepCount, 3);
  assert.ok(requested.filter((url) => url.endsWith("/logs")).length >= 3);
});

test("polling retries server errors but surfaces client errors immediately", async () => {
  const serverError = Object.assign(new Error("upstream unavailable"), { status: 503 });
  const { requestJson: retryRequest } = createJobResponder([
    { id: "job-1", status: "running" },
    serverError,
    { id: "job-1", status: "succeeded" },
  ]);
  let retrySleeps = 0;
  const retried = await pollAdminAppJob({
    jobId: "job-1",
    requestJson: retryRequest,
    sleep: async () => {
      retrySleeps += 1;
    },
  });
  assert.equal(retried.status, "succeeded");
  assert.equal(retrySleeps, 2);

  const forbidden = Object.assign(new Error("app job access required"), { status: 403 });
  const { requestJson: forbiddenRequest } = createJobResponder([forbidden]);
  let forbiddenSleeps = 0;
  await assert.rejects(
    pollAdminAppJob({
      jobId: "job-1",
      requestJson: forbiddenRequest,
      sleep: async () => {
        forbiddenSleeps += 1;
      },
    }),
    /app job access required/
  );
  assert.equal(forbiddenSleeps, 0);
});

test("polling gives up after the configured number of consecutive errors", async () => {
  const { requestJson } = createJobResponder([new TypeError("Failed to fetch")]);
  let sleepCount = 0;

  await assert.rejects(
    pollAdminAppJob({
      jobId: "job-1",
      requestJson,
      sleep: async () => {
        sleepCount += 1;
      },
      maxConsecutiveErrors: 3,
    }),
    /Failed to fetch/
  );
  assert.equal(sleepCount, 2);
});
