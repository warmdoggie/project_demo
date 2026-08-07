const assert = require("node:assert/strict");
const { createVisualAnnotationAdjudicationService } = require("../services/visualAnnotationAdjudicationService");
const { createVisualAnnotationDraftService } = require("../services/visualAnnotationDraftService");
const { createVisualAnnotationProjectService } = require("../services/visualAnnotationProjectService");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { createPreparedManifestArtifact } = require("../visualOntology/sampleManifest");

const ONTOLOGY_VERSION = "visual-ontology-v0.1";
const projectId = "visual_annotation_project_adjudication";
const admin = { id: "admin_1", role: "admin" };
const annotatorA = { id: "annotator_a_1", role: "labeler" };
const annotatorB = { id: "annotator_b_1", role: "labeler" };
const adjudicator = { id: "adjudicator_1", role: "reviewer" };
const outsider = { id: "outsider_1", role: "labeler" };

function contextFor(sample) {
  return {
    category: sample.normalizedCategory,
    slotId: sample.slot,
    hasCopy: false,
    hasPerson: false,
    hasProps: false,
    isSuite: false,
    isComparison: false,
    isSkuSeries: false
  };
}

function observedValue(field, offset = 0) {
  if (field.dataType === "number") return field.allowedValues.includes("positive_integer") ? 1 + offset : 0.5 + offset * 0.25;
  if (field.dataType === "array") return [field.allowedValues[offset % field.allowedValues.length]];
  return field.allowedValues[offset % field.allowedValues.length];
}

function manifest() {
  const categories = ["cosmetics", "home", "electronics", "apparel", "sports"];
  return {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion: "visual-annotation-adjudication-v1",
    platform: "TEMU",
    provenanceRecords: [],
    samples: Array.from({ length: 30 }, (_, index) => {
      const listingIndex = Math.floor(index / 2);
      const sampleId = `adjudication_sample_${String(index + 1).padStart(3, "0")}`;
      return {
        sampleId,
        listingId: `adjudication_listing_${String(listingIndex + 1).padStart(3, "0")}`,
        normalizedCategory: categories[listingIndex % categories.length],
        sourceType: "local_synthetic",
        assetRef: `local://synthetic/${sampleId}.png`,
        slot: index % 2 === 0 ? "hero" : "product_detail",
        evidenceLevel: "own_product",
        sha256: contentDigest({ sampleId }),
        perceptualHash: `${(index + 1).toString(2).padStart(5, "0").repeat(12)}0000`.match(/.{4}/g).map((bits) => Number.parseInt(bits, 2).toString(16)).join(""),
        productFamilyId: `adjudication_family_${listingIndex + 1}`,
        sourceUrlOrInternalSource: `local://source/${sampleId}`,
        capturedAt: "2026-08-07T00:00:00.000Z",
        width: 1200,
        height: 1200,
        reviewStatus: "approved",
        rightsStatus: "owned",
        rightsReviewedBy: "rights_reviewer_1",
        rightsReviewedAt: "2026-08-07T00:30:00.000Z"
      };
    })
  };
}

function valuesFor(context, disagreement = false) {
  const fields = selectApplicableFields(context);
  const disputed = fields.find((field) => field.dataType === "enum" && field.allowedValues.length > 1);
  return fields.map((field) => ({
    fieldId: field.fieldId,
    state: "observed",
    value: observedValue(field, disagreement && field.fieldId === disputed.fieldId ? 1 : 0),
    confidence: 0.9,
    evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }],
    note: "visible"
  }));
}

function submission(sample, side, index, { version = 1, obsolete = false } = {}) {
  const context = contextFor(sample.manifestSample);
  const rightDisagreement = side === "annotator_b" && index < 2;
  const completedAt = new Date(Date.UTC(2026, 7, 7, side === "annotator_a" ? 4 : 5, index + version)).toISOString();
  return {
    id: `submission_${side}_${String(index + 1).padStart(3, "0")}_v${version}`,
    projectId,
    sampleId: sample.id,
    sourceSampleId: sample.sampleId,
    annotationSide: side,
    annotatorId: side === "annotator_a" ? annotatorA.id : annotatorB.id,
    version,
    revision: 1,
    ontologyVersion: ONTOLOGY_VERSION,
    context,
    openDescription: obsolete ? "Obsolete returned annotation." : `Current ${side} annotation for ${sample.sampleId}.`,
    values: valuesFor(context, rightDisagreement),
    prefillValues: null,
    startedAt: "2020-01-01T00:00:00.000Z",
    completedAt,
    createdAt: completedAt
  };
}

