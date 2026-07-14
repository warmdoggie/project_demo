const {
  createSlots,
  patchSlot,
  summarizeSlots
} = require("../services/generationState");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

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

console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
