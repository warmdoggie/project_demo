const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { emptyDatabase } = require("../repositories/jsonRepository");
const { createDevelopmentVisualPrefillService, REPORT_LABELS } = require("../services/developmentVisualPrefillService");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");

const admin = { id: "admin-1", role: "admin" };
const context = {
  category: "face",
  slotId: "hero",
  hasCopy: false,
  hasPerson: false,
  hasProps: false,
  isSuite: false,
  isComparison: false,
  isSkuSeries: false
};
const fields = selectApplicableFields(context);

function observedValue(field) {
  if (field.dataType === "number") return field.allowedValues.includes("positive_integer") ? 1 : 0.5;
  if (field.dataType === "array") return [field.allowedValues[0]];
  return field.allowedValues[0];
}

function completeValues({ flagged = false } = {}) {
  return fields.map((field, index) => ({
    fieldId: field.fieldId,
    state: "observed",
    value: observedValue(field),
    confidence: flagged && index === 0 ? 0.7 : 0.95,
    evidenceRegions: field.evidenceType === "observation" ? [{ x: 0, y: 0, width: 1, height: 1 }] : [],
    note: "visible"
  }));
}

function modelResult({ flagged = false, latency = 10, tokens = 5, providerCallCount = 1, repaired = false } = {}) {
  return {
    values: completeValues({ flagged }),
    repaired,
    provenance: {
      provider: "qwen",
      requestedModel: "qwen-vl-requested",
      resolvedModel: "qwen-vl-resolved",
      providerLatencyMs: latency,
      providerCallCount,
      usage: { available: true, promptTokens: tokens - 2, completionTokens: 2, totalTokens: tokens },
      providerRequestId: "safe-request-id",
      attempts: [{ attemptNumber: 1, status: "valid", responseHash: "safe-digest" }],
      rawResponse: "SECRET RAW PROVIDER RESPONSE"
    }
  };
}

function database() {
  const samples = [1, 2].map((index) => ({
    id: `sample-${index}`,
    projectId: "project-1",
    sampleId: `manifest-sample-${index}`,
    referenceAssetId: `private-reference-${index}`,
    manifestSample: { normalizedCategory: "face", slot: "hero" },
    contextFlags: { hasCopy: false, hasPerson: false, hasProps: false, isComparison: false, isSkuSeries: false }
  }));
  return {
    ...emptyDatabase,
    visualAnnotationProjects: [{
      id: "project-1",
      status: "prepared",
      ontologyVersion: VISUAL_ONTOLOGY_VERSION,
      roles: { annotatorAId: "annotator-a", annotatorBId: "annotator-b", adjudicatorId: "adjudicator" },
      preparedManifest: { payloadDigest: "a".repeat(64) }
    }],
    visualAnnotationSamples: samples,
    referenceAssets: samples.map((sample) => ({ id: sample.referenceAssetId, privateUrl: `https://private.invalid/${sample.id}?secret=token` })),
    auditLogs: []
  };
}

function createHarness(options = {}) {
  let db = database();
  let now = Date.parse("2026-08-14T01:00:00.000Z");
  let idCounter = 0;
  const appendAuditLog = (current, event) => ({
    ...current,
    auditLogs: [{ id: `audit-${current.auditLogs.length + 1}`, ...event }, ...current.auditLogs]
  });
  const projectService = {
    getProjectInternal: async (projectId) => {
      const project = db.visualAnnotationProjects.find((item) => item.id === projectId);
      if (!project) throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
      return project;
    },
    assertProjectRole(project, actor, allowed) {
      if (project.id !== "project-1" || actor?.role !== "admin" || !allowed.includes("admin")) {
        throw Object.assign(new Error("forbidden"), { code: "VISUAL_ANNOTATION_PROJECT_FORBIDDEN" });
      }
      return "admin";
    }
  };
  const service = createDevelopmentVisualPrefillService({
    readDatabase: async () => db,
    updateDatabase: async (updater) => { db = await updater(db); return db; },
    appendAuditLog,
    createId: (prefix) => `${prefix}-${++idCounter}`,
    clock: () => new Date(now),
    projectService,
    reviewFlags: options.reviewFlags || (({ values }) => values[0].confidence < 0.8
      ? [{ fieldId: values[0].fieldId, reasons: ["low_confidence"] }]
      : [])
  });
  return {
    service,
    getDatabase: () => db,
    setDatabase: (next) => { db = next; },
    advance: (milliseconds) => { now += milliseconds; }
  };
}

