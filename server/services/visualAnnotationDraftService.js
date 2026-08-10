const { isDeepStrictEqual } = require("node:util");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createVisualAnnotationPrefillService } = require("./visualAnnotationPrefillService");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { validateAnnotationRecord } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function isCriticalField(field) {
  return field?.constraintStrength === "hard" || field?.errorSeverity === "critical";
}

function annotationSide(project, actor, projectService) {
  const side = projectService.assertProjectRole(project, actor, ["annotator_a", "annotator_b"]);
  if (!["annotator_a", "annotator_b"].includes(side)) {
    throw createHttpError(403, "VISUAL_ANNOTATION_PROJECT_FORBIDDEN", "Project access is not allowed");
  }
  return side;
}

function unknownValue(fieldId) {
  return { fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: "" };
}

function normalizeValues(values, sourceSampleId, context) {
  return clone(validateAnnotationRecord({
    sampleId: sourceSampleId,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    values
  }, context).values);
}

function initialValues(input, sourceSampleId) {
  const suppliedPrefill = input.prefillValues && typeof input.prefillValues === "object"
    ? input.applicableFields.map((field) => input.prefillValues[field.fieldId])
    : null;
  const values = suppliedPrefill || input.applicableFields.map((field) => unknownValue(field.fieldId));
  const normalized = normalizeValues(values, sourceSampleId, input.context);
  return { values: normalized, prefillValues: suppliedPrefill ? clone(normalized) : null };
}

function normalizeConfirmedFieldIds(value, applicableFields, fallback = []) {
  const source = value === undefined ? fallback : value;
  if (!Array.isArray(source)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_CONFIRMATIONS_INVALID", "Confirmed annotation fields must be an array");
  }
  const requested = new Set(source.map(text));
  if (requested.has("") || requested.size !== source.length
    || [...requested].some((fieldId) => !applicableFields.some((field) => field.fieldId === fieldId))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_CONFIRMATIONS_INVALID", "Confirmed annotation fields must identify unique applicable fields");
  }
  return applicableFields.map((field) => field.fieldId).filter((fieldId) => requested.has(fieldId));
}

function currentDraft(drafts, projectId, sampleId, side) {
  return (drafts || [])
    .filter((draft) => draft.projectId === projectId && draft.sampleId === sampleId && draft.annotationSide === side)
    .sort((left, right) => right.version - left.version)[0];
}

function requireRevision(draft, expectedRevision) {
  if (!Number.isInteger(expectedRevision) || expectedRevision !== draft.revision) {
    throw createHttpError(409, "VISUAL_ANNOTATION_DRAFT_STALE", "The visual annotation draft has a newer revision", { currentRevision: draft.revision });
  }
}

