const assert = require("assert/strict");

let repairModule;
try {
  repairModule = require("./repairPausedFidelityBatch");
} catch (_) {
  repairModule = null;
}

assert.equal(typeof repairModule?.inspectTargets, "function", "Repair module must expose inspectTargets");
assert.equal(typeof repairModule?.repairTargets, "function", "Repair module must expose repairTargets");

const { TARGET_JOB_IDS, inspectTargets, repairTargets } = repairModule;
const { buildPromptSuiteTaskView } = require("../services/promptSuiteTaskView");

function fixture() {
  const taskId = "task_current_suite";
  const generationJobs = TARGET_JOB_IDS.map((id, index) => ({
    id,
    taskId,
    status: "manual_review_required",
    requestedCount: 1,
    modelConfig: { provider: "apimart", model: "gpt-image-2" },
    promptOptimizationItemId: `prompt_item_${index + 1}`,
    canvasSlotId: `suite_slot_${index + 1}`,
    createdAt: `2026-08-01T07:4${index}:00.000Z`,
    slots: [{
      id: `slot_${index + 1}`,
      index: 1,
      status: "manual_review_required",
      assetId: `asset_${index + 1}`,
      versionId: `version_${index + 1}`,
      upstreamTaskId: `upstream_${index + 1}`,
      verificationStatus: "manual_review_required",
      verificationReportId: `report_${index + 1}`,
      verificationScore: 0.4,
      failureCategory: "product_fidelity",
      errorMessage: "需要人工复核",
      lastErrorMessage: "需要人工复核"
    }]
  }));
  return {
    tasks: [{ id: taskId, status: "generation_manual_review_required", updatedAt: "before" }],
    generationJobs,
    generatedVersions: TARGET_JOB_IDS.map((jobId, index) => ({
      id: `version_${index + 1}`,
      taskId,
      jobId,
      slotId: `suite_slot_${index + 1}`,
      assetId: `asset_${index + 1}`,
      promptOptimizationItemId: `prompt_item_${index + 1}`,
      verificationStatus: "manual_review_required",
      verificationReportId: `report_${index + 1}`,
      verificationScore: 0.4
    })),
    assets: TARGET_JOB_IDS.map((_, index) => ({ id: `asset_${index + 1}`, taskId, url: `/uploads/${index + 1}.png` })),
    promptOptimizationItems: TARGET_JOB_IDS.map((_, index) => ({
      id: `prompt_item_${index + 1}`,
      taskId,
      slotInstanceId: `suite_slot_${index + 1}`,
      slotIndex: index + 1,
      slotType: `slot_type_${index + 1}`
    })),
    verificationReports: TARGET_JOB_IDS.map((_, index) => ({ id: `report_${index + 1}`, versionId: `version_${index + 1}` })),
    auditLogs: [{ id: "audit_existing", action: "verification.completed" }]
  };
}

function clone(value) {
  return structuredClone(value);
}

const original = fixture();
const before = clone(original);
const inspection = inspectTargets(original, TARGET_JOB_IDS);
const repaired = repairTargets(original, inspection, "2026-08-01T08:00:00.000Z");
assert.deepEqual(original, before, "Repair calculation must not mutate its input");
assert.equal(repaired.generationJobs.filter((job) => TARGET_JOB_IDS.includes(job.id)).every((job) => (
  job.status === "succeeded"
  && job.slots[0].status === "succeeded"
  && job.slots[0].verificationStatus === "not_required"
  && job.slots[0].upstreamTaskId.startsWith("upstream_")
  && job.slots[0].verificationReportId.startsWith("report_")
)), true);
assert.equal(repaired.generatedVersions.filter((version) => TARGET_JOB_IDS.includes(version.jobId)).every((version) => (
  version.verificationStatus === "not_required"
  && version.verificationReportId.startsWith("report_")
)), true);
assert.deepEqual(repaired.assets, original.assets);
assert.deepEqual(repaired.verificationReports, original.verificationReports);
assert.deepEqual(repaired.auditLogs, original.auditLogs);
assert.equal(repaired.assets, original.assets);
assert.equal(repaired.verificationReports, original.verificationReports);
assert.equal(repaired.auditLogs, original.auditLogs);
assert.equal(repaired.tasks[0].status, "generated");
const promptSuite = buildPromptSuiteTaskView({
  jobs: repaired.generationJobs,
  items: repaired.promptOptimizationItems,
  versions: repaired.generatedVersions
});
assert.equal(promptSuite.entries.length, 6);
assert.equal(promptSuite.entries.every((entry) => entry.status === "succeeded" && entry.verificationStatus === "not_required"), true);

const invalidFixtures = [
  (db) => { db.generationJobs.pop(); },
  (db) => { db.generationJobs[0].taskId = "task_other"; },
  (db) => { db.generationJobs[0].status = "succeeded"; },
  (db) => { db.generationJobs[0].slots[0].status = "succeeded"; },
  (db) => { db.generationJobs[0].slots.push({ ...db.generationJobs[0].slots[0], id: "slot_extra" }); },
  (db) => { db.assets = db.assets.filter((asset) => asset.id !== "asset_1"); },
  (db) => { db.generatedVersions = db.generatedVersions.filter((version) => version.id !== "version_1"); },
  (db) => { db.generatedVersions[0].jobId = TARGET_JOB_IDS[1]; }
];

for (const mutate of invalidFixtures) {
  const invalid = fixture();
  mutate(invalid);
  const snapshot = clone(invalid);
  assert.throws(() => inspectTargets(invalid, TARGET_JOB_IDS));
  assert.deepEqual(invalid, snapshot, "Failed inspection must not mutate data");
}

const rerun = fixture();
rerun.generationJobs.push({
  ...rerun.generationJobs[0],
  id: "job_newer_rerun",
  status: "running",
  createdAt: "2026-08-01T09:00:00.000Z",
  slots: [{ ...rerun.generationJobs[0].slots[0], id: "slot_newer_rerun", status: "running" }]
});
assert.throws(() => inspectTargets(rerun, TARGET_JOB_IDS), /当前套图/);

console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