function draftFor(submission, startedAt) {
  return {
    id: `draft_${submission.id}`,
    projectId,
    sampleId: submission.sampleId,
    sourceSampleId: submission.sourceSampleId,
    annotationSide: submission.annotationSide,
    annotatorId: submission.annotatorId,
    version: submission.version,
    revision: submission.revision,
    status: "submitted",
    submissionId: submission.id,
    startedAt,
    completedAt: submission.completedAt
  };
}

function createSerializedUpdateQueue(getDatabase, setDatabase) {
  let mutationTail = Promise.resolve();
  async function updateDatabase(updater) {
    const mutation = mutationTail.then(async () => {
      const next = await updater(getDatabase());
      setDatabase(next);
      return next;
    });
    mutationTail = mutation.catch(() => undefined);
    return mutation;
  }
  return { updateDatabase };
}

async function expectCode(action, code) {
  await assert.rejects(action, (error) => error.code === code, `Expected ${code}`);
}

function assertBlindProject(project, stage) {
  [
    "preparedManifest",
    "annotationBatchArtifacts",
    "annotationAgreementArtifact",
    "resolvedAnnotationArtifact",
    "resolvedAnnotationParentDigests"
  ].forEach((field) => assert.equal(Object.hasOwn(project, field), false, `${stage} must hide ${field}`));
  const serialized = JSON.stringify(project);
  assert.equal(serialized.includes("Current annotator_a annotation"), false, `${stage} must hide annotator A source values`);
  assert.equal(serialized.includes("Current annotator_b annotation"), false, `${stage} must hide annotator B source values`);
  assert.equal(serialized.includes('"assignments"'), false, `${stage} must hide formal manifest assignments`);
}

async function assertBlindProjectReads(projectService, actors, stage) {
  for (const actor of actors) {
    assertBlindProject(await projectService.getProject(projectId, actor), `${stage} getProject for ${actor.id}`);
    const listed = await projectService.listProjects(actor);
    assert.equal(listed.length, 1);
    assertBlindProject(listed[0], `${stage} listProjects for ${actor.id}`);
  }
}

