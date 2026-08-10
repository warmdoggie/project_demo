const assert = require("node:assert/strict");
const { createVisualAnnotationDraftService, isCriticalField } = require("../services/visualAnnotationDraftService");
const { createVisualAnnotationPrefillService } = require("../services/visualAnnotationPrefillService");
const { createVisualAnnotationProjectService } = require("../services/visualAnnotationProjectService");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");

const projectId = "visual_annotation_project_1";
const assistedSampleId = "visual_annotation_sample_assisted";
const manualSampleId = "visual_annotation_sample_manual";
const failedSampleId = "visual_annotation_sample_failed";
const unassignedSampleId = "visual_annotation_sample_unassigned";
const admin = { id: "admin_1", role: "admin" };
const annotatorA = { id: "annotator_a", role: "operator" };
const annotatorB = { id: "annotator_b", role: "designer" };
const adjudicator = { id: "adjudicator_1", role: "reviewer" };
const outsider = { id: "outsider_1", role: "operator" };
const context = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
const fields = selectApplicableFields(context);
const allFieldIds = fields.map((field) => field.fieldId);
const criticalField = fields.find(isCriticalField);
const changedField = fields.find((field) => !isCriticalField(field) && field.dataType === "array" && field.allowedValues.length > 1);
const evidence = [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }];

assert.equal(isCriticalField({ constraintStrength: "hard", errorSeverity: "major" }), true);
assert.equal(isCriticalField({ constraintStrength: "soft", errorSeverity: "critical" }), true);
assert.equal(isCriticalField({ constraintStrength: "soft", errorSeverity: "minor" }), false);

function observedValue(field, index = 0) {
  if (field.dataType === "number") return field.allowedValues.includes("positive_integer") ? 1 : field.allowedValues.includes("nonnegative_integer") ? 0 : 0.5;
  if (field.dataType === "array") return [field.allowedValues[index] || field.allowedValues[0]];
  return field.allowedValues[index] || field.allowedValues[0];
}

function unknownValues() {
  return fields.map((field) => ({ fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: "" }));
}

const assistedPrefill = unknownValues();
Object.assign(assistedPrefill.find((entry) => entry.fieldId === changedField.fieldId), {
  state: "observed",
  value: observedValue(changedField),
  confidence: 0.7
});

function sample(id, sourceSampleId, referenceAssetId) {
  return {
    id,
    projectId,
    sampleId: sourceSampleId,
    referenceAssetId,
    manifestSample: { sampleId: sourceSampleId, normalizedCategory: "cosmetics", slot: "hero" },
    contextFlags: { hasCopy: false, hasPerson: false, hasProps: false, isComparison: false, isSkuSeries: false }
  };
}

let db = {
  users: [admin, annotatorA, annotatorB, adjudicator, outsider],
  visualAnnotationProjects: [{
    id: projectId,
    status: "prepared",
    roles: { annotatorAId: annotatorA.id, annotatorBId: annotatorB.id, adjudicatorId: "adjudicator_1" },
    preparedManifest: { payloadDigest: "a".repeat(64) }
  }],
  visualAnnotationSamples: [
    sample(assistedSampleId, "source_assisted", "reference_assisted"),
    sample(manualSampleId, "source_manual", "reference_manual"),
    sample(failedSampleId, "source_failed", "reference_failed"),
    sample(unassignedSampleId, "source_unassigned", "reference_unassigned")
  ],
  referenceAssets: [
    { id: "reference_assisted", objectKey: "private/reference/assisted.png" },
    { id: "reference_manual", objectKey: "private/reference/manual.png" },
    { id: "reference_failed", objectKey: "private/reference/failed.png" },
    { id: "reference_unassigned", objectKey: "private/reference/unassigned.png" }
  ],
  visualPrefillBatches: [{
    id: "visual_prefill_batch_1",
    projectId,
    assignments: [{
      sampleId: assistedSampleId,
      mode: "assisted",
      prefillStatus: "ready",
      prefill: { model: "visual-analyzer-simulated", modelVersion: "visual-analyzer-simulated-v1", ontologyVersion: "visual-ontology-v0.1", values: assistedPrefill }
    },
    { sampleId: manualSampleId, mode: "manual", prefillStatus: "manual" },
    { sampleId: failedSampleId, mode: "assisted", prefillStatus: "failed", technicalError: { code: "VISUAL_ANNOTATION_PREFILL_SIMULATION_FAILED" } }
    ]
  }],
  visualAnnotationDrafts: [],
  visualAnnotationSubmissions: [],
  auditLogs: []
};
const databaseSeed = JSON.parse(JSON.stringify(db));

