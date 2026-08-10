const assert = require("node:assert/strict");
const { createVisualAnnotationPrefillService } = require("../services/visualAnnotationPrefillService");

const admin = { id: "admin_1", role: "admin" };
const annotator = { id: "annotator_a", role: "operator" };

function sample(index) {
  return {
    id: `visual_annotation_sample_${String(index).padStart(2, "0")}`,
    projectId: "visual_annotation_project_1",
    sampleId: `sample_${String(index).padStart(3, "0")}`,
    referenceAssetId: `reference_${String(index).padStart(2, "0")}`,
    manifestSample: {
      normalizedCategory: "cosmetics",
      slot: "hero",
      suiteId: index % 2 === 0 ? `suite_${index}` : undefined
    },
    contextFlags: { hasCopy: false, hasPerson: false, hasProps: false, isComparison: false, isSkuSeries: false }
  };
}

function database() {
  const samples = Array.from({ length: 30 }, (_, index) => sample(index + 1));
  return {
    visualAnnotationProjects: [{
      id: "visual_annotation_project_1",
      status: "prepared",
      roles: { annotatorAId: annotator.id, annotatorBId: "annotator_b", adjudicatorId: "adjudicator_1" },
      preparedManifest: { payloadDigest: "a".repeat(64), payload: { samples: samples.map((entry) => entry.manifestSample) }, signature: "prepared-manifest-signature" }
    }],
    visualAnnotationSamples: samples,
    referenceAssets: samples.map((entry) => ({ id: entry.referenceAssetId, objectKey: `frame/reference-assets/${entry.referenceAssetId}/source.png` })),
    visualPrefillBatches: [],
    auditLogs: []
  };
}

function createService(options = {}) {
  let db = database();
  let providerCalls = 0;
  const idCounts = new Map();
  const service = createVisualAnnotationPrefillService({
    readDatabase: async () => db,
    updateDatabase: async (updater) => { db = await updater(db); return db; },
    createId: (prefix) => {
      const count = (idCounts.get(prefix) || 0) + 1;
      idCounts.set(prefix, count);
      return `${prefix}_${count}`;
    },
    randomInt: () => 0,
    simulatePrefill: (input) => {
      providerCalls += 0;
      if (options.failSampleId === input.sample.id) throw new Error("simulated model failure");
      return input.fields.map((field) => ({
        fieldId: field.fieldId,
        state: "unknown",
        value: null,
        confidence: 0,
        evidenceRegions: []
      }));
    },
    clock: () => new Date("2026-08-07T02:00:00.000Z")
  });
  return { service, getDatabase: () => db, providerCalls: () => providerCalls };
}

async function approve(service) {
  const estimate = await service.estimatePrefill("visual_annotation_project_1", admin);
  assert.deepEqual(estimate, {
    id: "prefill_estimate_1",
    projectId: "visual_annotation_project_1",
    mode: "simulation",
    model: "visual-analyzer-simulated",
    imageCount: 30,
    assistedCount: 24,
    manualCount: 6,
    estimatedCalls: 24,
    estimatedCostCny: 0
  });
  assert.equal(Object.hasOwn(estimate, "assignments"), false, "administrator estimates must not expose per-sample assignments");
  const approval = await service.approveSimulatedPrefill({ projectId: "visual_annotation_project_1", estimateId: estimate.id, actor: admin });
  assert.equal(approval.assistedCount, 24);
  assert.equal(approval.manualCount, 6);
  assert.equal(Object.hasOwn(approval, "assignments"), false, "administrator approval must not expose per-sample assignments");
  return { estimate, approval };
}

