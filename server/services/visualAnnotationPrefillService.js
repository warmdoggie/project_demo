const { randomInt: cryptoRandomInt } = require("node:crypto");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");

const SIMULATION_MODE = "simulation";
const SIMULATION_MODEL = "visual-analyzer-simulated";
const SIMULATION_MODEL_VERSION = "visual-analyzer-simulated-v1";

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function fisherYates(items, randomInt) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const randomIndex = randomInt(index + 1);
    if (!Number.isInteger(randomIndex) || randomIndex < 0 || randomIndex > index) {
      throw new Error("randomInt must return an integer within its exclusive upper bound");
    }
    [shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
  }
  return shuffled;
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

function simulatedValues(fields) {
  return fields.map((field) => ({
    fieldId: field.fieldId,
    state: "unknown",
    value: null,
    confidence: 0,
    evidenceRegions: []
  }));
}

function valuesMap(values) {
  return Object.fromEntries(values.map((value) => [value.fieldId, value]));
}

function publicEstimate(estimate) {
  return {
    id: estimate.id,
    projectId: estimate.projectId,
    mode: estimate.mode,
    model: estimate.model,
    imageCount: estimate.imageCount,
    assistedCount: estimate.assistedCount,
    manualCount: estimate.manualCount,
    estimatedCalls: estimate.estimatedCalls,
    estimatedCostCny: estimate.estimatedCostCny
  };
}

function requireSimulation(mode) {
  if (mode !== SIMULATION_MODE) {
    throw createHttpError(400, "VISUAL_ANNOTATION_LIVE_PREFILL_DISABLED", "Live visual annotation prefill is disabled");
  }
}

function requirePreparedProject(project) {
  if (!project || project.status !== "prepared" || !project.preparedManifest?.payloadDigest) {
    throw createHttpError(409, "VISUAL_ANNOTATION_PREFILL_PROJECT_NOT_READY", "Prepared samples are required before simulated prefill");
  }
}

