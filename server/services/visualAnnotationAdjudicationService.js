const { isDeepStrictEqual } = require("node:util");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { compareAnnotationBatches } = require("../visualOntology/annotationAgreement");
const { createArtifactAuthorityFromEnv } = require("../visualOntology/artifactAuthority");
const {
  ANNOTATION_BATCH_SCHEMA_VERSION,
  createAnnotationAgreementArtifact,
  createAnnotationBatchArtifact,
  createResolvedAnnotationBatchArtifact,
  selectApplicableFields,
  validateAnnotationBatchArtifact,
  validateAnnotationRecord
} = require("../visualOntology/annotationSchema");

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

function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function projectFromDatabase(db, projectId) {
  const project = (db.visualAnnotationProjects || []).find((item) => item.id === projectId);
  if (!project) throw createHttpError(404, "NOT_FOUND", "Visual annotation project was not found");
  return project;
}

function assertAnnotator(project, actor, projectService) {
  const side = projectService.assertProjectRole(project, actor, ["annotator_a", "annotator_b"]);
  if (!["annotator_a", "annotator_b"].includes(side)) {
    throw createHttpError(403, "VISUAL_ANNOTATION_PROJECT_FORBIDDEN", "Project access is not allowed");
  }
  return side;
}

function assertAdjudicator(project, actor, projectService) {
  return projectService.assertProjectRole(project, actor, ["adjudicator"]);
}

function annotationRecord(draft, submission) {
  return {
    sampleId: submission.sourceSampleId,
    ontologyVersion: submission.ontologyVersion,
    context: clone(submission.context),
    openDescription: submission.openDescription,
    startedAt: draft.startedAt,
    completedAt: submission.completedAt,
    values: clone(submission.values)
  };
}

function currentSubmissions(db, project, side) {
  const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id);
  if (!samples.length) {
    throw createHttpError(409, "VISUAL_ANNOTATION_BATCH_INCOMPLETE", "Every project sample requires one current immutable submission");
  }
  return samples.map((sample) => {
    const drafts = (db.visualAnnotationDrafts || [])
      .filter((draft) => draft.projectId === project.id && draft.sampleId === sample.id && draft.annotationSide === side);
    const latestVersion = drafts.reduce((version, draft) => Math.max(version, draft.version), -1);
    const current = drafts.filter((draft) => draft.version === latestVersion);
    if (current.length !== 1 || current[0].status !== "submitted" || !text(current[0].submissionId)) {
      throw createHttpError(409, "VISUAL_ANNOTATION_BATCH_INCOMPLETE", "Every project sample requires one current immutable submission", { sampleId: sample.id, annotationSide: side });
    }
    const matches = (db.visualAnnotationSubmissions || []).filter((submission) => submission.id === current[0].submissionId
      && submission.projectId === project.id && submission.sampleId === sample.id && submission.annotationSide === side);
    if (matches.length !== 1) {
      throw createHttpError(409, "VISUAL_ANNOTATION_BATCH_INCOMPLETE", "Every project sample requires one current immutable submission", { sampleId: sample.id, annotationSide: side });
    }
    return { draft: current[0], submission: matches[0] };
  });
}

function batchArtifacts(project) {
  const artifacts = project.annotationBatchArtifacts || {};
  return { left: artifacts.annotator_a, right: artifacts.annotator_b };
}