async function verify() {
  const standard = createService();
  await approve(standard.service);
  const batches = standard.getDatabase().visualPrefillBatches;
  assert.equal(batches.length, 1);
  assert.equal(batches[0].assignments.filter((entry) => entry.mode === "assisted").length, 24);
  assert.equal(batches[0].assignments.filter((entry) => entry.mode === "manual").length, 6);
  assert.equal(standard.providerCalls(), 0, "simulation must never call a provider");

  const originalBatch = JSON.parse(JSON.stringify(batches[0]));
  const originalAuditCount = standard.getDatabase().auditLogs.length;
  const repeatedApproval = await standard.service.approveSimulatedPrefill({
    projectId: "visual_annotation_project_1",
    estimateId: originalBatch.estimateId,
    actor: admin
  });
  assert.equal(repeatedApproval.id, originalBatch.estimateId, "retrying the accepted estimate must be idempotent");
  assert.equal(standard.getDatabase().visualPrefillBatches.length, 1, "an approval retry must not create a second randomized batch");
  assert.deepEqual(standard.getDatabase().visualPrefillBatches[0], originalBatch, "the accepted assignment lineage must remain immutable");
  assert.equal(standard.getDatabase().auditLogs.length, originalAuditCount, "an approval retry must not append another approval event");
  assert.equal(standard.getDatabase().visualAnnotationProjects[0].activePrefillBatchId, originalBatch.id, "the project must bind reads to one immutable prefill batch");

  const laterEstimate = await standard.service.estimatePrefill("visual_annotation_project_1", admin);
  await assert.rejects(
    () => standard.service.approveSimulatedPrefill({ projectId: "visual_annotation_project_1", estimateId: laterEstimate.id, actor: admin }),
    (error) => error.code === "VISUAL_ANNOTATION_PREFILL_ALREADY_APPROVED"
  );
  assert.deepEqual(standard.getDatabase().visualPrefillBatches[0], originalBatch, "a later estimate must not replace the active assignment lineage");

  const assisted = batches[0].assignments.find((entry) => entry.mode === "assisted");
  const manual = batches[0].assignments.find((entry) => entry.mode === "manual");
  const assistedInput = await standard.service.annotationInputFor({ projectId: "visual_annotation_project_1", sampleId: assisted.sampleId, actor: annotator });
  const manualInput = await standard.service.annotationInputFor({ projectId: "visual_annotation_project_1", sampleId: manual.sampleId, actor: annotator });
  assert.equal(assistedInput.imageUrl, "/api/stored-objects/reference-assets/reference_01");
  assert.ok(assistedInput.prefillValues && Object.keys(assistedInput.prefillValues).length > 0);
  assert.equal(manualInput.prefillValues, null);
  [assistedInput, manualInput].forEach((input) => {
    assert.equal(Object.hasOwn(input, "assignmentMode"), false, "annotators must not receive formal assignment mode");
    assert.equal(Object.hasOwn(input, "assistedCount"), false);
    assert.equal(Object.hasOwn(input, "manualCount"), false);
    assert.equal(Object.hasOwn(input, "estimate"), false);
  });
  await assert.rejects(
    () => standard.service.estimatePrefill("visual_annotation_project_1", admin, { mode: "live" }),
    (error) => error.code === "VISUAL_ANNOTATION_LIVE_PREFILL_DISABLED"
  );

  const failed = createService({ failSampleId: "visual_annotation_sample_01" });
  await approve(failed.service);
  const failedBatch = failed.getDatabase().visualPrefillBatches[0];
  const failure = failedBatch.assignments.find((entry) => entry.sampleId === "visual_annotation_sample_01");
  assert.equal(failure.mode, "assisted", "simulation failures must not rewrite the randomized assignment");
  assert.equal(failure.prefillStatus, "failed");
  assert.equal(failure.prefill, undefined);
  assert.deepEqual(failure.technicalError, { code: "VISUAL_ANNOTATION_PREFILL_SIMULATION_FAILED" });
  assert.equal(failedBatch.assignments.filter((entry) => entry.prefillStatus === "ready").length, 23);
  const remainingInputs = await Promise.all(failedBatch.assignments
    .filter((entry) => entry.sampleId !== failure.sampleId)
    .map((entry) => failed.service.annotationInputFor({ projectId: "visual_annotation_project_1", sampleId: entry.sampleId, actor: annotator })));
  assert.equal(remainingInputs.length, 29, "one failed simulation must not make other samples unavailable");
  const failedInput = await failed.service.annotationInputFor({ projectId: "visual_annotation_project_1", sampleId: failure.sampleId, actor: annotator });
  assert.equal(failedInput.prefillValues, null, "failed simulation must expose empty editable controls");
  assert.deepEqual(failedInput.technicalState, { code: "VISUAL_ANNOTATION_PREFILL_SIMULATION_FAILED" });
  assert.equal(failed.providerCalls(), 0);

  console.log(JSON.stringify({ ok: true, providerCalls: 0, assisted: 24, manual: 6 }, null, 2));
}

verify().catch((error) => { console.error(error); process.exit(1); });
