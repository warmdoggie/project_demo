const { isDeepStrictEqual } = require("node:util");
const { createHttpError } = require("../utils/errors");
const { validateAnnotationBatchArtifact, validateResolvedAnnotationBatchArtifact } = require("./annotationSchema");
const { SHA256_PATTERN, freezeClone } = require("./artifactSchema");
const { selectApprovedFabe } = require("./fabeRegistry");
const { validatePatternSelectionArtifact } = require("./patternCatalog");
const { validatePreparedManifestArtifact } = require("./sampleManifest");

const TASK_BATCH_SCHEMA_VERSION = "visual-pilot-task-batch-v2";
const TASK_BATCH_ARTIFACT_TYPE = "signed-task-batch-v2";
const TASK_KEYS = [
  "taskId",
  "category",
  "slotId",
  "sampleId",
  "preparedManifestDigest",
  "fabeApprovalDigests",
  "annotationBatchDigest",
  "patternSelectionDigest",
  "baselineInput",
  "optimizedRequest"
];

function fail(code, message, details) {
  throw createHttpError(400, code, message, details);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function canonicalStringList(values) {
  return [...values].sort();
}

function declaredOptimizedScope(request, field) {
  const nested = field === "category"
    ? [request.constraints?.category]
    : [request.skill?.slotId, request.creativeIr?.slotId];
  return [request[field], ...nested].filter((value) => value !== undefined);
}

function hasSuppliedPack(task) {
  return Object.prototype.hasOwnProperty.call(task.baselineInput || {}, "visualConstraintPack")
    || Object.prototype.hasOwnProperty.call(task.baselineInput?.constraints || {}, "visualConstraintPack")
    || Object.prototype.hasOwnProperty.call(task.optimizedRequest || {}, "visualConstraintPack")
    || Object.prototype.hasOwnProperty.call(task.optimizedRequest?.constraints || {}, "visualConstraintPack");
}

function verifyTaskParents(parents, authority) {
  const standardKeys = ["preparedManifestArtifact", "fabeApprovalArtifacts", "annotationBatchArtifact", "patternSelectionArtifacts"];
  const resolvedKeys = [...standardKeys, "annotationSourceArtifacts", "annotationAgreementArtifact"];
  const resolved = parents?.annotationBatchArtifact?.artifactType === "signed-resolved-annotation-batch-v2";
  if (!(resolved ? hasExactKeys(parents, resolvedKeys) : hasExactKeys(parents, standardKeys))
    || !Array.isArray(parents.fabeApprovalArtifacts) || !parents.fabeApprovalArtifacts.length
    || !Array.isArray(parents.patternSelectionArtifacts) || !parents.patternSelectionArtifacts.length) {
    fail("VISUAL_TASK_PARENT_INVALID", "Task batch requires signed manifest, FABE, annotation, and pattern-selection parents");
  }
  const preparedManifest = validatePreparedManifestArtifact(parents.preparedManifestArtifact, authority);
  const fabe = parents.fabeApprovalArtifacts.map((artifact) => ({ artifact, claims: selectApprovedFabe(artifact, authority) }));
  let annotationBatch;
  let annotationChainArtifacts = [];
  if (resolved) {
    if (!Array.isArray(parents.annotationSourceArtifacts) || parents.annotationSourceArtifacts.length !== 2 || !parents.annotationAgreementArtifact) {
      fail("VISUAL_TASK_PARENT_INVALID", "Resolved task annotations require both signed source batches and the Gate 2 agreement");
    }
    annotationBatch = validateResolvedAnnotationBatchArtifact(parents.annotationBatchArtifact, {
      preparedManifestArtifact: parents.preparedManifestArtifact,
      leftAnnotationArtifact: parents.annotationSourceArtifacts[0],
      rightAnnotationArtifact: parents.annotationSourceArtifacts[1],
      agreementArtifact: parents.annotationAgreementArtifact
    }, authority);
    annotationChainArtifacts = [...parents.annotationSourceArtifacts, parents.annotationAgreementArtifact];
  } else {
    annotationBatch = validateAnnotationBatchArtifact(parents.annotationBatchArtifact, parents.preparedManifestArtifact, authority);
  }
  const patternSelections = parents.patternSelectionArtifacts.map((artifact) => {
    const declared = authority.verify(artifact, {
      artifactType: "signed-pattern-selection-v2",
      payloadSchemaVersion: "signed-pattern-selection-v2"
    });
    const sample = preparedManifest.samples.find((item) => item.normalizedCategory === declared.category && item.slot === declared.slotId);
    if (!sample) fail("VISUAL_TASK_PATTERN_SCOPE_INVALID", "Pattern selection scope must resolve to a prepared sample");
    const payload = validatePatternSelectionArtifact(artifact, {
      category: declared.category,
      slotId: declared.slotId,
      sampleId: sample.sampleId,
      preparedManifestArtifact: parents.preparedManifestArtifact
    }, authority);
    return { artifact, payload };
  });
  const allArtifacts = [
    parents.preparedManifestArtifact,
    ...parents.fabeApprovalArtifacts,
    parents.annotationBatchArtifact,
    ...annotationChainArtifacts,
    ...parents.patternSelectionArtifacts
  ];
  if (allArtifacts.some((artifact) => !SHA256_PATTERN.test(artifact?.payloadDigest))) {
    fail("VISUAL_TASK_PARENT_INVALID", "Task parent artifact digests are invalid");
  }
  return { preparedManifest, fabe, annotationBatch, patternSelections, artifacts: allArtifacts, resolvedAnnotation: resolved };
}

function parentArtifactDigests(parents) {
  return canonicalStringList([...new Set(parents.artifacts.map((artifact) => artifact.payloadDigest))]);
}

function validateTaskBatchPayload(batch, parents) {
  if (!hasExactKeys(batch, ["platform", "tasks"]) || batch.platform !== "TEMU" || !Array.isArray(batch.tasks)
    || batch.tasks.length < 6 || batch.tasks.length > 12) {
    fail("VISUAL_TASK_BATCH_ENVELOPE_INVALID", "TEMU task batches require 6-12 tasks");
  }
  const samplesById = new Map(parents.preparedManifest.samples.map((sample) => [sample.sampleId, sample]));
  const fabeDigests = new Set(parents.fabe.map(({ artifact }) => artifact.payloadDigest));
  const patternByDigest = new Map(parents.patternSelections.map(({ artifact, payload }) => [artifact.payloadDigest, payload]));
  const taskIds = new Set();
  const sampleIds = new Set();
  const normalized = batch.tasks.map((task) => {
    if (!hasExactKeys(task, TASK_KEYS) || ![task.taskId, task.category, task.slotId, task.sampleId].every(nonEmpty)
      || !SHA256_PATTERN.test(task.preparedManifestDigest) || !SHA256_PATTERN.test(task.annotationBatchDigest)
      || !SHA256_PATTERN.test(task.patternSelectionDigest) || !Array.isArray(task.fabeApprovalDigests)
      || !task.fabeApprovalDigests.length || task.fabeApprovalDigests.some((digest) => !SHA256_PATTERN.test(digest))
      || new Set(task.fabeApprovalDigests).size !== task.fabeApprovalDigests.length
      || !isPlainObject(task.baselineInput) || !Object.keys(task.baselineInput).length
      || !isPlainObject(task.optimizedRequest) || !Object.keys(task.optimizedRequest).length
      || task.baselineInput?.constraints?.platform !== "TEMU") {
      fail("VISUAL_TASK_INVALID", "Task entries require canonical scope, parent digests, baseline input, and optimized request");
    }
    if (hasSuppliedPack(task)) fail("VISUAL_TASK_PACK_SUPPLIED", "Task drafts must not supply a visual constraint pack before internal compilation");
    const taskId = task.taskId.trim();
    const sampleId = task.sampleId.trim();
    if (taskIds.has(taskId)) fail("VISUAL_TASK_ID_DUPLICATE", "Task IDs must be unique", { taskId });
    if (sampleIds.has(sampleId)) fail("VISUAL_TASK_SAMPLE_DUPLICATE", "Task sample references must be unique", { sampleId });
    taskIds.add(taskId);
    sampleIds.add(sampleId);
    const sample = samplesById.get(sampleId);
    const category = task.category.trim();
    const slotId = task.slotId.trim();
    if (!sample || sample.normalizedCategory !== category || sample.slot !== slotId) {
      fail("VISUAL_TASK_SAMPLE_CONTEXT_MISMATCH", "Task category and slot must match its prepared sample", { sampleId });
    }
    if (task.baselineInput.constraints?.category !== category || task.baselineInput.skill?.slotId !== slotId
      || (task.baselineInput.creativeIr !== null && task.baselineInput.creativeIr?.slotId !== slotId)) {
      fail("VISUAL_TASK_BASELINE_SCOPE_INVALID", "Task baseline category and slot must match the task scope", { taskId });
    }
    const optimizedCategories = declaredOptimizedScope(task.optimizedRequest, "category");
    const optimizedSlots = declaredOptimizedScope(task.optimizedRequest, "slotId");
    if (optimizedCategories.some((value) => value !== category) || optimizedSlots.some((value) => value !== slotId)) {
      fail("VISUAL_TASK_OPTIMIZED_SCOPE_INVALID", "Optimized request scope declarations must match the task scope", { taskId });
    }
    if (!parents.annotationBatch.records.some((record) => record.sampleId === sampleId)) {
      fail("VISUAL_TASK_ANNOTATION_SAMPLE_UNRESOLVED", "Task sample must resolve to the signed annotation batch", { sampleId });
    }
    if (task.preparedManifestDigest !== parents.artifacts[0].payloadDigest
      || task.annotationBatchDigest !== parents.annotationBatchArtifact?.payloadDigest) {
      fail("VISUAL_TASK_PARENT_DIGEST_INVALID", "Task manifest or annotation digest does not match a verified parent", { taskId });
    }
    const canonicalFabeDigests = canonicalStringList(task.fabeApprovalDigests);
    if (!isDeepStrictEqual(task.fabeApprovalDigests, canonicalFabeDigests) || canonicalFabeDigests.some((digest) => !fabeDigests.has(digest))) {
      fail("VISUAL_TASK_FABE_DIGEST_INVALID", "Task FABE digests must be sorted verified parents", { taskId });
    }
    const pattern = patternByDigest.get(task.patternSelectionDigest);
    if (!pattern || pattern.category !== category || pattern.slotId !== slotId) {
      fail("VISUAL_TASK_PATTERN_SCOPE_INVALID", "Task pattern selection must match category and slot", { taskId });
    }
    return freezeClone({
      ...task,
      taskId,
      category,
      slotId,
      sampleId,
      fabeApprovalDigests: canonicalFabeDigests
    });
  }).sort((left, right) => left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0);
  const referencedFabeDigests = new Set(normalized.flatMap((task) => task.fabeApprovalDigests));
  const referencedPatternDigests = new Set(normalized.map((task) => task.patternSelectionDigest));
  if (referencedFabeDigests.size !== fabeDigests.size || [...fabeDigests].some((digest) => !referencedFabeDigests.has(digest))
    || referencedPatternDigests.size !== patternByDigest.size || [...patternByDigest.keys()].some((digest) => !referencedPatternDigests.has(digest))
    || parents.fabe.length !== fabeDigests.size || parents.patternSelections.length !== patternByDigest.size) {
    fail("VISUAL_TASK_PARENT_COVERAGE_INVALID", "Task batch parents must be the exact minimal set referenced by its tasks");
  }
  if (new Set(normalized.map((task) => task.category)).size < 3) {
    fail("VISUAL_TASK_CATEGORY_COVERAGE_INVALID", "Task batches require at least three categories");
  }
  return freezeClone({ platform: "TEMU", tasks: normalized });
}

function validateReview(review) {
  if (!hasExactKeys(review, ["reviewerId", "signedAt"]) || !nonEmpty(review.reviewerId) || !nonEmpty(review.signedAt)
    || Number.isNaN(Date.parse(review.signedAt)) || new Date(review.signedAt).toISOString() !== review.signedAt) {
    fail("VISUAL_TASK_REVIEW_INVALID", "Task batch signing requires canonical reviewer metadata");
  }
  return { reviewerId: review.reviewerId.trim(), signedAt: review.signedAt };
}

function createTaskBatchArtifact(batch, review, parents, authority) {
  const verifiedParents = verifyTaskParents(parents, authority);
  const payload = validateTaskBatchPayload(batch, { ...verifiedParents, annotationBatchArtifact: parents.annotationBatchArtifact });
  const normalizedReview = validateReview(review);
  return authority.sign({
    artifactType: TASK_BATCH_ARTIFACT_TYPE,
    payloadSchemaVersion: TASK_BATCH_SCHEMA_VERSION,
    payload,
    parentDigests: parentArtifactDigests(verifiedParents),
    reviewerId: normalizedReview.reviewerId,
    signedAt: normalizedReview.signedAt
  });
}

function validateTaskBatchArtifact(artifact, parents, authority) {
  const verifiedParents = verifyTaskParents(parents, authority);
  const expectedParents = parentArtifactDigests(verifiedParents);
  const payload = authority.verify(artifact, {
    artifactType: TASK_BATCH_ARTIFACT_TYPE,
    payloadSchemaVersion: TASK_BATCH_SCHEMA_VERSION,
    parentDigests: expectedParents
  });
  const normalized = validateTaskBatchPayload(payload, { ...verifiedParents, annotationBatchArtifact: parents.annotationBatchArtifact });
  if (!isDeepStrictEqual(payload, normalized)) {
    fail("VISUAL_TASK_BATCH_CANONICAL_INVALID", "Signed task batch payload is not canonical");
  }
  return normalized;
}

module.exports = { TASK_BATCH_SCHEMA_VERSION, createTaskBatchArtifact, validateTaskBatchArtifact };