function changedResolution(values) {
  return values.map((entry, index) => index === 0 ? { ...entry, confidence: 0.95, note: "administrator reviewed" } : entry);
}

async function verifyLifecycle() {
  assert.ok(Array.isArray(emptyDatabase.developmentVisualPrefillBatches), "JSON storage must declare development batches");
  assert.ok(Array.isArray(emptyDatabase.developmentVisualReports), "JSON storage must declare development reports");

  const harness = createHarness();
  const { service } = harness;
  const smoke = await service.startSmoke({ projectId: "project-1", actor: admin });
  assert.equal(smoke.samples.filter((item) => item.state === "pending").length, 1);
  assert.equal(smoke.remainingApprovedAt, undefined);
  assert.equal(smoke.totalImageCount, 2);
  assert.equal(smoke.maxProviderCallsPerImage, 2, "one image may use one analysis completion and at most one repair completion");
  assert.equal(smoke.smokeMaxProviderCallCount, 2, "smoke approval must disclose its maximum provider completions");
  assert.equal(smoke.projectedRemainingImageCount, 1);
  assert.equal(smoke.projectedRemainingProviderCallCount, 2, "remaining approval must count maximum provider completions, not images");
  assert.equal(smoke.projectedRemainingCallCount, 2, "the compatibility call-count projection must also count provider completions");
  assert.equal((await service.startSmoke({ projectId: "project-1", actor: admin })).id, smoke.id, "smoke approval must be idempotent");
  assert.equal(harness.getDatabase().developmentVisualPrefillBatches.length, 1, "repeated smoke approval must not add a batch");
  await assert.rejects(
    () => service.approveRemaining({ projectId: "project-1", actor: admin }),
    (error) => error.code === "DEVELOPMENT_VISUAL_SMOKE_NOT_READY"
  );

  const firstClaim = await service.claimNext({ projectId: "project-1" });
  assert.equal(firstClaim.sampleId, "sample-1");
  assert.equal(await service.claimNext({ projectId: "project-1" }), null, "an active lease must be owned by one claim");
  harness.advance((5 * 60 * 1000) + 1);
  const recoveredClaim = await service.claimNext({ projectId: "project-1" });
  assert.equal(recoveredClaim.sampleId, firstClaim.sampleId, "an expired lease must return to work");
  assert.notEqual(recoveredClaim.claimId, firstClaim.claimId);
  await assert.rejects(
    () => service.completeClaim({ ...firstClaim, result: modelResult({ flagged: true }) }),
    (error) => error.code === "DEVELOPMENT_VISUAL_CLAIM_STALE"
  );
  await assert.rejects(
    () => service.failClaim({ ...firstClaim, failure: { category: "timeout", retryable: true } }),
    (error) => error.code === "DEVELOPMENT_VISUAL_CLAIM_STALE"
  );
  const repairedSmoke = modelResult({ flagged: true, latency: 11, tokens: 5, providerCallCount: 2, repaired: true });
  repairedSmoke.provenance.attempts = [{
    attemptNumber: 1,
    status: "failed",
    validationIssues: [{
      field: "values[0].note",
      issueType: "missing",
      expected: "string",
      actual: "undefined",
      unrestricted: "must-not-survive"
    }]
  }, { attemptNumber: 2, status: "succeeded", validationIssues: [] }];
  await service.completeClaim({ ...recoveredClaim, result: repairedSmoke });
  const readySmoke = await service.getBatch({ projectId: "project-1", actor: admin });
  assert.equal(readySmoke.samples[0].state, "ready");
  assert.equal(readySmoke.samples[0].attemptCount, 2);
  assert.deepEqual(
    readySmoke.samples[0].applicableFields,
    fields.map((field) => Object.fromEntries([
      "fieldId", "domainId", "nameZh", "dataType", "allowedValues", "evidenceType", "errorSeverity"
    ].filter((key) => field[key] !== undefined).map((key) => [key, field[key]]))),
    "batch projections expose the canonical safe field metadata needed by administrator controls"
  );
  assert.equal(JSON.stringify(readySmoke).includes("SECRET RAW PROVIDER RESPONSE"), false, "batch projections must omit raw provider content");
  assert.equal(JSON.stringify(readySmoke).includes("private.invalid"), false, "batch projections must omit private image locations");
  assert.deepEqual(readySmoke.samples[0].modelResult.provenance.attempts[0].validationIssues, [{
    field: "values[0].note",
    issueType: "missing",
    expected: "string",
    actual: "undefined"
  }], "structured validation diagnostics retain their bounded audit fields");

  const approved = await service.approveRemaining({ projectId: "project-1", actor: admin });
  assert.equal(approved.samples.filter((item) => item.state === "pending").length, 1);
  const approvedAgain = await service.approveRemaining({ projectId: "project-1", actor: admin });
  assert.equal(approvedAgain.remainingApprovedAt, approved.remainingApprovedAt, "remaining approval must be idempotent");
  assert.equal(harness.getDatabase().developmentVisualPrefillBatches.length, 1);

  const secondClaim = await service.claimNext({ projectId: "project-1" });
  await service.failClaim({
    ...secondClaim,
    failure: {
      category: "invalid_response",
      retryable: true,
      code: "INCOMPLETE_RESPONSE",
      finishReason: "length".repeat(20),
      providerRequestId: "r".repeat(300),
      providerCallCount: 2,
      responseKeys: ["SECRET response value", ...Array.from({ length: 40 }, (_, index) => `key-${index}`)],
      message: "SECRET upstream body",
      rawResponse: "SECRET provider response",
      apiKey: "SECRET key",
      unrestricted: "SECRET unrestricted"
    }
  });
  const failed = await service.getBatch({ projectId: "project-1", actor: admin });
  assert.deepEqual(failed.samples.find((item) => item.sampleId === "sample-2").failure, {
    category: "invalid_response",
    retryable: true,
    code: "INCOMPLETE_RESPONSE",
    finishReason: "length".repeat(10) + "leng",
    providerRequestId: "r".repeat(256),
    providerCallCount: 2,
    responseKeys: Array.from({ length: 32 }, (_, index) => `key-${index}`)
  });
  assert.equal(JSON.stringify(harness.getDatabase().developmentVisualPrefillBatches).includes("SECRET"), false, "persisted failures must be sanitized");
  await service.retrySample({ projectId: "project-1", sampleId: "sample-2", actor: admin });
  const retried = harness.getDatabase().developmentVisualPrefillBatches[0].samples.find((item) => item.sampleId === "sample-2");
  assert.equal(retried.state, "pending");
  assert.equal(retried.attemptCount, 1, "retrying must preserve attempt history");
  assert.equal(Object.hasOwn(retried, "failure"), false);
  assert.equal(Object.hasOwn(retried, "claimId"), false);
  assert.equal(Object.hasOwn(retried, "leaseExpiresAt"), false);
  const retriedClaim = await service.claimNext({ projectId: "project-1" });
  const missingProvenance = modelResult({ latency: 7, tokens: 6 });
  delete missingProvenance.provenance.requestedModel;
  await assert.rejects(
    () => service.completeClaim({ ...retriedClaim, result: missingProvenance }),
    (error) => error.code === "DEVELOPMENT_VISUAL_MODEL_PROVENANCE_INVALID"
  );
  const mismatchedModel = modelResult({ latency: 7, tokens: 6 });
  mismatchedModel.provenance.resolvedModel = "different-resolved-model";
  await assert.rejects(
    () => service.completeClaim({ ...retriedClaim, result: mismatchedModel }),
    (error) => error.code === "DEVELOPMENT_VISUAL_MODEL_BINDING_STALE"
  );
  await service.completeClaim({ ...retriedClaim, result: modelResult({ latency: 7, tokens: 6 }) });

  const flaggedSample = (await service.getBatch({ projectId: "project-1", actor: admin })).samples.find((item) => item.sampleId === "sample-1");
  await assert.rejects(
    () => service.confirmSample({ projectId: "project-1", sampleId: "sample-1", actor: admin, values: changedResolution(flaggedSample.modelResult.values), resolvedFieldIds: [] }),
    (error) => error.code === "DEVELOPMENT_VISUAL_REVIEW_INCOMPLETE"
  );
  await assert.rejects(
    () => service.confirmSample({ projectId: "project-1", sampleId: "sample-1", actor: admin, values: flaggedSample.modelResult.values.slice(1), resolvedFieldIds: [fields[0].fieldId] }),
    (error) => error.code === "VISUAL_ANNOTATION_FIELD_SET_INVALID"
  );
  await service.confirmSample({
    projectId: "project-1",
    sampleId: "sample-1",
    actor: admin,
    values: changedResolution(flaggedSample.modelResult.values),
    resolvedFieldIds: [fields[0].fieldId]
  });
  const confirmationAuditCount = harness.getDatabase().auditLogs.length;
  await service.confirmSample({
    projectId: "project-1",
    sampleId: "sample-1",
    actor: admin,
    values: changedResolution(flaggedSample.modelResult.values),
    resolvedFieldIds: [fields[0].fieldId]
  });
  assert.equal(harness.getDatabase().auditLogs.length, confirmationAuditCount, "repeated whole-image confirmation must be idempotent");
  const confirmedReplayBaseline = JSON.parse(JSON.stringify(harness.getDatabase()));
  await assert.rejects(
    () => service.confirmSample({
      projectId: "project-1",
      sampleId: "sample-1",
      actor: admin,
      values: changedResolution(flaggedSample.modelResult.values),
      resolvedFieldIds: []
    }),
    (error) => error.code === "DEVELOPMENT_VISUAL_REVIEW_INCOMPLETE"
  );
  await assert.rejects(
    () => service.confirmSample({
      projectId: "project-1",
      sampleId: "sample-1",
      actor: admin,
      values: flaggedSample.modelResult.values.slice(1),
      resolvedFieldIds: [fields[0].fieldId]
    }),
    (error) => error.code === "VISUAL_ANNOTATION_FIELD_SET_INVALID"
  );
  await assert.rejects(
    () => service.confirmSample({
      projectId: "project-1",
      sampleId: "sample-1",
      actor: admin,
      values: flaggedSample.modelResult.values,
      resolvedFieldIds: [fields[0].fieldId]
    }),
    (error) => error.code === "DEVELOPMENT_VISUAL_CONFIRMATION_CONFLICT"
  );
  assert.deepEqual(harness.getDatabase(), confirmedReplayBaseline, "invalid confirmed-sample replays must not mutate state or audits");

  await assert.rejects(
    () => service.bulkConfirmZeroException({ projectId: "project-1", actor: admin, confirm: false, sampleIds: ["sample-2"] }),
    (error) => error.code === "DEVELOPMENT_VISUAL_BULK_CONFIRMATION_REQUIRED"
  );
  await service.bulkConfirmZeroException({ projectId: "project-1", actor: admin, confirm: true, sampleIds: ["sample-2"] });
  const bulkAuditCount = harness.getDatabase().auditLogs.length;
  await service.bulkConfirmZeroException({ projectId: "project-1", actor: admin, confirm: true, sampleIds: ["sample-2"] });
  assert.equal(harness.getDatabase().auditLogs.length, bulkAuditCount, "replaying a completed bulk confirmation must be an audited no-op");
  const terminal = await service.getBatch({ projectId: "project-1", actor: admin });
  assert.equal(terminal.samples.every((sample) => sample.state === "confirmed"), true);
  assert.deepEqual(terminal.samples.find((sample) => sample.sampleId === "sample-2").changedFieldIds, []);

  const report = await service.createReport({ projectId: "project-1", actor: admin });
  assert.deepEqual(report.labels, REPORT_LABELS);
  assert.deepEqual(report.labels, [
    "Development validation",
    "AI prefill",
    "Single human review",
    "Not a blind A/B experiment"
  ]);
  assert.equal(report.totalImageCount, 2);
  assert.equal(report.successfulImageCount, 2);
  assert.equal(report.failedImageCount, 0);
  assert.equal(report.humanConfirmedImageCount, 2);
  assert.equal(report.totalFieldCount, fields.length * 2);
  assert.equal(report.reviewedFieldCount, 1);
  assert.equal(report.acceptedFieldCount, (fields.length * 2) - 1);
  assert.equal(report.changedFieldCount, 1);
  assert.equal(report.totalLatencyMs, 18);
  assert.equal(report.averageLatencyMs, 9);
  assert.equal(report.totalProviderCallCount, 3, "the report must count both repaired smoke completions plus the remaining image completion");
  assert.deepEqual(report.usage, { available: true, promptTokens: 7, completionTokens: 4, totalTokens: 11 });
  assert.deepEqual(report.perImageMetrics, [{
    sampleId: "sample-1",
    providerCallCount: 2,
    latencyMs: 11,
    usage: { available: true, promptTokens: 3, completionTokens: 2, totalTokens: 5 }
  }, {
    sampleId: "sample-2",
    providerCallCount: 1,
    latencyMs: 7,
    usage: { available: true, promptTokens: 4, completionTokens: 2, totalTokens: 6 }
  }], "the report must disclose latency and available usage for each successful image");
  assert.deepEqual(report.reviewReasonCounts, { low_confidence: 1 });
  assert.equal(report.provider, "qwen");
  assert.equal(report.requestedModel, "qwen-vl-requested");
  assert.equal(report.resolvedModel, "qwen-vl-resolved");
  assert.equal(JSON.stringify(report).includes("agreement"), false, "a single-review report must not carry A/B agreement claims");
  assert.equal(JSON.stringify(report).includes("SECRET"), false);
  assert.equal(JSON.stringify(report).includes("private.invalid"), false);
  assert.equal((await service.createReport({ projectId: "project-1", actor: admin })).id, report.id, "report creation must be idempotent");

  const actions = harness.getDatabase().auditLogs.map((entry) => entry.action);
  [
    "development_visual_prefill.smoke_started",
    "development_visual_prefill.remaining_approved",
    "development_visual_prefill.sample_retried",
    "development_visual_prefill.sample_confirmed",
    "development_visual_prefill.bulk_confirmed",
    "development_visual_prefill.report_created"
  ].forEach((action) => assert.equal(actions.filter((item) => item === action).length, 1, `${action} must be audited exactly once`));
}