function createVisualAnnotationDraftService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  createId: id = createId,
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  prefillService = createVisualAnnotationPrefillService({ readDatabase: read, updateDatabase: update, projectService }),
  clock = () => new Date()
} = {}) {
  async function annotationAccess({ projectId, sampleId } = {}, actor) {
    const normalizedProjectId = text(projectId);
    const normalizedSampleId = text(sampleId);
    const project = await projectService.getProjectInternal(normalizedProjectId);
    const side = annotationSide(project, actor, projectService);
    const input = await prefillService.annotationInputFor({ projectId: normalizedProjectId, sampleId: normalizedSampleId, actor });
    const db = await read();
    const sample = (db.visualAnnotationSamples || []).find((item) => item.projectId === normalizedProjectId && item.id === normalizedSampleId);
    if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual annotation sample was not found");
    const batch = (db.visualPrefillBatches || []).find((item) => item.projectId === normalizedProjectId
      && (!project.activePrefillBatchId || item.id === project.activePrefillBatchId));
    const assignment = batch?.assignments?.find((item) => item.sampleId === normalizedSampleId);
    if (!assignment) {
      throw createHttpError(409, "VISUAL_ANNOTATION_SAMPLE_UNASSIGNED", "Visual annotation sample assignment is not ready");
    }
    return { project, side, input, sample, projectId: normalizedProjectId, sampleId: normalizedSampleId };
  }

  function newDraft(access, now, version = 1, returned) {
    const initial = initialValues(access.input, access.sample.sampleId);
    const draft = {
      id: id("visual_annotation_draft"),
      projectId: access.projectId,
      sampleId: access.sampleId,
      sourceSampleId: access.sample.sampleId,
      annotationSide: access.side,
      annotatorId: access.side === "annotator_a" ? access.project.roles.annotatorAId : access.project.roles.annotatorBId,
      version,
      revision: 0,
      status: "draft",
      ontologyVersion: VISUAL_ONTOLOGY_VERSION,
      context: clone(access.input.context),
      openDescription: "",
      values: initial.values,
      confirmedFieldIds: [],
      prefillValues: initial.prefillValues,
      startedAt: now,
      createdAt: now,
      updatedAt: now
    };
    return returned ? { ...draft, ...returned } : draft;
  }

  async function getDraft(input, actor) {
    const access = await annotationAccess(input, actor);
    let result;
    await update((db) => {
      result = currentDraft(db.visualAnnotationDrafts, access.projectId, access.sampleId, access.side);
      if (result) return db;
      const now = clockDate(clock).toISOString();
      result = newDraft(access, now);
      return { ...db, visualAnnotationDrafts: [result, ...(db.visualAnnotationDrafts || [])] };
    });
    return clone(result);
  }

  async function saveDraft(input, actor) {
    const access = await annotationAccess(input, actor);
    const openDescription = typeof input?.openDescription === "string" ? input.openDescription : "";
    let result;
    await update((db) => {
      const drafts = db.visualAnnotationDrafts || [];
      const existing = currentDraft(drafts, access.projectId, access.sampleId, access.side);
      const now = clockDate(clock).toISOString();
      const draft = existing || newDraft(access, now);
      requireRevision(draft, input?.expectedRevision);
      if (draft.status === "submitted") {
        throw createHttpError(409, "VISUAL_ANNOTATION_DRAFT_SUBMITTED", "Submitted visual annotation drafts are read-only");
      }
      const normalizedValues = normalizeValues(input?.values, access.sample.sampleId, access.input.context);
      const confirmedFieldIds = normalizeConfirmedFieldIds(input?.confirmedFieldIds, access.input.applicableFields, draft.confirmedFieldIds || []);
      const previousByField = new Map(draft.values.map((entry) => [entry.fieldId, entry]));
      const changedFieldIds = normalizedValues
        .filter((entry) => !isDeepStrictEqual(entry, previousByField.get(entry.fieldId)))
        .map((entry) => entry.fieldId);
      result = {
        ...draft,
        openDescription,
        values: normalizedValues,
        confirmedFieldIds,
        revision: draft.revision + 1,
        updatedAt: now
      };
      const nextDrafts = existing
        ? drafts.map((item) => item.id === draft.id ? result : item)
        : [result, ...drafts];
      return append({ ...db, visualAnnotationDrafts: nextDrafts }, {
        actorId: actor.id,
        action: "visual_annotation_draft.saved",
        entityType: "visualAnnotationDraft",
        entityId: result.id,
        metadata: {
          projectId: result.projectId,
          sampleId: result.sampleId,
          annotationSide: result.annotationSide,
          revision: result.revision,
          changedFieldIds,
          confirmedFieldIds: clone(confirmedFieldIds)
        },
        createdAt: now
      });
    });
    return clone(result);
  }

  function completionEvidenceFieldIds(draft, applicableFields) {
    const prefillByField = new Map((draft.prefillValues || []).map((entry) => [entry.fieldId, entry]));
    const metadataByField = new Map(applicableFields.map((field) => [field.fieldId, field]));
    return draft.values.filter((entry) => {
      if (entry.state !== "observed" || entry.evidenceRegions.length > 0) return false;
      const prefill = prefillByField.get(entry.fieldId);
      const changedFromPrefill = prefill && !isDeepStrictEqual(
        { state: entry.state, value: entry.value },
        { state: prefill.state, value: prefill.value }
      );
      return isCriticalField(metadataByField.get(entry.fieldId)) || changedFromPrefill;
    }).map((entry) => entry.fieldId);
  }

  async function submitDraft(input, actor) {
    const access = await annotationAccess(input, actor);
    let result;
    await update((db) => {
      const drafts = db.visualAnnotationDrafts || [];
      const draft = currentDraft(drafts, access.projectId, access.sampleId, access.side);
      if (!draft) throw createHttpError(404, "NOT_FOUND", "Visual annotation draft was not found");
      requireRevision(draft, input?.expectedRevision);
      if (draft.status === "submitted") {
        result = (db.visualAnnotationSubmissions || []).find((submission) => submission.id === draft.submissionId);
        if (!result) throw createHttpError(409, "VISUAL_ANNOTATION_SUBMISSION_MISSING", "Submitted visual annotation history is unavailable");
        return db;
      }
      if (!text(draft.openDescription)) {
        throw createHttpError(400, "VISUAL_ANNOTATION_OPEN_DESCRIPTION_REQUIRED", "A non-empty open description is required before submission");
      }
      const confirmed = new Set(draft.confirmedFieldIds || []);
      const unconfirmedFieldIds = access.input.applicableFields.map((field) => field.fieldId).filter((fieldId) => !confirmed.has(fieldId));
      if (unconfirmedFieldIds.length) {
        throw createHttpError(400, "VISUAL_ANNOTATION_FIELDS_UNCONFIRMED", "Every applicable field requires an explicit human decision", { fieldIds: unconfirmedFieldIds });
      }
      const normalizedValues = normalizeValues(draft.values, draft.sourceSampleId, draft.context);
      const fieldIds = completionEvidenceFieldIds({ ...draft, values: normalizedValues }, access.input.applicableFields);
      if (fieldIds.length) {
        throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REQUIRED", "Critical and changed-prefill observations require evidence", { fieldIds });
      }
      const now = clockDate(clock).toISOString();
      result = {
        id: id("visual_annotation_submission"),
        projectId: draft.projectId,
        sampleId: draft.sampleId,
        sourceSampleId: draft.sourceSampleId,
        annotationSide: draft.annotationSide,
        annotatorId: draft.annotatorId,
        version: draft.version,
        revision: draft.revision,
        ontologyVersion: draft.ontologyVersion,
        context: clone(draft.context),
        openDescription: text(draft.openDescription),
        values: clone(normalizedValues),
        confirmedFieldIds: clone(draft.confirmedFieldIds),
        prefillValues: clone(draft.prefillValues),
        startedAt: draft.startedAt,
        completedAt: now,
        createdAt: now
      };
      const submittedDraft = { ...draft, status: "submitted", submissionId: result.id, completedAt: now, updatedAt: now };
      return append({
        ...db,
        visualAnnotationDrafts: drafts.map((item) => item.id === draft.id ? submittedDraft : item),
        visualAnnotationSubmissions: [result, ...(db.visualAnnotationSubmissions || [])]
      }, {
        actorId: actor.id,
        action: "visual_annotation_submission.submitted",
        entityType: "visualAnnotationSubmission",
        entityId: result.id,
        metadata: { projectId: result.projectId, sampleId: result.sampleId, annotationSide: result.annotationSide, version: result.version, revision: result.revision },
        createdAt: now
      });
    });
    return clone(result);
  }

  async function returnSubmission(input, actor) {
    const projectId = text(input?.projectId);
    const sampleId = text(input?.sampleId);
    const submissionId = text(input?.submissionId);
    const reason = text(input?.reason);
    const project = await projectService.getProjectInternal(projectId);
    projectService.assertProjectRole(project, actor, ["admin"]);
    if (!reason) throw createHttpError(400, "VISUAL_ANNOTATION_RETURN_REASON_REQUIRED", "A non-empty return reason is required");
    let result;
    await update((db) => {
      const persistedProject = (db.visualAnnotationProjects || []).find((item) => item.id === projectId);
      if (!persistedProject) throw createHttpError(404, "NOT_FOUND", "Visual annotation project was not found");
      projectService.assertProjectRole(persistedProject, actor, ["admin"]);
      const submission = (db.visualAnnotationSubmissions || []).find((item) => item.id === submissionId && item.projectId === projectId && item.sampleId === sampleId);
      if (!submission) throw createHttpError(404, "NOT_FOUND", "Visual annotation submission was not found");
      if (persistedProject.annotationBatchArtifacts?.[submission.annotationSide]) {
        throw createHttpError(409, "VISUAL_ANNOTATION_BATCH_FINALIZED", "Signed annotation batches cannot be returned for rework");
      }
      const drafts = db.visualAnnotationDrafts || [];
      const latest = currentDraft(drafts, projectId, sampleId, submission.annotationSide);
      if (!latest || latest.status !== "submitted" || latest.submissionId !== submission.id) {
        throw createHttpError(409, "VISUAL_ANNOTATION_SUBMISSION_NOT_CURRENT", "Only the current immutable submission can be returned");
      }
      const now = clockDate(clock).toISOString();
      result = {
        id: id("visual_annotation_draft"),
        projectId: submission.projectId,
        sampleId: submission.sampleId,
        sourceSampleId: submission.sourceSampleId,
        annotationSide: submission.annotationSide,
        annotatorId: submission.annotatorId,
        version: submission.version + 1,
        revision: 0,
        status: "draft",
        ontologyVersion: submission.ontologyVersion,
        context: clone(submission.context),
        openDescription: submission.openDescription,
        values: clone(submission.values),
        confirmedFieldIds: clone(submission.confirmedFieldIds || submission.values.map((entry) => entry.fieldId)),
        prefillValues: clone(submission.prefillValues),
        startedAt: submission.startedAt,
        returnedFromSubmissionId: submission.id,
        returnReason: reason,
        returnedBy: actor.id,
        returnedAt: now,
        createdAt: now,
        updatedAt: now
      };
      return append({ ...db, visualAnnotationDrafts: [result, ...drafts] }, {
        actorId: actor.id,
        action: "visual_annotation_submission.returned",
        entityType: "visualAnnotationSubmission",
        entityId: submission.id,
        metadata: { projectId, sampleId, annotationSide: submission.annotationSide, reason, draftVersion: result.version },
        createdAt: now
      });
    });
    return clone(result);
  }

  async function listCurrentSubmissions(input, actor) {
    const projectId = text(input?.projectId);
    const project = await projectService.getProjectInternal(projectId);
    projectService.assertProjectRole(project, actor, ["admin"]);
    const db = await read();
    const latest = new Map();
    for (const draft of (db.visualAnnotationDrafts || []).filter((item) => item.projectId === projectId)) {
      const key = `${draft.sampleId}\u0000${draft.annotationSide}`;
      const current = latest.get(key);
      if (!current || Number(draft.version) > Number(current.version)) latest.set(key, draft);
    }
    return clone([...latest.values()]
      .filter((draft) => draft.status === "submitted" && text(draft.submissionId))
      .map((draft) => ({
        projectId,
        sampleId: draft.sampleId,
        sourceSampleId: draft.sourceSampleId,
        annotationSide: draft.annotationSide,
        submissionId: draft.submissionId,
        version: draft.version
      }))
      .sort((left, right) => left.sampleId.localeCompare(right.sampleId) || left.annotationSide.localeCompare(right.annotationSide)));
  }

  return { getDraft, listCurrentSubmissions, saveDraft, submitDraft, returnSubmission };
}

module.exports = { createVisualAnnotationDraftService, isCriticalField };
