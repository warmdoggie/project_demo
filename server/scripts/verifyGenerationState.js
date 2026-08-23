const {
  createSlots,
  patchSlot,
  summarizeSlots
} = require("../services/generationState");
const {
  ACCEPTED_GENERATION_TIMEOUT_MS,
  GENERATION_TIMEOUT_MS,
  generationDeadlineTime,
  isGenerationExpired,
  isGenerationSlow,
  generationTimeoutError
} = require("../services/generationDeadline");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const deadlineSlot = { startedAt: "2026-01-01T00:00:00.000Z" };
expect(GENERATION_TIMEOUT_MS === 300000, "Generation timeout must be exactly five minutes");
expect(generationDeadlineTime(deadlineSlot) === Date.parse("2026-01-01T00:05:00.000Z"),
  "Generation deadline should start from the first submission time");
expect(isGenerationExpired(deadlineSlot, Date.parse("2026-01-01T00:05:00.000Z")),
  "an unaccepted generation expires at the five-minute boundary");
const acceptedDeadlineSlot = { ...deadlineSlot, upstreamTaskId: "task_accepted" };
expect(ACCEPTED_GENERATION_TIMEOUT_MS === 30 * 60 * 1000,
  "accepted generation recovery retains the thirty-minute upper bound");
expect(isGenerationSlow(acceptedDeadlineSlot, Date.parse("2026-01-01T00:05:00.000Z")),
  "an accepted generation is slow rather than failed at five minutes");
expect(generationDeadlineTime(acceptedDeadlineSlot) === Date.parse("2026-01-01T00:30:00.000Z"),
  "an accepted generation keeps polling the original task for thirty minutes");
expect(!isGenerationExpired(deadlineSlot, Date.parse("2026-01-01T00:04:59.999Z")),
  "Generation should remain active one millisecond before the deadline");
expect(isGenerationExpired(deadlineSlot, Date.parse("2026-01-01T00:05:00.000Z")),
  "Generation should expire exactly at the deadline");
const timeoutError = generationTimeoutError(deadlineSlot);
expect(timeoutError.failureCategory === "timeout" && timeoutError.providerStatus === "timeout",
  "Generation timeout should have a stable terminal diagnostic");
expect(timeoutError.message === "生成超过 5 分钟，请重试", "Generation timeout should use localized retry copy");

const slots = createSlots("job_demo", 6);
expect(slots.length === 6, "Suite job should create six slots");
expect(
  slots.map((slot) => slot.index).join(",") === "1,2,3,4,5,6",
  "Slots should remain ordered"
);
expect(
  slots.every((slot) => slot.jobId === "job_demo" && slot.status === "queued"),
  "New slots should belong to the job and start queued"
);

let invalidTransitionRejected = false;
try {
  patchSlot(slots, slots[0].id, { status: "succeeded" });
} catch {
  invalidTransitionRejected = true;
}
expect(invalidTransitionRejected, "Queued slots must not jump directly to succeeded");

let current = slots;
for (const slot of current.slice(0, 3)) {
  current = patchSlot(current, slot.id, {
    status: "running",
    startedAt: new Date().toISOString()
  });
  current = patchSlot(current, slot.id, { status: "saving" });
  current = patchSlot(current, slot.id, {
    status: "succeeded",
    completedAt: new Date().toISOString()
  });
}

let summary = summarizeSlots(current);
expect(
  summary.completedCount === 3 && summary.progress === 50,
  "Three of six successful slots should be 50 percent"
);
expect(summary.status === "running", "A partially processed job should remain running");

current = current.map((slot, index) => ({
  ...slot,
  status: index === 5 ? "failed" : "succeeded",
  completedAt: new Date().toISOString()
}));
summary = summarizeSlots(current);
expect(summary.status === "partial_failed", "Mixed terminal results should be partial_failed");
expect(summary.progress === 100, "All terminal slots should report 100 percent processed");
expect(
  summary.completedCount === 5 && summary.failedCount === 1,
  "Summary should separate successful and failed counts"
);