async function verifyMalformedModelValuesCannotBecomeZeroReviewSamples() {
  const harness = createHarness({ reviewFlags: () => [] });
  const { service } = harness;
  await service.startSmoke({ projectId: "project-1", actor: admin });
  const claim = await service.claimNext({ projectId: "project-1" });
  const missingNote = modelResult();
  missingNote.values = missingNote.values.map((entry, index) => index
    ? entry
    : Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "note")));
  await assert.rejects(
    () => service.completeClaim({ ...claim, result: missingNote }),
    (error) => error.code === "VALIDATION_ERROR",
    "a missing model note cannot be normalized into a zero-review result"
  );
  const extraKey = modelResult();
  extraKey.values = extraKey.values.map((entry, index) => index ? entry : { ...entry, unexpected: true });
  await assert.rejects(
    () => service.completeClaim({ ...claim, result: extraKey }),
    (error) => error.code === "VALIDATION_ERROR",
    "an extra model entry key cannot be dropped into a zero-review result"
  );
  const batch = await service.getBatch({ projectId: "project-1", actor: admin });
  assert.equal(batch.samples[0].state, "running", "malformed model values never become ready for bulk confirmation");
  await assert.rejects(
    () => service.bulkConfirmZeroException({ projectId: "project-1", actor: admin, confirm: true, sampleIds: ["sample-1"] }),
    (error) => error.code === "DEVELOPMENT_VISUAL_BULK_SAMPLE_NOT_ELIGIBLE"
  );
}