async function verify() {
  const authority = createHmacArtifactAuthority({ keyId: "adjudication-test-key", secret: "test-only-adjudication-secret" });
  const sourceManifest = manifest();
  const assignments = Object.fromEntries([...new Set(sourceManifest.samples.map((sample) => sample.listingId))]
    .map((listingId, index) => [listingId, ["discovery", "validation", "golden"][index % 3]]));
  const preparedManifest = createPreparedManifestArtifact(sourceManifest, assignments, {
    reviewId: "adjudication_manifest_review",
    reviewerId: admin.id,
    reviewedAt: "2026-08-07T01:00:00.000Z"
  }, authority);
  const samples = sourceManifest.samples.map((manifestSample, index) => ({
    id: `visual_annotation_sample_${String(index + 1).padStart(3, "0")}`,
    projectId,
    sampleId: manifestSample.sampleId,
    manifestSample,
    contextFlags: {}
  }));
  const submissions = [];
  const drafts = [];
  samples.forEach((sample, index) => {
    for (const side of ["annotator_a", "annotator_b"]) {
      const current = submission(sample, side, index, { version: index === 0 && side === "annotator_a" ? 2 : 1 });
      submissions.push(current);
      drafts.push(draftFor(current, new Date(Date.UTC(2026, 7, 7, 2, index)).toISOString()));
    }
  });
  const obsolete = submission(samples[0], "annotator_a", 0, { version: 1, obsolete: true });
  submissions.push(obsolete);
  drafts.push({ ...draftFor(obsolete, "2026-08-07T01:00:00.000Z"), status: "submitted" });

  const missingA = submissions.find((item) => item.annotationSide === "annotator_a" && item.sampleId === samples[29].id);
  const missingADraft = drafts.find((item) => item.submissionId === missingA.id);
  let db = {
    users: [admin, annotatorA, annotatorB, adjudicator, outsider],
    visualAnnotationProjects: [{
      id: projectId,
      status: "prepared",
      ontologyVersion: ONTOLOGY_VERSION,
      roles: { annotatorAId: annotatorA.id, annotatorBId: annotatorB.id, adjudicatorId: adjudicator.id },
      preparedManifest
    }],
    visualAnnotationSamples: samples,
    visualAnnotationDrafts: drafts.filter((draft) => draft.id !== missingADraft.id),
    visualAnnotationSubmissions: submissions.filter((item) => item.id !== missingA.id),
    visualAnnotationAdjudications: [],
    auditLogs: []
  };
  const readDatabase = async () => db;
  const { updateDatabase } = createSerializedUpdateQueue(() => db, (next) => { db = next; });
  const projectService = createVisualAnnotationProjectService({ readDatabase, updateDatabase });
  let idSequence = 0;
  let clockSequence = 0;
  const service = createVisualAnnotationAdjudicationService({
    readDatabase,
    updateDatabase,
    projectService,
    authority,
    createId: (prefix) => `${prefix}_${++idSequence}`,
    clock: () => new Date(Date.parse("2026-08-07T08:00:00.000Z") + clockSequence++ * 60000)
  });

  await expectCode(() => service.finalizeAnnotatorBatch({ projectId }, annotatorA), "VISUAL_ANNOTATION_BATCH_INCOMPLETE");
  db = {
    ...db,
    visualAnnotationDrafts: [missingADraft, ...db.visualAnnotationDrafts],
    visualAnnotationSubmissions: [missingA, ...db.visualAnnotationSubmissions]
  };
  const leftArtifact = await service.finalizeAnnotatorBatch({ projectId, annotationSide: "annotator_b", annotatorId: annotatorB.id }, annotatorA);
  assert.equal(leftArtifact.payload.annotatorId, annotatorA.id, "annotator identity must come from the project role");
  assert.equal(leftArtifact.payload.records.length, 30);
  assert.equal(leftArtifact.payload.records[0].startedAt, "2026-08-07T02:00:00.000Z", "batch timing must use the current draft start time");
  assert.equal(leftArtifact.payload.records[0].openDescription.startsWith("Current"), true, "returned immutable history must not be selected");
  await assertBlindProjectReads(projectService, [annotatorA, annotatorB], "after side A finalization");
  const privateAfterA = await projectService.getProject(projectId, admin);
  assert.equal(privateAfterA.annotationBatchArtifacts.annotator_a.payloadDigest, leftArtifact.payloadDigest, "administrators retain the private signed artifact view");
  assert.ok(privateAfterA.preparedManifest.payload.assignments, "administrators retain the private prepared-manifest view");

  const draftService = createVisualAnnotationDraftService({ readDatabase, updateDatabase, projectService });
  const currentA = submissions.find((item) => item.annotationSide === "annotator_a" && item.sampleId === samples[0].id && item.version === 2);
  const beforeReturnDraftCount = db.visualAnnotationDrafts.length;
  const beforeReturnSubmissionCount = db.visualAnnotationSubmissions.length;
  await expectCode(() => draftService.returnSubmission({
    projectId,
    sampleId: samples[0].id,
    submissionId: currentA.id,
    reason: "Attempted post-sign return."
  }, admin), "VISUAL_ANNOTATION_BATCH_FINALIZED");
  assert.equal(db.visualAnnotationDrafts.length, beforeReturnDraftCount, "post-sign return must not create a resubmission draft");
  assert.equal(db.visualAnnotationSubmissions.length, beforeReturnSubmissionCount, "post-sign return must preserve immutable submissions");
  assert.deepEqual(await service.finalizeAnnotatorBatch({ projectId }, annotatorA), leftArtifact, "a frozen signed side remains idempotent");

  const rightArtifact = await service.finalizeAnnotatorBatch({ projectId }, annotatorB);
  assert.notEqual(leftArtifact.payload.annotatorId, rightArtifact.payload.annotatorId, "A and B must use distinct project annotators");
  await assertBlindProjectReads(projectService, [annotatorA, annotatorB], "after both side finalizations");
  const privateAfterBoth = await projectService.getProject(projectId, admin);
  assert.equal(privateAfterBoth.annotationBatchArtifacts.annotator_b.payloadDigest, rightArtifact.payloadDigest);

  await expectCode(() => service.getAdjudicationQueue({ projectId }, annotatorA), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.getAdjudicationQueue({ projectId }, annotatorB), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  await expectCode(() => service.getAdjudicationQueue({ projectId }, outsider), "VISUAL_ANNOTATION_PROJECT_FORBIDDEN");
  const queue = await service.getAdjudicationQueue({ projectId }, adjudicator);
  const adminQueue = await service.getAdjudicationQueue({ projectId }, admin);
  assert.equal(queue.length, 2);
  assert.deepEqual(adminQueue, queue);
  queue.forEach((item) => {
    assert.equal(/[\u0000-\u001f]/.test(item.key), false, "persisted adjudication keys must remain PostgreSQL JSONB-safe");
    const sample = samples.find((candidate) => candidate.sampleId === item.sampleId);
    assert.equal(item.imageUrl, `/api/visual-annotations/projects/${projectId}/samples/${sample.id}/image`, "adjudication evidence must retain its authorized image context");
    assert.equal(item.revision, 0, "new adjudications must expose an initial concurrency revision");
    assert.ok(item.left.evidenceRegions.length && item.right.evidenceRegions.length, "adjudicators must receive both evidence-bearing values");
    assert.equal(item.leftAnnotationDigest, leftArtifact.payloadDigest);
    assert.equal(item.rightAnnotationDigest, rightArtifact.payloadDigest);
  });

  const resolutionBase = (item) => ({
    projectId,
    adjudicationId: item.id,
    expectedRevision: item.revision,
    leftAnnotationDigest: item.leftAnnotationDigest,
    rightAnnotationDigest: item.rightAnnotationDigest
  });
  await expectCode(() => service.saveResolution({ ...resolutionBase(queue[0]), selection: "free_form" }, adjudicator), "VISUAL_ANNOTATION_RESOLUTION_INVALID");
  await expectCode(() => service.saveResolution({
    ...resolutionBase(queue[0]),
    selection: "canonical",
    canonicalValue: { ...queue[0].left, evidenceRegions: [] }
  }, adjudicator), "VISUAL_ANNOTATION_RESOLUTION_EVIDENCE_REQUIRED");
  await expectCode(() => service.saveResolution({
    ...resolutionBase(queue[0]),
    selection: "canonical",
    canonicalValue: { ...queue[0].left, confidence: 2 }
  }, adjudicator), "VISUAL_ANNOTATION_RESOLUTION_INVALID");
  const firstResolution = await service.saveResolution({ ...resolutionBase(queue[0]), selection: "left" }, adjudicator);
  assert.equal(firstResolution.revision, 1);
  await expectCode(() => service.saveResolution({ ...resolutionBase(queue[0]), selection: "right" }, adjudicator), "VISUAL_ANNOTATION_RESOLUTION_STALE");
  const preservedResolution = db.visualAnnotationAdjudications.find((item) => item.id === queue[0].id);
  assert.equal(preservedResolution.resolution.selection, "left", "a stale adjudication write must not overwrite the current resolution");
  await expectCode(() => service.finalizeResolvedBatch({ projectId }, adjudicator), "VISUAL_ANNOTATION_RESOLUTION_INCOMPLETE");
  await expectCode(() => service.saveResolution({
    ...resolutionBase(queue[1]),
    leftAnnotationDigest: "f".repeat(64),
    selection: "right"
  }, adjudicator), "VISUAL_ANNOTATION_RESOLUTION_STALE");
  await service.saveResolution({ ...resolutionBase(queue[1]), selection: "right" }, adjudicator);

  const resolvedArtifact = await service.finalizeResolvedBatch({ projectId }, adjudicator);
  const idempotentResolved = await service.finalizeResolvedBatch({ projectId }, adjudicator);
  assert.deepEqual(idempotentResolved, resolvedArtifact, "the same complete parent chain must finalize idempotently");
  const persistedProject = db.visualAnnotationProjects.find((project) => project.id === projectId);
  assert.equal(persistedProject.status, "resolved");
  assert.deepEqual(resolvedArtifact.parentDigests, [
    preparedManifest.payloadDigest,
    leftArtifact.payloadDigest,
    rightArtifact.payloadDigest,
    persistedProject.annotationAgreementArtifact.payloadDigest
  ]);
  assert.deepEqual(persistedProject.resolvedAnnotationParentDigests, resolvedArtifact.parentDigests);

  console.log(JSON.stringify({ ok: true, samples: samples.length, disagreements: queue.length, resolved: persistedProject.status === "resolved" }, null, 2));
}

verify().catch((error) => { console.error(error); process.exit(1); });