let recoverySlots = createSlots("job_recovery", 1);
recoverySlots = patchSlot(recoverySlots, recoverySlots[0].id, { status: "submitting", attemptCount: 1 });
recoverySlots = patchSlot(recoverySlots, recoverySlots[0].id, { status: "polling", upstreamTaskId: "task_accepted" });
recoverySlots = patchSlot(recoverySlots, recoverySlots[0].id, { status: "waiting_recovery", nextRetryAt: new Date().toISOString() });
const waitingSummary = summarizeSlots(recoverySlots);
expect(waitingSummary.status === "running", "Waiting recovery should remain non-terminal");
expect(waitingSummary.failedCount === 0 && waitingSummary.progress < 100, "Waiting recovery must not count as failure");
recoverySlots = patchSlot(recoverySlots, recoverySlots[0].id, { status: "polling" });
recoverySlots = patchSlot(recoverySlots, recoverySlots[0].id, { status: "saving" });
recoverySlots = patchSlot(recoverySlots, recoverySlots[0].id, { status: "succeeded" });
expect(summarizeSlots(recoverySlots).status === "succeeded", "Recovered polling slot should complete normally");

let verifyingSlots = createSlots("job_verifying", 1);
verifyingSlots = patchSlot(verifyingSlots, verifyingSlots[0].id, { status: "running" });
verifyingSlots = patchSlot(verifyingSlots, verifyingSlots[0].id, { status: "saving" });
verifyingSlots = patchSlot(verifyingSlots, verifyingSlots[0].id, { status: "verifying" });
expect(summarizeSlots(verifyingSlots).status === "running", "Fidelity verification remains non-terminal");
expect(summarizeSlots(verifyingSlots).progress < 100, "A report must exist before the job reaches 100 percent");
verifyingSlots = patchSlot(verifyingSlots, verifyingSlots[0].id, { status: "succeeded" });
expect(summarizeSlots(verifyingSlots).status === "succeeded", "Verified slots can complete");

let cancelledSlots = createSlots("job_cancelled", 3);
cancelledSlots = patchSlot(cancelledSlots, cancelledSlots[0].id, {
  status: "cancelled", cancelledAt: new Date().toISOString()
});
cancelledSlots = patchSlot(cancelledSlots, cancelledSlots[1].id, { status: "running" });
cancelledSlots = patchSlot(cancelledSlots, cancelledSlots[1].id, { status: "saving" });
cancelledSlots = patchSlot(cancelledSlots, cancelledSlots[1].id, { status: "succeeded" });
cancelledSlots = patchSlot(cancelledSlots, cancelledSlots[2].id, {
  status: "cancelled", cancelledAt: new Date().toISOString()
});
const partialCancelled = summarizeSlots(cancelledSlots);
expect(partialCancelled.cancelledCount === 2, "Cancelled slots should be counted separately");
expect(partialCancelled.status === "partial_cancelled", "Success plus cancellation should be partial_cancelled");
expect(partialCancelled.terminalCount === 3 && partialCancelled.progress === 100, "Cancellation should be terminal");

const allCancelled = summarizeSlots(createSlots("job_all_cancelled", 2).map((slot) => ({
  ...slot, status: "cancelled"
})));
expect(allCancelled.status === "cancelled", "Cancellation without success should finish as cancelled");

let waitingCancellation = createSlots("job_waiting_cancelled", 1);
waitingCancellation = patchSlot(waitingCancellation, waitingCancellation[0].id, { status: "submitting" });
waitingCancellation = patchSlot(waitingCancellation, waitingCancellation[0].id, { status: "polling" });
waitingCancellation = patchSlot(waitingCancellation, waitingCancellation[0].id, { status: "waiting_recovery" });
waitingCancellation = patchSlot(waitingCancellation, waitingCancellation[0].id, { status: "cancelled" });
expect(summarizeSlots(waitingCancellation).status === "cancelled", "Local recovery can be cancelled");

let cancelledTransitionRejected = false;
try {
  patchSlot(waitingCancellation, waitingCancellation[0].id, { status: "succeeded" });
} catch {
  cancelledTransitionRejected = true;
}
expect(cancelledTransitionRejected, "Cancelled slots must never revive");

console.log(JSON.stringify({ ok: true, cases: 23 }, null, 2));