function createVisualAnnotationPrefillService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  createId: id = createId,
  randomInt = cryptoRandomInt,
  simulatePrefill = ({ fields }) => simulatedValues(fields),
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  clock = () => new Date()
} = {}) {
  async function authorizedProject(projectId, actor, allowed) {
    const project = await projectService.getProjectInternal(text(projectId));
    projectService.assertProjectRole(project, actor, allowed);
    return project;
  }

  async function estimatePrefill(projectId, actor, options = {}) {
    requireSimulation(options.mode === undefined ? SIMULATION_MODE : options.mode);
    await authorizedProject(projectId, actor, ["admin"]);
    let estimate;
    await update((db) => {
      const project = (db.visualAnnotationProjects || []).find((item) => item.id === text(projectId));
      if (!project) throw createHttpError(404, "NOT_FOUND", "Visual annotation project was not found");
      projectService.assertProjectRole(project, actor, ["admin"]);
      requirePreparedProject(project);
      const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id);
      const manualCount = Math.round(samples.length * 0.2);
      estimate = {
        id: id("prefill_estimate"),
        projectId: project.id,
        mode: SIMULATION_MODE,
        model: SIMULATION_MODEL,
        imageCount: samples.length,
        assistedCount: samples.length - manualCount,
        manualCount,
        estimatedCalls: samples.length - manualCount,
        estimatedCostCny: 0,
        createdAt: clockDate(clock).toISOString()
      };
      const prefillEstimates = [...(project.prefillEstimates || []), estimate];
      return {
        ...db,
        visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === project.id ? { ...item, prefillEstimates, updatedAt: estimate.createdAt } : item)
      };
    });
    return publicEstimate(estimate);
  }

  async function approveSimulatedPrefill({ projectId, estimateId, actor } = {}) {
    await authorizedProject(projectId, actor, ["admin"]);
    let approved;
    await update((db) => {
      const project = (db.visualAnnotationProjects || []).find((item) => item.id === text(projectId));
      if (!project) throw createHttpError(404, "NOT_FOUND", "Visual annotation project was not found");
      projectService.assertProjectRole(project, actor, ["admin"]);
      requirePreparedProject(project);
      const estimate = (project.prefillEstimates || []).find((item) => item.id === text(estimateId));
      if (!estimate || estimate.projectId !== project.id) throw createHttpError(404, "NOT_FOUND", "Visual annotation prefill estimate was not found");
      requireSimulation(estimate.mode);
      const existingBatch = (db.visualPrefillBatches || []).find((item) => (
        item.projectId === project.id
          && (!project.activePrefillBatchId || item.id === project.activePrefillBatchId)
      ));
      if (existingBatch) {
        if (existingBatch.estimateId !== estimate.id) {
          throw createHttpError(409, "VISUAL_ANNOTATION_PREFILL_ALREADY_APPROVED", "The visual annotation project already has an approved prefill assignment");
        }
        approved = publicEstimate(estimate);
        if (project.activePrefillBatchId === existingBatch.id) return db;
        return {
          ...db,
          visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === project.id
            ? { ...item, activePrefillBatchId: existingBatch.id }
            : item)
        };
      }
      const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id);
      const manualCount = Math.round(samples.length * 0.2);
      if (estimate.imageCount !== samples.length || estimate.manualCount !== manualCount) {
        throw createHttpError(409, "VISUAL_ANNOTATION_PREFILL_ESTIMATE_STALE", "Visual annotation prefill estimate is stale");
      }
      const manualIds = new Set(fisherYates(samples.map((sample) => sample.id), randomInt).slice(0, manualCount));
      const now = clockDate(clock).toISOString();
      const assignments = samples.map((sample) => {
        const mode = manualIds.has(sample.id) ? "manual" : "assisted";
        if (mode === "manual") return { sampleId: sample.id, mode, prefillStatus: "manual" };
        try {
          const context = annotationContext(sample);
          const fields = selectApplicableFields(context);
          const values = simulatePrefill({ sample, context, fields });
          return {
            sampleId: sample.id,
            mode,
            prefillStatus: "ready",
            prefill: {
              model: SIMULATION_MODEL,
              modelVersion: SIMULATION_MODEL_VERSION,
              ontologyVersion: VISUAL_ONTOLOGY_VERSION,
              values: Array.isArray(values) ? values : simulatedValues(fields)
            }
          };
        } catch {
          return {
            sampleId: sample.id,
            mode,
            prefillStatus: "failed",
            technicalError: { code: "VISUAL_ANNOTATION_PREFILL_SIMULATION_FAILED" }
          };
        }
      });
      const batch = {
        id: id("visual_prefill_batch"),
        projectId: project.id,
        estimateId: estimate.id,
        mode: SIMULATION_MODE,
        model: SIMULATION_MODEL,
        modelVersion: SIMULATION_MODEL_VERSION,
        assignments,
        approvedBy: actor.id,
        approvedAt: now,
        createdAt: now
      };
      approved = publicEstimate(estimate);
      const audited = append({
        ...db,
        visualPrefillBatches: [batch, ...(db.visualPrefillBatches || [])],
        visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === project.id
          ? { ...item, activePrefillBatchId: batch.id, updatedAt: now }
          : item)
      }, {
        actorId: actor.id,
        action: "visual_annotation_prefill.approved",
        entityType: "visualAnnotationProject",
        entityId: project.id,
        metadata: { imageCount: estimate.imageCount, assistedCount: estimate.assistedCount, manualCount: estimate.manualCount },
        createdAt: now
      });
      return audited;
    });
    return approved;
  }

  async function annotationInputFor({ projectId, sampleId, actor } = {}) {
    const project = await authorizedProject(projectId, actor, ["annotator_a", "annotator_b"]);
    requirePreparedProject(project);
    const db = await read();
    const sample = (db.visualAnnotationSamples || []).find((item) => item.projectId === project.id && item.id === text(sampleId));
    if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual annotation sample was not found");
    const asset = (db.referenceAssets || []).find((item) => item.id === sample.referenceAssetId);
    if (!asset) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
    const batch = (db.visualPrefillBatches || []).find((item) => item.projectId === project.id
      && (!project.activePrefillBatchId || item.id === project.activePrefillBatchId));
    const assignment = batch?.assignments?.find((item) => item.sampleId === sample.id);
    const context = annotationContext(sample);
    const input = {
      imageUrl: `/api/stored-objects/reference-assets/${sample.referenceAssetId}`,
      context,
      applicableFields: selectApplicableFields(context),
      prefillValues: assignment?.prefillStatus === "ready" ? valuesMap(assignment.prefill.values) : null
    };
    if (assignment?.prefillStatus === "failed") input.technicalState = assignment.technicalError;
    return input;
  }

  return { estimatePrefill, approveSimulatedPrefill, annotationInputFor };
}

module.exports = { createVisualAnnotationPrefillService, fisherYates };
