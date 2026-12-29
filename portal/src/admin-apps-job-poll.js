const ACTIVE_JOB_STATUSES = new Set(["pending", "running", "cancel_requested"]);

export function isAdminAppJobActive(status) {
  return ACTIVE_JOB_STATUSES.has(String(status || ""));
}

function isTransientPollError(error) {
  const status = Number(error?.status || 0);
  return !status || status === 408 || status === 429 || status >= 500;
}

export async function pollAdminAppJob({
  jobId,
  requestJson,
  sleep,
  onUpdate,
  intervalMs = 2000,
  maxConsecutiveErrors = 5,
}) {
  const encodedJobId = encodeURIComponent(jobId);
  let consecutiveErrors = 0;

  while (true) {
    try {
      const [jobPayload, logsPayload] = await Promise.all([
        requestJson(`/api/admin/apps/jobs/${encodedJobId}`),
        requestJson(`/api/admin/apps/jobs/${encodedJobId}/logs`),
      ]);

      consecutiveErrors = 0;
      if (onUpdate) {
        onUpdate(jobPayload, Array.isArray(logsPayload?.lines) ? logsPayload.lines : []);
      }

      if (!isAdminAppJobActive(jobPayload?.status)) {
        return jobPayload;
      }
    } catch (error) {
      if (!isTransientPollError(error) || consecutiveErrors + 1 >= maxConsecutiveErrors) {
        throw error;
      }
      consecutiveErrors += 1;
    }

    await sleep(intervalMs);
  }
}
