const { isDeepStrictEqual } = require("node:util");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { selectApplicableFields, validateAnnotationRecord } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { reviewFlags } = require("./developmentVisualPrefillPolicy");
const { validateModelValues } = require("../agents/visualAnnotationModelAdapter");

const CLAIM_LEASE_MS = 5 * 60 * 1000;
const MAX_PROVIDER_CALLS_PER_IMAGE = 2;
const FAILURE_CATEGORIES = new Set([
  "authentication", "capability", "invalid_response", "network", "proxy_unavailable",
  "rate_limit", "timeout", "upstream", "validation", "unknown"
]);
const SAFE_FAILURE_CODES = new Set(["INCOMPLETE_RESPONSE", "PROVIDER_CALL_BUDGET_EXHAUSTED"]);
const REPORT_LABELS = Object.freeze([
  "Development validation",
  "AI prefill",
  "Single human review",
  "Not a blind A/B experiment"
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function safeClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function without(value, keys) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function annotationContext(sample) {
  const manifest = sample.manifestSample || {};
  const flags = sample.contextFlags || {};
  return {
    category: manifest.normalizedCategory,
    slotId: manifest.slot,
    hasCopy: Boolean(flags.hasCopy),
    hasPerson: Boolean(flags.hasPerson),
    hasProps: Boolean(flags.hasProps),
    isSuite: Boolean(manifest.suiteId),
    isComparison: Boolean(flags.isComparison),
    isSkuSeries: Boolean(flags.isSkuSeries)
  };
}

function projectOntologyVersion(project) {
  return project.ontologyVersion || project.preparedManifest?.payload?.ontologyVersion || VISUAL_ONTOLOGY_VERSION;
}

function requirePreparedProject(project) {
  if (!project || project.status !== "prepared" || !text(project.preparedManifest?.payloadDigest)) {
    throw createHttpError(409, "DEVELOPMENT_VISUAL_PROJECT_NOT_READY", "A prepared visual annotation project is required");
  }
}

function activeBatch(db, projectId, required = true) {
  const batch = (db.developmentVisualPrefillBatches || []).find((item) => item.projectId === text(projectId));
  if (!batch && required) throw createHttpError(404, "DEVELOPMENT_VISUAL_BATCH_NOT_FOUND", "Development visual prefill batch was not found");
  return batch || null;
}

function assertProjectBinding(db, batch) {
  const project = (db.visualAnnotationProjects || []).find((item) => item.id === batch.projectId);
  requirePreparedProject(project);
  const sampleCount = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === batch.projectId).length;
  if (batch.preparedManifestDigest !== project.preparedManifest.payloadDigest
    || batch.ontologyVersion !== projectOntologyVersion(project)
    || (Number.isInteger(batch.totalSampleCount) && batch.totalSampleCount !== sampleCount)) {
    throw createHttpError(409, "DEVELOPMENT_VISUAL_PROJECT_BINDING_STALE", "Development visual prefill is bound to another prepared project version");
  }
  return project;
}

function replaceBatch(db, batchId, replacement) {
  return {
    ...db,
    developmentVisualPrefillBatches: (db.developmentVisualPrefillBatches || [])
      .map((batch) => batch.id === batchId ? replacement : batch)
  };
}

function updateSample(batch, sampleId, patch) {
  return {
    ...batch,
    samples: batch.samples.map((sample) => sample.sampleId === sampleId ? { ...sample, ...patch } : sample)
  };
}

function sampleRecord(db, projectId, sampleId) {
  const sample = (db.visualAnnotationSamples || []).find((item) => item.projectId === projectId && item.id === text(sampleId));
  if (!sample) throw createHttpError(404, "DEVELOPMENT_VISUAL_SAMPLE_NOT_FOUND", "Development visual prefill sample was not found");
  return sample;
}

function sanitizeUsage(usage) {
  const number = (value) => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const promptTokens = number(usage?.promptTokens);
  const completionTokens = number(usage?.completionTokens);
  const totalTokens = number(usage?.totalTokens);
  return {
    available: usage?.available === true && [promptTokens, completionTokens, totalTokens].some((value) => value !== null),
    promptTokens,
    completionTokens,
    totalTokens
  };
}

function sanitizeValidationIssue(issue) {
  if (!issue || typeof issue !== "object" || Array.isArray(issue)) return null;
  const field = typeof issue.field === "string" ? issue.field.slice(0, 300) : "";
  const issueType = typeof issue.issueType === "string" ? issue.issueType.slice(0, 80) : "";
  if (!field || !issueType) return null;
  const safe = { field, issueType };
  ["expected", "actual"].forEach((key) => {
    if (["string", "number", "boolean"].includes(typeof issue[key]) || issue[key] === null) {
      safe[key] = String(issue[key]).slice(0, 300);
    }
  });
  return safe;
}

function sanitizeProvenance(provenance) {
  const safe = {};
  ["provider", "requestedModel", "resolvedModel", "finishReason", "providerRequestId", "contractVersion"].forEach((key) => {
    if (["string", "number", "boolean"].includes(typeof provenance?.[key]) || provenance?.[key] === null) safe[key] = provenance[key];
  });
  if (Number.isFinite(Number(provenance?.providerLatencyMs)) && Number(provenance.providerLatencyMs) >= 0) {
    safe.providerLatencyMs = Number(provenance.providerLatencyMs);
  }
  if (Number.isInteger(Number(provenance?.providerCallCount)) && Number(provenance.providerCallCount) >= 1
    && Number(provenance.providerCallCount) <= MAX_PROVIDER_CALLS_PER_IMAGE) {
    safe.providerCallCount = Number(provenance.providerCallCount);
  }
  safe.usage = sanitizeUsage(provenance?.usage);
  if (Array.isArray(provenance?.providerRequestIds)) {
    safe.providerRequestIds = provenance.providerRequestIds.filter((value) => typeof value === "string").map((value) => value.slice(0, 256));
  }
  safe.attempts = Array.isArray(provenance?.attempts) ? provenance.attempts.map((attempt) => {
    const normalized = {};
    ["attemptId", "recordedAt", "attemptNumber", "repairAttempt", "status", "contractVersion", "responseHash", "providerRequestId"].forEach((key) => {
      if (["string", "number", "boolean"].includes(typeof attempt?.[key]) || attempt?.[key] === null) normalized[key] = attempt[key];
    });
    if (Number.isFinite(Number(attempt?.providerLatencyMs)) && Number(attempt.providerLatencyMs) >= 0) normalized.providerLatencyMs = Number(attempt.providerLatencyMs);
    if (Array.isArray(attempt?.responseKeys)) normalized.responseKeys = attempt.responseKeys.filter((value) => typeof value === "string").map((value) => value.slice(0, 128));
    if (Array.isArray(attempt?.validationIssues)) normalized.validationIssues = attempt.validationIssues.map(sanitizeValidationIssue).filter(Boolean);
    return normalized;
  }) : [];
  return safe;
}

function sanitizeFailure(failure) {
  const category = text(failure?.category);
  const safe = {
    category: FAILURE_CATEGORIES.has(category) ? category : "unknown",
    retryable: failure?.retryable === true
  };
  if (SAFE_FAILURE_CODES.has(failure?.code)) safe.code = failure.code;
  if (failure?.finishReason === null) safe.finishReason = null;
  else if (typeof failure?.finishReason === "string") safe.finishReason = failure.finishReason.slice(0, 64);
  if (failure?.providerRequestId === null) safe.providerRequestId = null;
  else if (typeof failure?.providerRequestId === "string") safe.providerRequestId = failure.providerRequestId.slice(0, 256);
  if (Number.isInteger(failure?.providerCallCount) && failure.providerCallCount >= 0 && failure.providerCallCount <= 2) {
    safe.providerCallCount = failure.providerCallCount;
  }
  if (Array.isArray(failure?.responseKeys)) {
    safe.responseKeys = failure.responseKeys
      .filter((key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key))
      .slice(0, 32);
  }
  return safe;
}

function publicApplicableField(field) {
  const projection = {};
  ["fieldId", "domainId", "nameZh", "dataType", "evidenceType", "errorSeverity"].forEach((key) => {
    if (typeof field?.[key] === "string") projection[key] = field[key];
  });
  projection.allowedValues = Array.isArray(field?.allowedValues)
    ? field.allowedValues.filter((value) => typeof value === "string")
    : [];
  return projection;
}

function publicSample(sample, storedSample) {
  const projection = {
    sampleId: sample.sampleId,
    state: sample.state,
    attemptCount: Number(sample.attemptCount || 0),
    applicableFields: storedSample
      ? selectApplicableFields(annotationContext(storedSample)).map(publicApplicableField)
      : []
  };
  ["claimId", "leaseExpiresAt", "modelResult", "finalValues", "reviewFlags", "changedFieldIds", "confirmedBy", "confirmedAt", "failure"].forEach((key) => {
    if (sample[key] !== undefined) projection[key] = safeClone(sample[key]);
  });
  return projection;
}

function publicReport(report) {
  return safeClone(report);
}

function publicBatch(batch, db) {
  const totalImageCount = Number.isInteger(batch.totalSampleCount) ? batch.totalSampleCount
    : (db?.visualAnnotationSamples || []).filter((sample) => sample.projectId === batch.projectId).length;
  const projectedRemainingImageCount = Math.max(totalImageCount - 1, 0);
  const projectedRemainingProviderCallCount = projectedRemainingImageCount * MAX_PROVIDER_CALLS_PER_IMAGE;
  const projection = {
    id: batch.id,
    projectId: batch.projectId,
    ontologyVersion: batch.ontologyVersion,
    smokeSampleId: batch.smokeSampleId,
    smokeApprovedBy: batch.smokeApprovedBy,
    smokeApprovedAt: batch.smokeApprovedAt,
    totalImageCount,
    maxProviderCallsPerImage: MAX_PROVIDER_CALLS_PER_IMAGE,
    smokeMaxProviderCallCount: MAX_PROVIDER_CALLS_PER_IMAGE,
    projectedRemainingImageCount,
    projectedRemainingProviderCallCount,
    projectedRemainingCallCount: projectedRemainingProviderCallCount,
    samples: batch.samples.map((sample) => publicSample(
      sample,
      (db?.visualAnnotationSamples || []).find((item) => item.projectId === batch.projectId && item.id === sample.sampleId)
    )),
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt
  };
  ["remainingApprovedBy", "remainingApprovedAt", "provider", "requestedModel", "resolvedModel", "reportId"].forEach((key) => {
    if (batch[key] !== undefined) projection[key] = batch[key];
  });
  if (batch.reportId) {
    const report = (db?.developmentVisualReports || []).find((item) => item.id === batch.reportId);
    if (report) projection.report = publicReport(report);
  }
  return projection;
}

function createDevelopmentVisualPrefillService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  createId: id = createId,
  clock = () => new Date(),
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  reviewFlags: deriveReviewFlags = reviewFlags
} = {}) {
  async function authorizedProject(projectId, actor) {
    const project = await projectService.getProjectInternal(text(projectId));
    projectService.assertProjectRole(project, actor, ["admin"]);
    requirePreparedProject(project);
    return project;
  }

  function validatedModelResult(db, batch, sampleId, result) {
    const storedSample = sampleRecord(db, batch.projectId, sampleId);
    const context = annotationContext(storedSample);
    const record = validateModelValues(result?.values, { sampleId, ontologyVersion: batch.ontologyVersion, context });
    const repaired = result?.repaired === true;
    const provenance = sanitizeProvenance(result?.provenance);
    const flags = deriveReviewFlags({ values: record.values, fields: selectApplicableFields(context), repaired });
    return {
      modelResult: { values: record.values, repaired, provenance },
      reviewFlags: safeClone(flags)
    };
  }

  async function startSmoke({ projectId, actor } = {}) {
    const authorized = await authorizedProject(projectId, actor);
    let selected;
    await update((db) => {
      const existing = activeBatch(db, authorized.id, false);
      if (existing) {
        assertProjectBinding(db, existing);
        selected = existing;
        return db;
      }
      const project = (db.visualAnnotationProjects || []).find((item) => item.id === authorized.id);
      requirePreparedProject(project);
      const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id);
      if (!samples.length) throw createHttpError(409, "DEVELOPMENT_VISUAL_PROJECT_NOT_READY", "Prepared visual annotation samples are required");
      const now = clockDate(clock).toISOString();
      selected = {
        id: id("development_visual_prefill_batch"),
        projectId: project.id,
        preparedManifestDigest: project.preparedManifest.payloadDigest,
        ontologyVersion: projectOntologyVersion(project),
        totalSampleCount: samples.length,
        smokeSampleId: samples[0].id,
        samples: [{ sampleId: samples[0].id, state: "pending", attemptCount: 0 }],
        smokeApprovedBy: actor.id,
        smokeApprovedAt: now,
        createdAt: now,
        updatedAt: now
      };
      return append({
        ...db,
        developmentVisualPrefillBatches: [selected, ...(db.developmentVisualPrefillBatches || [])]
      }, {
        actorId: actor.id,
        action: "development_visual_prefill.smoke_started",
        entityType: "developmentVisualPrefillBatch",
        entityId: selected.id,
        metadata: { projectId: project.id, sampleCount: 1 },
        createdAt: now
      });
    });
    return publicBatch(selected, await read());
  }

  async function approveRemaining({ projectId, actor } = {}) {
    await authorizedProject(projectId, actor);
    let selected;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      if (batch.remainingApprovedAt) {
        selected = batch;
        return db;
      }
      const smoke = batch.samples.find((sample) => sample.sampleId === batch.smokeSampleId);
      if (!smoke || !["ready", "confirmed"].includes(smoke.state)) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_SMOKE_NOT_READY", "A successful smoke result is required before approving remaining samples");
      }
      const existingIds = new Set(batch.samples.map((sample) => sample.sampleId));
      const remaining = (db.visualAnnotationSamples || [])
        .filter((sample) => sample.projectId === batch.projectId && !existingIds.has(sample.id))
        .map((sample) => ({ sampleId: sample.id, state: "pending", attemptCount: 0 }));
      const now = clockDate(clock).toISOString();
      selected = {
        ...batch,
        samples: [...batch.samples, ...remaining],
        remainingApprovedBy: actor.id,
        remainingApprovedAt: now,
        updatedAt: now
      };
      return append(replaceBatch(db, batch.id, selected), {
        actorId: actor.id,
        action: "development_visual_prefill.remaining_approved",
        entityType: "developmentVisualPrefillBatch",
        entityId: batch.id,
        metadata: { projectId: batch.projectId, sampleCount: remaining.length },
        createdAt: now
      });
    });
    return publicBatch(selected, await read());
  }

  async function getBatch({ projectId, actor } = {}) {
    await authorizedProject(projectId, actor);
    const db = await read();
    const batch = activeBatch(db, projectId, false);
    if (!batch) return null;
    assertProjectBinding(db, batch);
    return publicBatch(batch, db);
  }

  async function claimNext({ projectId } = {}) {
    let claim = null;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      if (batch.reportId) return db;
      const now = clockDate(clock);
      const sample = batch.samples.find((item) => item.state === "pending"
        || (item.state === "running" && Date.parse(item.leaseExpiresAt) <= now.getTime()));
      if (!sample) return db;
      const claimId = id("development_visual_claim");
      claim = { projectId: batch.projectId, sampleId: sample.sampleId, claimId };
      const updated = updateSample(batch, sample.sampleId, {
        state: "running",
        claimId,
        leaseExpiresAt: new Date(now.getTime() + CLAIM_LEASE_MS).toISOString(),
        attemptCount: Number(sample.attemptCount || 0) + 1
      });
      return replaceBatch(db, batch.id, { ...updated, updatedAt: now.toISOString() });
    });
    return claim;
  }

  async function completeClaim({ projectId, sampleId, claimId, result } = {}) {
    let completed;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      const sample = batch.samples.find((item) => item.sampleId === text(sampleId));
      if (!sample || sample.state !== "running" || sample.claimId !== text(claimId)) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_CLAIM_STALE", "Development visual prefill claim is stale");
      }
      const validated = validatedModelResult(db, batch, sample.sampleId, result);
      const provider = text(validated.modelResult.provenance.provider);
      const requestedModel = text(validated.modelResult.provenance.requestedModel);
      const resolvedModel = text(validated.modelResult.provenance.resolvedModel);
      if (!provider || !requestedModel || !resolvedModel) {
        throw createHttpError(400, "DEVELOPMENT_VISUAL_MODEL_PROVENANCE_INVALID", "Development visual prefill result requires complete model provenance");
      }
      if ((batch.provider && provider && batch.provider !== provider)
        || (batch.requestedModel && requestedModel && batch.requestedModel !== requestedModel)
        || (batch.resolvedModel && batch.resolvedModel !== resolvedModel)) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_MODEL_BINDING_STALE", "Development visual prefill result uses another provider or model");
      }
      const now = clockDate(clock).toISOString();
      completed = {
        ...without(sample, ["claimId", "leaseExpiresAt", "failure", "finalValues", "changedFieldIds", "confirmedBy", "confirmedAt"]),
        state: "ready",
        modelResult: validated.modelResult,
        reviewFlags: validated.reviewFlags
      };
      const updated = {
        ...batch,
        provider: batch.provider || provider || undefined,
        requestedModel: batch.requestedModel || requestedModel || undefined,
        resolvedModel: batch.resolvedModel || resolvedModel,
        samples: batch.samples.map((item) => item.sampleId === completed.sampleId ? completed : item),
        updatedAt: now
      };
      return replaceBatch(db, batch.id, updated);
    });
    return publicSample(completed);
  }

  async function failClaim({ projectId, sampleId, claimId, failure } = {}) {
    let failed;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      const sample = batch.samples.find((item) => item.sampleId === text(sampleId));
      if (!sample || sample.state !== "running" || sample.claimId !== text(claimId)) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_CLAIM_STALE", "Development visual prefill claim is stale");
      }
      const now = clockDate(clock).toISOString();
      failed = {
        ...without(sample, ["claimId", "leaseExpiresAt", "modelResult", "finalValues", "reviewFlags", "changedFieldIds", "confirmedBy", "confirmedAt"]),
        state: "failed",
        failure: sanitizeFailure(failure)
      };
      return replaceBatch(db, batch.id, {
        ...batch,
        samples: batch.samples.map((item) => item.sampleId === failed.sampleId ? failed : item),
        updatedAt: now
      });
    });
    return publicSample(failed);
  }

  async function retrySample({ projectId, sampleId, actor } = {}) {
    await authorizedProject(projectId, actor);
    let selected;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      if (batch.reportId) throw createHttpError(409, "DEVELOPMENT_VISUAL_REPORT_FINALIZED", "A finalized development report cannot be retried");
      const sample = batch.samples.find((item) => item.sampleId === text(sampleId));
      if (!sample || sample.state !== "failed") {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_SAMPLE_NOT_RETRYABLE", "Only failed development visual prefill samples can be retried");
      }
      const now = clockDate(clock).toISOString();
      const retried = { ...without(sample, ["failure", "claimId", "leaseExpiresAt"]), state: "pending" };
      selected = {
        ...batch,
        samples: batch.samples.map((item) => item.sampleId === retried.sampleId ? retried : item),
        updatedAt: now
      };
      return append(replaceBatch(db, batch.id, selected), {
        actorId: actor.id,
        action: "development_visual_prefill.sample_retried",
        entityType: "developmentVisualPrefillBatch",
        entityId: batch.id,
        metadata: { projectId: batch.projectId, sampleId: sample.sampleId, attemptCount: sample.attemptCount },
        createdAt: now
      });
    });
    return publicBatch(selected, await read());
  }

  async function confirmSample({ projectId, sampleId, actor, values, resolvedFieldIds } = {}) {
    await authorizedProject(projectId, actor);
    let selected;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      const sample = batch.samples.find((item) => item.sampleId === text(sampleId));
      if (!sample) throw createHttpError(404, "DEVELOPMENT_VISUAL_SAMPLE_NOT_FOUND", "Development visual prefill sample was not found");
      if (!["ready", "confirmed"].includes(sample.state)) throw createHttpError(409, "DEVELOPMENT_VISUAL_SAMPLE_NOT_READY", "Only ready samples can be confirmed");
      const flaggedIds = new Set((sample.reviewFlags || []).map((flag) => flag.fieldId));
      const resolved = Array.isArray(resolvedFieldIds) ? resolvedFieldIds.map(text).filter(Boolean) : [];
      const resolvedSet = new Set(resolved);
      if (resolved.length !== resolvedSet.size || [...flaggedIds].some((fieldId) => !resolvedSet.has(fieldId))
        || [...resolvedSet].some((fieldId) => !flaggedIds.has(fieldId))) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_REVIEW_INCOMPLETE", "Every flagged field must be explicitly resolved before confirmation");
      }
      const storedSample = sampleRecord(db, batch.projectId, sample.sampleId);
      const finalRecord = validateAnnotationRecord({ sampleId: sample.sampleId, ontologyVersion: batch.ontologyVersion, values }, annotationContext(storedSample));
      if (sample.state === "confirmed") {
        if (!isDeepStrictEqual(finalRecord.values, sample.finalValues)) {
          throw createHttpError(409, "DEVELOPMENT_VISUAL_CONFIRMATION_CONFLICT", "Confirmed sample replay does not match the accepted final record");
        }
        selected = batch;
        return db;
      }
      if (batch.reportId) throw createHttpError(409, "DEVELOPMENT_VISUAL_REPORT_FINALIZED", "A finalized development report cannot be changed");
      const modelValues = new Map(sample.modelResult.values.map((value) => [value.fieldId, value]));
      const changedFieldIds = finalRecord.values
        .filter((value) => !isDeepStrictEqual(value, modelValues.get(value.fieldId)))
        .map((value) => value.fieldId);
      const now = clockDate(clock).toISOString();
      const confirmed = {
        ...without(sample, ["claimId", "leaseExpiresAt", "failure"]),
        state: "confirmed",
        finalValues: finalRecord.values,
        changedFieldIds,
        confirmedBy: actor.id,
        confirmedAt: now
      };
      selected = {
        ...batch,
        samples: batch.samples.map((item) => item.sampleId === confirmed.sampleId ? confirmed : item),
        updatedAt: now
      };
      return append(replaceBatch(db, batch.id, selected), {
        actorId: actor.id,
        action: "development_visual_prefill.sample_confirmed",
        entityType: "developmentVisualPrefillBatch",
        entityId: batch.id,
        metadata: { projectId: batch.projectId, sampleId: confirmed.sampleId, reviewedFieldCount: flaggedIds.size, changedFieldCount: changedFieldIds.length },
        createdAt: now
      });
    });
    return publicBatch(selected, await read());
  }

  async function bulkConfirmZeroException({ projectId, actor, confirm, sampleIds } = {}) {
    await authorizedProject(projectId, actor);
    if (confirm !== true) {
      throw createHttpError(400, "DEVELOPMENT_VISUAL_BULK_CONFIRMATION_REQUIRED", "Bulk confirmation requires explicit confirmation");
    }
    const requested = Array.isArray(sampleIds) ? sampleIds.map(text).filter(Boolean) : [];
    if (!requested.length || new Set(requested).size !== requested.length) {
      throw createHttpError(400, "DEVELOPMENT_VISUAL_BULK_SAMPLES_INVALID", "Bulk confirmation requires distinct sample IDs");
    }
    let selected;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      assertProjectBinding(db, batch);
      if (batch.reportId) throw createHttpError(409, "DEVELOPMENT_VISUAL_REPORT_FINALIZED", "A finalized development report cannot be changed");
      const samples = requested.map((sampleId) => batch.samples.find((item) => item.sampleId === sampleId));
      const eligible = samples.every((sample) => sample && !(sample.reviewFlags || []).length && (
        sample.state === "ready"
        || (sample.state === "confirmed" && !(sample.changedFieldIds || []).length
          && isDeepStrictEqual(sample.finalValues, sample.modelResult?.values))
      ));
      if (!eligible) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_BULK_SAMPLE_NOT_ELIGIBLE", "Bulk confirmation accepts only ready samples with zero review flags");
      }
      const ready = samples.filter((sample) => sample.state === "ready");
      if (!ready.length) {
        selected = batch;
        return db;
      }
      const now = clockDate(clock).toISOString();
      const readyIds = ready.map((sample) => sample.sampleId);
      const readySet = new Set(readyIds);
      selected = {
        ...batch,
        samples: batch.samples.map((sample) => readySet.has(sample.sampleId) ? {
          ...without(sample, ["claimId", "leaseExpiresAt", "failure"]),
          state: "confirmed",
          finalValues: safeClone(sample.modelResult.values),
          changedFieldIds: [],
          confirmedBy: actor.id,
          confirmedAt: now
        } : sample),
        updatedAt: now
      };
      return append(replaceBatch(db, batch.id, selected), {
        actorId: actor.id,
        action: "development_visual_prefill.bulk_confirmed",
        entityType: "developmentVisualPrefillBatch",
        entityId: batch.id,
        metadata: { projectId: batch.projectId, sampleIds: readyIds, sampleCount: readyIds.length },
        createdAt: now
      });
    });
    return publicBatch(selected, await read());
  }

  function reportFor(batch, actor, now) {
    const confirmed = batch.samples.filter((sample) => sample.state === "confirmed");
    const failed = batch.samples.filter((sample) => sample.state === "failed");
    const totalFieldCount = confirmed.reduce((total, sample) => total + sample.finalValues.length, 0);
    const reviewedFieldCount = confirmed.reduce((total, sample) => total + (sample.reviewFlags || []).length, 0);
    const changedFieldCount = confirmed.reduce((total, sample) => total + (sample.changedFieldIds || []).length, 0);
    const provenance = confirmed.map((sample) => sample.modelResult.provenance || {});
    const perImageMetrics = confirmed.map((sample) => {
      const item = sample.modelResult.provenance || {};
      const explicitCallCount = Number(item.providerCallCount);
      const providerCallCount = Number.isInteger(explicitCallCount) && explicitCallCount >= 1
        ? explicitCallCount
        : (sample.modelResult.repaired ? MAX_PROVIDER_CALLS_PER_IMAGE : 1);
      const latency = Number(item.providerLatencyMs);
      return {
        sampleId: sample.sampleId,
        providerCallCount,
        latencyMs: Number.isFinite(latency) && latency >= 0 ? latency : null,
        usage: sanitizeUsage(item.usage)
      };
    });
    const totalLatencyMs = provenance.reduce((total, item) => total + (Number(item.providerLatencyMs) || 0), 0);
    const totalProviderCallCount = perImageMetrics.reduce((total, item) => total + item.providerCallCount, 0);
    const usage = provenance.reduce((total, item) => {
      const current = sanitizeUsage(item.usage);
      if (!current.available) return total;
      total.available = true;
      ["promptTokens", "completionTokens", "totalTokens"].forEach((key) => {
        if (current[key] !== null) total[key] = (total[key] || 0) + current[key];
      });
      return total;
    }, { available: false, promptTokens: null, completionTokens: null, totalTokens: null });
    const reviewReasonCounts = {};
    confirmed.forEach((sample) => (sample.reviewFlags || []).forEach((flag) => (flag.reasons || []).forEach((reason) => {
      reviewReasonCounts[reason] = (reviewReasonCounts[reason] || 0) + 1;
    })));
    const first = provenance[0] || {};
    return {
      id: id("development_visual_report"),
      batchId: batch.id,
      projectId: batch.projectId,
      labels: [...REPORT_LABELS],
      totalImageCount: batch.samples.length,
      successfulImageCount: confirmed.length,
      failedImageCount: failed.length,
      humanConfirmedImageCount: confirmed.length,
      totalFieldCount,
      reviewedFieldCount,
      acceptedFieldCount: totalFieldCount - changedFieldCount,
      changedFieldCount,
      reviewRatio: totalFieldCount ? reviewedFieldCount / totalFieldCount : 0,
      modificationRate: totalFieldCount ? changedFieldCount / totalFieldCount : 0,
      provider: batch.provider || text(first.provider) || null,
      requestedModel: batch.requestedModel || text(first.requestedModel) || null,
      resolvedModel: batch.resolvedModel || text(first.resolvedModel) || null,
      totalLatencyMs,
      averageLatencyMs: confirmed.length ? totalLatencyMs / confirmed.length : 0,
      totalProviderCallCount,
      perImageMetrics,
      usage,
      reviewReasonCounts,
      failures: failed.map((sample) => ({ sampleId: sample.sampleId, ...sanitizeFailure(sample.failure), attemptCount: Number(sample.attemptCount || 0) })),
      createdBy: actor.id,
      createdAt: now
    };
  }

  async function createReport({ projectId, actor } = {}) {
    await authorizedProject(projectId, actor);
    let report;
    await update((db) => {
      const batch = activeBatch(db, projectId);
      const project = assertProjectBinding(db, batch);
      if (batch.reportId) {
        report = (db.developmentVisualReports || []).find((item) => item.id === batch.reportId);
        if (!report) throw createHttpError(409, "DEVELOPMENT_VISUAL_REPORT_STALE", "Development visual report binding is stale");
        return db;
      }
      const projectSampleCount = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id).length;
      if (batch.samples.length !== projectSampleCount
        || batch.samples.some((sample) => !["confirmed", "failed"].includes(sample.state))) {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_BATCH_INCOMPLETE", "Every successful sample must be confirmed before creating a report");
      }
      const now = clockDate(clock).toISOString();
      report = reportFor(batch, actor, now);
      const finalized = { ...batch, reportId: report.id, updatedAt: now };
      return append({
        ...replaceBatch(db, batch.id, finalized),
        developmentVisualReports: [report, ...(db.developmentVisualReports || [])]
      }, {
        actorId: actor.id,
        action: "development_visual_prefill.report_created",
        entityType: "developmentVisualReport",
        entityId: report.id,
        metadata: { projectId: batch.projectId, batchId: batch.id, successfulImageCount: report.successfulImageCount, failedImageCount: report.failedImageCount },
        createdAt: now
      });
    });
    return publicReport(report);
  }

  return {
    startSmoke,
    approveRemaining,
    getBatch,
    claimNext,
    completeClaim,
    failClaim,
    retrySample,
    confirmSample,
    bulkConfirmZeroException,
    createReport
  };
}

module.exports = {
  CLAIM_LEASE_MS,
  MAX_PROVIDER_CALLS_PER_IMAGE,
  REPORT_LABELS,
  createDevelopmentVisualPrefillService
};