function resolutionValue(input, adjudication, leftArtifact) {
  if (input.selection === "left" || input.selection === "right") {
    return { sampleId: adjudication.sampleId, fieldId: adjudication.fieldId, selection: input.selection };
  }
  const keys = ["fieldId", "state", "value", "confidence", "evidenceRegions", "note"];
  if (input.selection !== "canonical" || !exactKeys(input.canonicalValue, keys) || input.canonicalValue.fieldId !== adjudication.fieldId) {
    throw createHttpError(400, "VISUAL_ANNOTATION_RESOLUTION_INVALID", "Resolution must select left, right, or one complete canonical value");
  }
  const record = leftArtifact.payload.records.find((item) => item.sampleId === adjudication.sampleId);
  if (!record) throw createHttpError(400, "VISUAL_ANNOTATION_RESOLUTION_INVALID", "Resolution does not identify a signed annotation field");
  const values = record.values.map((entry) => entry.fieldId === adjudication.fieldId ? input.canonicalValue : entry);
  let normalized;
  try {
    normalized = validateAnnotationRecord({ sampleId: record.sampleId, ontologyVersion: record.ontologyVersion, values }, record.context);
  } catch {
    throw createHttpError(400, "VISUAL_ANNOTATION_RESOLUTION_INVALID", "Canonical resolution is invalid for the ontology field");
  }
  const canonicalValue = clone(normalized.values.find((entry) => entry.fieldId === adjudication.fieldId));
  const field = selectApplicableFields(record.context).find((item) => item.fieldId === adjudication.fieldId);
  if (canonicalValue.state === "observed" && !canonicalValue.evidenceRegions.length
    && (field?.constraintStrength === "hard" || field?.errorSeverity === "critical")) {
    throw createHttpError(400, "VISUAL_ANNOTATION_RESOLUTION_EVIDENCE_REQUIRED", "Critical canonical resolutions require evidence", { fieldId: adjudication.fieldId });
  }
  return { sampleId: adjudication.sampleId, fieldId: adjudication.fieldId, selection: "canonical", canonicalValue };
}