async function verifyFailureDenominatorAndBinding() {
  const incomplete = createHarness();
  await incomplete.service.startSmoke({ projectId: "project-1", actor: admin });
  const smokeClaim = await incomplete.service.claimNext({ projectId: "project-1" });
  await incomplete.service.completeClaim({ ...smokeClaim, result: modelResult({ flagged: true }) });
  await incomplete.service.approveRemaining({ projectId: "project-1", actor: admin });
  await assert.rejects(
    () => incomplete.service.createReport({ projectId: "project-1", actor: admin }),
    (error) => error.code === "DEVELOPMENT_VISUAL_BATCH_INCOMPLETE"
  );
  const unchanged = (await incomplete.service.getBatch({ projectId: "project-1", actor: admin })).samples[0].modelResult.values;
  await incomplete.service.confirmSample({
    projectId: "project-1",
    sampleId: "sample-1",
    actor: admin,
    values: unchanged,
    resolvedFieldIds: [fields[0].fieldId]
  });
  const failureClaim = await incomplete.service.claimNext({ projectId: "project-1" });
  await incomplete.service.failClaim({ ...failureClaim, failure: { category: "timeout", retryable: true } });
  const report = await incomplete.service.createReport({ projectId: "project-1", actor: admin });
  assert.equal(report.totalImageCount, 2);
  assert.equal(report.successfulImageCount, 1);
  assert.equal(report.failedImageCount, 1);
  assert.equal(report.humanConfirmedImageCount, 1);
  assert.equal(report.totalFieldCount, fields.length, "failed samples must not enter field denominators");
  assert.equal(report.reviewedFieldCount, 1);
  assert.equal(report.changedFieldCount, 0);
  assert.equal(report.acceptedFieldCount, fields.length, "reviewed model values accepted unchanged remain model-accepted fields");
  assert.deepEqual(report.failures, [{ sampleId: "sample-2", category: "timeout", retryable: true, attemptCount: 1 }]);

  const stale = createHarness();
  await stale.service.startSmoke({ projectId: "project-1", actor: admin });
  const next = stale.getDatabase();
  stale.setDatabase({
    ...next,
    visualAnnotationProjects: next.visualAnnotationProjects.map((project) => ({
      ...project,
      preparedManifest: { ...project.preparedManifest, payloadDigest: "b".repeat(64) }
    }))
  });
  await assert.rejects(
    () => stale.service.claimNext({ projectId: "project-1" }),
    (error) => error.code === "DEVELOPMENT_VISUAL_PROJECT_BINDING_STALE"
  );
}

async function main() {
  await verifyLifecycle();
  await verifyFailureDenominatorAndBinding();
  await verifyMalformedModelValuesCannotBecomeZeroReviewSamples();
  assert.equal(isDeepStrictEqual(REPORT_LABELS, [
    "Development validation", "AI prefill", "Single human review", "Not a blind A/B experiment"
  ]), true);
  console.log(JSON.stringify({ ok: true, cases: 58, lifecycle: true, idempotency: true, confirmation: true, report: true }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
