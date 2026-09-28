const { createId } = require("../utils/ids");

const TERMINAL_STATUSES = new Set(["succeeded", "manual_review_required", "failed", "cancelled"]);
const STATUS_TRANSITIONS = {
  queued: new Set(["running", "submitting", "failed", "cancelled"]),
  running: new Set(["saving", "failed"]),
  submitting: new Set(["polling", "saving", "queued", "failed", "cancelled"]),
  polling: new Set(["waiting_recovery", "saving", "queued", "failed", "cancelled"]),
  waiting_recovery: new Set(["polling", "failed", "cancelled"]),
  saving: new Set(["verifying", "succeeded", "failed"]),
  verifying: new Set(["succeeded", "manual_review_required", "failed"]),
  manual_review_required: new Set(["succeeded", "queued"]),
  succeeded: new Set(),
  failed: new Set(["queued", "polling"]),
  cancelled: new Set()
};

function createSlots(jobId, count, slotInputAssetIds) {
  return Array.from({ length: count }, (_, index) => ({
    id: createId("slot"),
    jobId,
    index: index + 1,
    status: "queued",
    ...(Array.isArray(slotInputAssetIds?.[index]) && slotInputAssetIds[index].length
      ? { inputAssetIds: [...slotInputAssetIds[index]] }
      : {}),
    createdAt: new Date().toISOString()
  }));
}

function patchSlot(slots, slotId, patch) {
  let matched = false;
  const nextSlots = slots.map((slot) => {
    if (slot.id !== slotId) return slot;
    matched = true;
    if (
      patch.status
      && patch.status !== slot.status
      && !STATUS_TRANSITIONS[slot.status]?.has(patch.status)
    ) {
      throw new Error(`Invalid slot transition ${slot.status} -> ${patch.status}`);
    }
    return { ...slot, ...patch };
  });

  if (!matched) throw new Error(`Generation slot ${slotId} was not found`);
  return nextSlots;
}

function summarizeSlots(slots) {
  const requestedCount = slots.length;
  const succeededCount = slots.filter((slot) => slot.status === "succeeded").length;
  const failedCount = slots.filter((slot) => slot.status === "failed").length;
  const manualReviewCount = slots.filter((slot) => slot.status === "manual_review_required").length;
  const cancelledCount = slots.filter((slot) => slot.status === "cancelled").length;
  const completedCount = succeededCount;
  const terminalCount = slots.filter((slot) => TERMINAL_STATUSES.has(slot.status)).length;
  const progress = requestedCount
    ? Math.round((terminalCount / requestedCount) * 100)
    : 0;

  let status = slots.some((slot) => slot.status !== "queued") ? "running" : "queued";
  if (requestedCount > 0 && terminalCount === requestedCount) {
    if (cancelledCount > 0) {
      status = succeededCount > 0 || manualReviewCount > 0 ? "partial_cancelled" : "cancelled";
    } else {
      status = failedCount === 0
        ? manualReviewCount > 0 ? "manual_review_required" : "succeeded"
        : succeededCount === 0 && manualReviewCount === 0
          ? "failed"
          : "partial_failed";
    }
  }

  return {
    requestedCount,
    completedCount,
    succeededCount,
    failedCount,
    manualReviewCount,
    cancelledCount,
    terminalCount,
    progress,
    status
  };
}

module.exports = {
  createSlots,
  patchSlot,
  summarizeSlots
};
