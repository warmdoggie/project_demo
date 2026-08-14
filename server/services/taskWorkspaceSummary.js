const RESULT_JOB_STATUSES = new Set(["succeeded", "manual_review_required", "partial_failed", "partial_cancelled"]);

function latestTimestamp(task, job) {
  return [task?.updatedAt, job?.updatedAt, job?.completedAt, job?.createdAt]
    .filter(Boolean)
    .sort((a, b) => String(a) < String(b) ? 1 : String(a) > String(b) ? -1 : 0)[0];
}

function resultTimestamp(jobs) {
  return jobs
    .filter((job) => RESULT_JOB_STATUSES.has(job?.status))
    .flatMap((job) => [
      job.completedAt,
      job.updatedAt,
      job.createdAt,
      ...(Array.isArray(job.slots) ? job.slots.flatMap((slot) => [slot.completedAt, slot.updatedAt]) : [])
    ].filter(Boolean))
    .sort((a, b) => String(b).localeCompare(String(a)))[0] || null;
}

function workspaceState(task, job) {
  if (task?.status === "draft" && task?.submissionStatus === "preparing") return "submitting";
  if (!job) return task?.status;

  const slots = Array.isArray(job.slots) ? job.slots : [];
  const slotStatuses = slots.map((slot) => slot?.status);
  const activeSlotStates = new Set(["running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
  const hasActiveSlot = slotStatuses.some((status) => activeSlotStates.has(status));
  const hasQueuedSlot = slotStatuses.includes("queued");
  if (Number(job.completedCount || 0) > 0 && (hasActiveSlot || hasQueuedSlot)) return "partial_completed";
  if (hasActiveSlot) return "generating";
  if (hasQueuedSlot) return "queued";
  if (job.status === "manual_review_required" || slotStatuses.includes("manual_review_required")) return "waiting_review";
  if (job.status === "partial_failed") return "partial_failed";
  if (job.status === "partial_cancelled") return "partial_cancelled";
  if (job.status === "cancelled") return "cancelled";
  if (job.status === "failed") return "failed";
  if (job.status === "succeeded") return "completed";
  return "generating";
}

function projectTaskWorkspaceSummary({ task, jobs = [], owner }) {
  const latestJob = [...jobs].sort((a, b) => (
    String(a.createdAt) < String(b.createdAt) ? 1 : String(a.createdAt) > String(b.createdAt) ? -1 : 0
  ))[0];
  const result = {
    id: task.id,
    title: task.title,
    ownerUserId: task.ownerUserId,
    workflowType: task.workflowType,
    updatedAt: latestTimestamp(task, latestJob),
    resultUpdatedAt: resultTimestamp(jobs),
    state: workspaceState(task, latestJob),
    progress: Number(latestJob?.progress || 0),
    completedCount: Number(latestJob?.completedCount || 0),
    requestedCount: Number(latestJob?.requestedCount || 0),
    failedCount: Number(latestJob?.failedCount || 0),
    latestJobId: latestJob?.id
  };
  return owner === undefined ? result : { ...result, owner };
}

module.exports = { projectTaskWorkspaceSummary };