const readDatabase = async () => db;
function createSerializedUpdateQueue(getDatabase, setDatabase) {
  let mutationTail = Promise.resolve();
  let updateBarrier = null;
  function holdNextUpdates(count) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    updateBarrier = { remaining: count, gate, release };
  }
  async function updateDatabase(updater) {
    const barrier = updateBarrier;
    if (barrier) {
      barrier.remaining -= 1;
      if (barrier.remaining === 0) {
        updateBarrier = null;
        barrier.release();
      }
      await barrier.gate;
    }
    const mutation = mutationTail.then(async () => {
      const next = await updater(getDatabase());
      setDatabase(next);
      return next;
    });
    mutationTail = mutation.catch(() => undefined);
    return mutation;
  }
  return { holdNextUpdates, updateDatabase };
}
const updateQueue = createSerializedUpdateQueue(() => db, (next) => { db = next; });
const { updateDatabase } = updateQueue;
const projectService = createVisualAnnotationProjectService({ readDatabase, updateDatabase });
const prefillService = createVisualAnnotationPrefillService({ readDatabase, updateDatabase, projectService });
let idSequence = 0;
let clockSequence = 0;
function draftService() {
  return createVisualAnnotationDraftService({
    readDatabase,
    updateDatabase,
    projectService,
    prefillService,
    createId: (prefix) => `${prefix}_${++idSequence}`,
    clock: () => new Date(Date.parse("2026-08-07T03:00:00.000Z") + clockSequence++ * 60000)
  });
}

async function expectCode(action, code) {
  await assert.rejects(action, (error) => error.code === code);
}

async function verifyManualEvidenceFreeSubmission() {
  let isolatedDb = JSON.parse(JSON.stringify(databaseSeed));
  const isolatedRead = async () => isolatedDb;
  const isolatedQueue = createSerializedUpdateQueue(() => isolatedDb, (next) => { isolatedDb = next; });
  const isolatedProjectService = createVisualAnnotationProjectService({ readDatabase: isolatedRead, updateDatabase: isolatedQueue.updateDatabase });
  const isolatedPrefillService = createVisualAnnotationPrefillService({
    readDatabase: isolatedRead,
    updateDatabase: isolatedQueue.updateDatabase,
    projectService: isolatedProjectService
  });
  let isolatedId = 0;
  let isolatedClock = 0;
  const service = createVisualAnnotationDraftService({
    readDatabase: isolatedRead,
    updateDatabase: isolatedQueue.updateDatabase,
    projectService: isolatedProjectService,
    prefillService: isolatedPrefillService,
    createId: (prefix) => `${prefix}_manual_${++isolatedId}`,
    clock: () => new Date(Date.parse("2026-08-08T03:00:00.000Z") + isolatedClock++ * 60000)
  });
  const auditCount = () => isolatedDb.auditLogs.filter((event) => event.action === "visual_annotation_draft.saved").length;
  for (const sampleId of [manualSampleId, assistedSampleId]) {
    const untouched = await service.getDraft({ projectId, sampleId }, annotatorA);
    assert.deepEqual(untouched.confirmedFieldIds, [], "opening a draft must not confirm default or prefilled values");
    const described = await service.saveDraft({
      projectId,
      sampleId,
      expectedRevision: untouched.revision,
      openDescription: "Description alone must not confirm fields.",
      values: untouched.values,
      confirmedFieldIds: []
    }, annotatorA);
    await assert.rejects(
      () => service.submitDraft({ projectId, sampleId, expectedRevision: described.revision }, annotatorA),
      (error) => error.code === "VISUAL_ANNOTATION_FIELDS_UNCONFIRMED"
        && error.details.fieldIds.length === fields.length
    );
  }
  isolatedDb = JSON.parse(JSON.stringify(databaseSeed));
  const manual = await service.getDraft({ projectId, sampleId: manualSampleId }, annotatorA);
  assert.equal(manual.prefillValues, null, "manual samples must not synthesize a prefill");
  await expectCode(() => service.submitDraft({ projectId, sampleId: manualSampleId, expectedRevision: 0 }, annotatorA), "VISUAL_ANNOTATION_OPEN_DESCRIPTION_REQUIRED");
  const missingState = manual.values.map((entry, index) => index === 0 ? { ...entry, state: undefined } : entry);
  await expectCode(() => service.saveDraft({ projectId, sampleId: manualSampleId, expectedRevision: 0, openDescription: "Manual sample.", values: missingState }, annotatorA), "VISUAL_ANNOTATION_STATE_INVALID");
  const invalidRectangle = manual.values.map((entry) => entry.fieldId === criticalField.fieldId
    ? { ...entry, state: "observed", value: observedValue(criticalField), confidence: 1, evidenceRegions: [{ x: 0.9, y: 0, width: 0.2, height: 1 }] }
    : entry);
  await expectCode(() => service.saveDraft({ projectId, sampleId: manualSampleId, expectedRevision: 0, openDescription: "Manual sample.", values: invalidRectangle }, annotatorA), "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID");
  assert.equal(auditCount(), 0, "failed autosaves must not append audit events");
  const manualOrdinary = manual.values.map((entry) => entry.fieldId === changedField.fieldId
    ? { ...entry, state: "observed", value: observedValue(changedField), confidence: 0.8, evidenceRegions: [] }
    : entry);
  const competingManualOrdinary = manual.values.map((entry) => entry.fieldId === changedField.fieldId
    ? { ...entry, state: "observed", value: observedValue(changedField, 1), confidence: 0.8, evidenceRegions: [] }
    : entry);
  isolatedQueue.holdNextUpdates(2);
  const competingSaves = await Promise.allSettled([
    service.saveDraft({ projectId, sampleId: manualSampleId, expectedRevision: 0, openDescription: "Manual sample with an ordinary observation.", values: manualOrdinary, confirmedFieldIds: allFieldIds }, annotatorA),
    service.saveDraft({ projectId, sampleId: manualSampleId, expectedRevision: 0, openDescription: "Competing manual observation.", values: competingManualOrdinary, confirmedFieldIds: allFieldIds }, annotatorA)
  ]);
  const committedSaves = competingSaves.filter((result) => result.status === "fulfilled");
  const rejectedSaves = competingSaves.filter((result) => result.status === "rejected");
  assert.equal(committedSaves.length, 1, "exactly one competing autosave must commit");
  assert.equal(rejectedSaves.length, 1, "exactly one competing autosave must lose the revision race");
  assert.equal(rejectedSaves[0].reason.code, "VISUAL_ANNOTATION_DRAFT_STALE");
  assert.equal(auditCount(), 1, "the losing competing save must not append an audit event");
  const manualAudit = isolatedDb.auditLogs.find((event) => event.action === "visual_annotation_draft.saved");
  assert.deepEqual(manualAudit.metadata.changedFieldIds, [changedField.fieldId], "manual ordinary edits must audit exactly the changed field");
  const manualSubmission = await service.submitDraft({ projectId, sampleId: manualSampleId, expectedRevision: 1 }, annotatorA);
  const submittedOrdinary = manualSubmission.values.find((entry) => entry.fieldId === changedField.fieldId);
  assert.equal(manualSubmission.prefillValues, null);
  assert.equal(submittedOrdinary.state, "observed");
  assert.deepEqual(submittedOrdinary.evidenceRegions, [], "ordinary manual observations may be submitted without evidence");
  assert.equal(isolatedDb.visualAnnotationSubmissions.length, 1);
}