function createVisualAnnotationAdjudicationService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  createId: id = createId,
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  authority = createArtifactAuthorityFromEnv(process.env),
  clock = () => new Date()
} = {}) {
  async function finalizeAnnotatorBatch(input, actor) {
    const projectId = text(input?.projectId);
    const authorized = await projectService.getProjectInternal(projectId);
    assertAnnotator(authorized, actor, projectService);
    let result;
    await update((db) => {
      const project = projectFromDatabase(db, projectId);
      const side = assertAnnotator(project, actor, projectService);
      const annotatorId = side === "annotator_a" ? project.roles.annotatorAId : project.roles.annotatorBId;
      const existing = project.annotationBatchArtifacts?.[side];
      if (existing) {
        const verified = validateAnnotationBatchArtifact(existing, project.preparedManifest, authority);
        if (verified.annotatorId !== annotatorId) {
          throw createHttpError(409, "VISUAL_ANNOTATION_BATCH_STALE", "Stored annotation batch does not match the project annotator");
        }
        result = existing;
        return db;
      }

      const selected = currentSubmissions(db, project, side);
      const ontologyVersion = project.ontologyVersion || selected[0]?.submission.ontologyVersion;
      const batch = {
        schemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
        ontologyVersion,
        mode: "real_pilot",
        annotatorId,
        records: selected.map(({ draft, submission }) => annotationRecord(draft, submission))
      };
      const now = clockDate(clock).toISOString();
      result = createAnnotationBatchArtifact(batch, { reviewerId: annotatorId, signedAt: now }, project.preparedManifest, authority);
      const annotationBatchArtifacts = { ...(project.annotationBatchArtifacts || {}), [side]: result };
      let visualAnnotationAdjudications = db.visualAnnotationAdjudications || [];
      const nextProject = { ...project, annotationBatchArtifacts, updatedAt: now };
      const artifacts = batchArtifacts(nextProject);
      if (artifacts.left && artifacts.right) {
        const comparison = compareAnnotationBatches(artifacts.left, artifacts.right, {
          authority,
          preparedManifestArtifact: project.preparedManifest
        });
        const disagreements = comparison.summary.fieldDisagreements.map((item) => ({
          id: id("visual_annotation_adjudication"),
          projectId: project.id,
          key: JSON.stringify([item.sampleId, item.fieldId]),
          sampleId: item.sampleId,
          fieldId: item.fieldId,
          reason: item.reason,
          left: { fieldId: item.fieldId, ...clone(item.left) },
          right: { fieldId: item.fieldId, ...clone(item.right) },
          leftAnnotationDigest: artifacts.left.payloadDigest,
          rightAnnotationDigest: artifacts.right.payloadDigest,
          revision: 0,
          resolution: null,
          createdAt: now,
          updatedAt: now
        }));
        visualAnnotationAdjudications = [
          ...disagreements,
          ...visualAnnotationAdjudications.filter((item) => item.projectId !== project.id)
        ];
      }
      const audited = append({
        ...db,
        visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === project.id ? nextProject : item),
        visualAnnotationAdjudications
      }, {
        actorId: actor.id,
        action: "visual_annotation_batch.finalized",
        entityType: "visualAnnotationProject",
        entityId: project.id,
        metadata: { annotationSide: side, annotatorId, batchDigest: result.payloadDigest },
        createdAt: now
      });
      return audited;
    });
    return clone(result);
  }

  async function getAdjudicationQueue(input, actor) {
    const projectId = text(input?.projectId);
    const project = await projectService.getProjectInternal(projectId);
    assertAdjudicator(project, actor, projectService);
    const artifacts = batchArtifacts(project);
    if (!artifacts.left || !artifacts.right) {
      throw createHttpError(409, "VISUAL_ANNOTATION_ADJUDICATION_NOT_READY", "Both signed annotation batches are required before adjudication");
    }
    const db = await read();
    const sampleRecords = new Map((db.visualAnnotationSamples || [])
      .filter((item) => item.projectId === projectId)
      .map((item) => [item.sampleId, item]));
    return clone((db.visualAnnotationAdjudications || [])
      .filter((item) => item.projectId === projectId)
      .sort((left, right) => left.sampleId.localeCompare(right.sampleId) || left.fieldId.localeCompare(right.fieldId))
      .map((item) => {
        const sample = sampleRecords.get(item.sampleId);
        return {
          ...item,
          imageUrl: sample
            ? `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/samples/${encodeURIComponent(sample.id)}/image`
            : null
        };
      }));
  }

  async function saveResolution(input, actor) {
    const projectId = text(input?.projectId);
    const authorized = await projectService.getProjectInternal(projectId);
    assertAdjudicator(authorized, actor, projectService);
    let result;
    await update((db) => {
      const project = projectFromDatabase(db, projectId);
      assertAdjudicator(project, actor, projectService);
      if (project.status === "resolved") {
        throw createHttpError(409, "VISUAL_ANNOTATION_PROJECT_RESOLVED", "Resolved visual annotation projects are read-only");
      }
      const artifacts = batchArtifacts(project);
      if (!artifacts.left || !artifacts.right) {
        throw createHttpError(409, "VISUAL_ANNOTATION_ADJUDICATION_NOT_READY", "Both signed annotation batches are required before adjudication");
      }
      const adjudicationId = text(input?.adjudicationId);
      const adjudication = (db.visualAnnotationAdjudications || []).find((item) => item.id === adjudicationId && item.projectId === projectId);
      if (!adjudication) throw createHttpError(404, "NOT_FOUND", "Visual annotation adjudication was not found");
      const currentRevision = Number.isInteger(adjudication.revision) ? adjudication.revision : 0;
      if (!Number.isInteger(input?.expectedRevision) || input.expectedRevision !== currentRevision) {
        throw createHttpError(409, "VISUAL_ANNOTATION_RESOLUTION_STALE", "The adjudication has a newer resolution", { currentRevision });
      }
      if (input?.leftAnnotationDigest !== artifacts.left.payloadDigest || input?.rightAnnotationDigest !== artifacts.right.payloadDigest
        || adjudication.leftAnnotationDigest !== artifacts.left.payloadDigest || adjudication.rightAnnotationDigest !== artifacts.right.payloadDigest) {
        throw createHttpError(409, "VISUAL_ANNOTATION_RESOLUTION_STALE", "Resolution source digests do not match the signed annotation batches");
      }
      const resolution = resolutionValue(input, adjudication, artifacts.left);
      const now = clockDate(clock).toISOString();
      result = { ...adjudication, revision: currentRevision + 1, resolution, resolvedBy: actor.id, resolvedAt: now, updatedAt: now };
      return append({
        ...db,
        visualAnnotationAdjudications: db.visualAnnotationAdjudications.map((item) => item.id === adjudication.id ? result : item)
      }, {
        actorId: actor.id,
        action: "visual_annotation_adjudication.resolved",
        entityType: "visualAnnotationAdjudication",
        entityId: adjudication.id,
        metadata: { projectId, sampleId: adjudication.sampleId, fieldId: adjudication.fieldId, selection: resolution.selection },
        createdAt: now
      });
    });
    return clone(result);
  }

  async function finalizeResolvedBatch(input, actor) {
    const projectId = text(input?.projectId);
    const authorized = await projectService.getProjectInternal(projectId);
    assertAdjudicator(authorized, actor, projectService);
    let result;
    await update((db) => {
      const project = projectFromDatabase(db, projectId);
      assertAdjudicator(project, actor, projectService);
      const artifacts = batchArtifacts(project);
      if (!artifacts.left || !artifacts.right) {
        throw createHttpError(409, "VISUAL_ANNOTATION_ADJUDICATION_NOT_READY", "Both signed annotation batches are required before finalization");
      }
      if (project.resolvedAnnotationArtifact) {
        const expected = createResolvedAnnotationBatchArtifact({
          preparedManifestArtifact: project.preparedManifest,
          leftAnnotationArtifact: artifacts.left,
          rightAnnotationArtifact: artifacts.right,
          agreementArtifact: project.annotationAgreementArtifact
        }, authority);
        if (!isDeepStrictEqual(expected, project.resolvedAnnotationArtifact)) {
          throw createHttpError(409, "VISUAL_ANNOTATION_RESOLUTION_STALE", "Resolved output does not match the current signed parent chain");
        }
        result = project.resolvedAnnotationArtifact;
        return db;
      }
      const adjudications = (db.visualAnnotationAdjudications || [])
        .filter((item) => item.projectId === projectId)
        .sort((left, right) => left.sampleId.localeCompare(right.sampleId) || left.fieldId.localeCompare(right.fieldId));
      if (adjudications.some((item) => !item.resolution)) {
        throw createHttpError(409, "VISUAL_ANNOTATION_RESOLUTION_INCOMPLETE", "Every disagreement requires one resolution before finalization");
      }
      if (adjudications.some((item) => item.leftAnnotationDigest !== artifacts.left.payloadDigest || item.rightAnnotationDigest !== artifacts.right.payloadDigest)) {
        throw createHttpError(409, "VISUAL_ANNOTATION_RESOLUTION_STALE", "Adjudication queue does not match the signed annotation batches");
      }
      const now = clockDate(clock).toISOString();
      const agreementInput = {
        preparedManifestArtifact: project.preparedManifest,
        leftAnnotationArtifact: artifacts.left,
        rightAnnotationArtifact: artifacts.right,
        adjudication: { status: "approved", resolutions: adjudications.map((item) => clone(item.resolution)) }
      };
      const annotationAgreementArtifact = createAnnotationAgreementArtifact(agreementInput, { reviewerId: actor.id, signedAt: now }, authority);
      const resolvedAnnotationArtifact = createResolvedAnnotationBatchArtifact({
        preparedManifestArtifact: project.preparedManifest,
        leftAnnotationArtifact: artifacts.left,
        rightAnnotationArtifact: artifacts.right,
        agreementArtifact: annotationAgreementArtifact
      }, authority);
      result = resolvedAnnotationArtifact;
      const resolvedProject = {
        ...project,
        status: "resolved",
        annotationAgreementArtifact,
        resolvedAnnotationArtifact,
        resolvedAnnotationParentDigests: clone(resolvedAnnotationArtifact.parentDigests),
        resolvedAt: now,
        updatedAt: now
      };
      return append({
        ...db,
        visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === project.id ? resolvedProject : item)
      }, {
        actorId: actor.id,
        action: "visual_annotation_project.resolved",
        entityType: "visualAnnotationProject",
        entityId: project.id,
        metadata: {
          agreementDigest: annotationAgreementArtifact.payloadDigest,
          resolvedAnnotationDigest: resolvedAnnotationArtifact.payloadDigest,
          parentDigests: clone(resolvedAnnotationArtifact.parentDigests)
        },
        createdAt: now
      });
    });
    return clone(result);
  }

  return { finalizeAnnotatorBatch, getAdjudicationQueue, saveResolution, finalizeResolvedBatch };
}

module.exports = { createVisualAnnotationAdjudicationService };