async function verify() {
  const autosaveCount = () => db.auditLogs.filter((event) => event.action === "visual_annotation_draft.saved").length;
  let service = draftService();
  const initial = await service.getDraft({ projectId, sampleId: assistedSampleId }, annotatorA);
  assert.equal(initial.revision, 0);
  assert.equal(initial.version, 1);
  assert.equal(initial.status, "draft");
  assert.equal(initial.annotationSide, "annotator_a");
  assert.deepEqual(initial.prefillValues.find((entry) => entry.fieldId === changedField.fieldId).value, observedValue(changedField));
  await expectCode(() => service.getDraft({ projectId, sampleId: assistedSampleId }, outsider), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.getDraft({ projectId, sampleId: assistedSampleId }, admin), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.saveDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 0, openDescription: "Admin edit", values: initial.values }, admin), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.submitDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 0 }, admin), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.getDraft({ projectId, sampleId: assistedSampleId }, adjudicator), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.saveDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 0, openDescription: "Adjudicator edit", values: initial.values }, adjudicator), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.submitDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 0 }, adjudicator), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.getDraft({ projectId, sampleId: unassignedSampleId }, annotatorA), "VISUAL_ANNOTATION_SAMPLE_UNASSIGNED");
  assert.equal((await service.getDraft({ projectId, sampleId: failedSampleId }, annotatorA)).prefillValues, null, "failed persisted assignments must remain editable without guessed prefill");
  const bDraft = await service.getDraft({ projectId, sampleId: assistedSampleId, annotationSide: "annotator_a", annotatorId: annotatorA.id }, annotatorB);
  assert.equal(bDraft.annotationSide, "annotator_b", "annotation side must come from the project role");
  assert.notEqual(bDraft.id, initial.id, "A and B must have independent drafts");

  const changedWithoutEvidence = initial.values.map((entry) => {
    if (entry.fieldId === criticalField.fieldId) return { ...entry, state: "observed", value: observedValue(criticalField), confidence: 0.9 };
    if (entry.fieldId === changedField.fieldId) return { ...entry, state: "observed", value: observedValue(changedField, 1), confidence: 0.9 };
    return entry;
  });
  const saved = await service.saveDraft({
    projectId,
    sampleId: assistedSampleId,
    expectedRevision: 0,
    openDescription: "The product is centered in a clean hero image.",
    values: changedWithoutEvidence,
    confirmedFieldIds: allFieldIds
  }, annotatorA);
  assert.equal(saved.revision, 1);
  assert.equal(autosaveCount(), 1);
  assert.equal(db.visualAnnotationSubmissions.length, 0, "autosave must not increment submitted progress");
  assert.deepEqual(saved.prefillValues.find((entry) => entry.fieldId === changedField.fieldId).value, observedValue(changedField), "human edits must not overwrite immutable prefill");
  const unchangedB = await service.getDraft({ projectId, sampleId: assistedSampleId }, annotatorB);
  assert.equal(unchangedB.revision, 0, "A autosaves must not change B's draft");
  assert.deepEqual(unchangedB.values, bDraft.values);

  service = draftService();
  const recovered = await service.getDraft({ projectId, sampleId: assistedSampleId }, annotatorA);
  assert.equal(recovered.revision, 1, "refresh must recover the latest successful autosave");
  assert.deepEqual(recovered.values, saved.values);
  await assert.rejects(
    () => service.saveDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 0, openDescription: saved.openDescription, values: saved.values }, annotatorA),
    (error) => error.code === "VISUAL_ANNOTATION_DRAFT_STALE" && error.status === 409 && error.details.currentRevision === 1
  );
  await assert.rejects(
    () => service.saveDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 0, openDescription: saved.openDescription, values: [] }, annotatorA),
    (error) => error.code === "VISUAL_ANNOTATION_DRAFT_STALE" && error.details.currentRevision === 1,
    "revision conflicts must win over validation of stale content"
  );
  assert.equal(autosaveCount(), 1, "stale autosaves must not append audit events");
  assert.equal(db.visualAnnotationSubmissions.length, 0);

  await assert.rejects(
    () => service.submitDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 1 }, annotatorA),
    (error) => error.code === "VISUAL_ANNOTATION_EVIDENCE_REQUIRED"
      && error.details.fieldIds.includes(criticalField.fieldId)
      && error.details.fieldIds.includes(changedField.fieldId)
  );

  const evidencedValues = saved.values.map((entry) => [criticalField.fieldId, changedField.fieldId].includes(entry.fieldId) ? { ...entry, evidenceRegions: evidence } : entry);
  const ready = await service.saveDraft({
    projectId,
    sampleId: assistedSampleId,
    expectedRevision: 1,
    openDescription: saved.openDescription,
    values: evidencedValues,
    confirmedFieldIds: allFieldIds
  }, annotatorA);
  assert.equal(ready.revision, 2);
  assert.equal(db.visualAnnotationSubmissions.length, 0);
  const firstSubmission = await service.submitDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 2 }, annotatorA);
  const firstSubmissionSnapshot = JSON.parse(JSON.stringify(firstSubmission));
  assert.equal(firstSubmission.version, 1);
  assert.equal(firstSubmission.startedAt, initial.startedAt);
  assert.equal(firstSubmission.completedAt, db.visualAnnotationDrafts.find((draft) => draft.id === initial.id).completedAt);
  const idempotent = await service.submitDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 2 }, annotatorA);
  assert.equal(idempotent.id, firstSubmission.id, "retrying submit must not create another immutable version");
  assert.equal(db.visualAnnotationSubmissions.length, 1);
  await expectCode(() => service.saveDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 2, openDescription: ready.openDescription, values: ready.values }, annotatorA), "VISUAL_ANNOTATION_DRAFT_SUBMITTED");

  await expectCode(() => service.returnSubmission({ projectId, sampleId: assistedSampleId, submissionId: firstSubmission.id, reason: "Needs another review" }, annotatorA), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.returnSubmission({ projectId, sampleId: assistedSampleId, submissionId: firstSubmission.id, reason: " " }, admin), "VISUAL_ANNOTATION_RETURN_REASON_REQUIRED");
  const returned = await service.returnSubmission({ projectId, sampleId: assistedSampleId, submissionId: firstSubmission.id, reason: "Recheck the visible product identity." }, admin);
  assert.equal(returned.status, "draft");
  assert.equal(returned.version, 2);
  assert.equal(returned.revision, 0);
  assert.equal(returned.startedAt, initial.startedAt);
  assert.equal(returned.returnedFromSubmissionId, firstSubmission.id);
  assert.equal(db.visualAnnotationSubmissions.length, 1, "return must preserve immutable submission history");
  assert.equal(db.visualAnnotationSubmissions.find((submission) => submission.id === firstSubmission.id).returnReason, undefined, "return must not mutate the immutable submission");
  const returnedValues = returned.values.map((entry) => entry.fieldId === changedField.fieldId ? { ...entry, note: "Rechecked after administrator return." } : entry);
  const returnedSaved = await service.saveDraft({
    projectId,
    sampleId: assistedSampleId,
    expectedRevision: 0,
    openDescription: returned.openDescription,
    values: returnedValues
  }, annotatorA);
  assert.equal(returnedSaved.version, 2);
  assert.equal(returnedSaved.revision, 1);
  assert.equal(returnedSaved.startedAt, initial.startedAt);
  const secondSubmission = await service.submitDraft({ projectId, sampleId: assistedSampleId, expectedRevision: 1 }, annotatorA);
  assert.equal(secondSubmission.version, 2);
  assert.notEqual(secondSubmission.id, firstSubmission.id);
  assert.equal(secondSubmission.startedAt, initial.startedAt, "resubmission must retain the first-draft timing lineage");
  assert.ok(Date.parse(secondSubmission.completedAt) > Date.parse(firstSubmission.completedAt), "resubmission must receive a later immutable completion time");
  assert.equal(secondSubmission.completedAt, db.visualAnnotationDrafts.find((draft) => draft.id === returned.id).completedAt);
  assert.equal(db.visualAnnotationSubmissions.length, 2);
  assert.deepEqual(db.visualAnnotationSubmissions.find((submission) => submission.id === firstSubmission.id), firstSubmissionSnapshot, "version-2 submission must preserve version-1 history exactly");

  const autosaveAudits = db.auditLogs.filter((event) => event.action === "visual_annotation_draft.saved");
  assert.equal(autosaveAudits.length, 3);
  const assistedValueAudit = autosaveAudits.find((event) => event.entityId === initial.id && event.metadata.revision === 1);
  const assistedEvidenceAudit = autosaveAudits.find((event) => event.entityId === initial.id && event.metadata.revision === 2);
  const returnedEditAudit = autosaveAudits.find((event) => event.entityId === returned.id && event.metadata.revision === 1);
  assert.deepEqual(assistedValueAudit.metadata.changedFieldIds, [criticalField.fieldId, changedField.fieldId], "assisted value edits must audit exactly the changed fields");
  assert.deepEqual(assistedEvidenceAudit.metadata.changedFieldIds, [criticalField.fieldId, changedField.fieldId], "evidence-only edits must audit exactly the changed fields");
  assert.deepEqual(returnedEditAudit.metadata.changedFieldIds, [changedField.fieldId], "returned-draft edits must audit exactly the changed field");
  autosaveAudits.forEach((event) => {
    assert.equal(event.actorId, annotatorA.id);
    assert.equal(event.metadata.projectId, projectId);
    assert.equal(event.metadata.sampleId, assistedSampleId);
    assert.equal(event.metadata.annotationSide, "annotator_a");
    assert.ok(Number.isInteger(event.metadata.revision));
    assert.ok(Array.isArray(event.metadata.changedFieldIds));
    assert.ok(Date.parse(event.createdAt));
  });
  const returnAudit = db.auditLogs.find((event) => event.action === "visual_annotation_submission.returned");
  assert.equal(returnAudit.actorId, admin.id);
  assert.equal(returnAudit.metadata.reason, "Recheck the visible product identity.");

  await expectCode(() => service.listCurrentSubmissions({ projectId }, annotatorA), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  const recoveryItems = await service.listCurrentSubmissions({ projectId }, admin);
  assert.deepEqual(recoveryItems, [{
    projectId,
    sampleId: assistedSampleId,
    sourceSampleId: "source_assisted",
    annotationSide: "annotator_a",
    submissionId: secondSubmission.id,
    version: 2
  }], "administrator recovery must expose only the current submitted pointer");
  assert.equal(/values|prefill/i.test(JSON.stringify(recoveryItems)), false, "recovery discovery must not expose annotation or treatment data");

  await verifyManualEvidenceFreeSubmission();

  console.log(JSON.stringify({ ok: true, autosaves: autosaveAudits.length, submissions: db.visualAnnotationSubmissions.length }, null, 2));
}

verify().catch((error) => { console.error(error); process.exit(1); });
