const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const multer = require("multer");
const { requireAuthAlways, requireRoleAlways } = require("../middleware/auth");
const { readDatabase } = require("../repositories/storageRepository");
const storedImageService = require("../services/storedImageService");
const { createVisualAnnotationAdjudicationService } = require("../services/visualAnnotationAdjudicationService");
const { createVisualAnnotationDraftService } = require("../services/visualAnnotationDraftService");
const { createVisualAnnotationImportService } = require("../services/visualAnnotationImportService");
const { createVisualAnnotationMetricsService } = require("../services/visualAnnotationMetricsService");
const { createVisualAnnotationPrefillService } = require("../services/visualAnnotationPrefillService");
const { createVisualAnnotationProjectService } = require("../services/visualAnnotationProjectService");
const { createObjectStorage } = require("../storage/objectStorage");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const projectService = createVisualAnnotationProjectService();
const importService = createVisualAnnotationImportService({ projectService });
const prefillService = createVisualAnnotationPrefillService({ projectService });
const draftService = createVisualAnnotationDraftService({ projectService, prefillService });
const adjudicationService = createVisualAnnotationAdjudicationService({ projectService });
const metricsService = createVisualAnnotationMetricsService({ projectService });
const localObjectStorage = String(process.env.OBJECT_STORAGE_DRIVER || "local").toLowerCase() === "local"
  ? createObjectStorage()
  : null;
const IMAGE_URL_TTL_SECONDS = 300;

const metadataUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(req, file, callback) {
    const extension = path.extname(file.originalname || "").toLowerCase();
    if (![".csv", ".xlsx"].includes(extension)) {
      callback(createHttpError(400, "VISUAL_ANNOTATION_METADATA_TYPE_INVALID", "Metadata must be CSV or XLSX"));
      return;
    }
    callback(null, true);
  }
}).single("metadata");

function receiveMetadata(req, res, next) {
  metadataUpload(req, res, (error) => {
    if (!error) {
      next();
      return;
    }
    if (error.status && error.code) {
      next(error);
      return;
    }
    next(createHttpError(400, "VISUAL_ANNOTATION_METADATA_FILE_INVALID", "Exactly one metadata file of at most 5 MB is required"));
  });
}

function route(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function localImageSignature(projectId, sampleId, expiresAt) {
  return crypto.createHmac("sha256", process.env.SESSION_SECRET || "")
    .update(`${projectId}\n${sampleId}\n${expiresAt}`)
    .digest("hex");
}

function signedLocalImageUrl(projectId, sampleId) {
  const expiresAt = Date.now() + IMAGE_URL_TTL_SECONDS * 1000;
  const signature = localImageSignature(projectId, sampleId, expiresAt);
  return `/api/visual-annotations/projects/${encodeURIComponent(projectId)}/samples/${encodeURIComponent(sampleId)}/image?expires=${expiresAt}&signature=${signature}`;
}

function requireValidLocalImageSignature(projectId, sampleId, query) {
  const expiresAt = Number(query?.expires);
  const signature = String(query?.signature || "");
  const now = Date.now();
  const expected = localImageSignature(projectId, sampleId, expiresAt);
  const actualBytes = Buffer.from(signature, "hex");
  const expectedBytes = Buffer.from(expected, "hex");
  if (!localObjectStorage || !Number.isSafeInteger(expiresAt) || expiresAt <= now
    || expiresAt > now + IMAGE_URL_TTL_SECONDS * 1000 || !/^[a-f0-9]{64}$/.test(signature)
    || actualBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(actualBytes, expectedBytes)) {
    throw createHttpError(403, "VISUAL_ANNOTATION_IMAGE_URL_INVALID", "The visual annotation image URL is invalid or expired");
  }
}

async function queueFor(projectId, actor) {
  const project = await projectService.getProjectInternal(projectId);
  const side = projectService.assertProjectRole(project, actor, ["annotator_a", "annotator_b"]);
  if (!["annotator_a", "annotator_b"].includes(side)) {
    throw createHttpError(403, "VISUAL_ANNOTATION_PROJECT_FORBIDDEN", "Project access is not allowed");
  }
  const db = await readDatabase();
  const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === project.id);
  const batch = (db.visualPrefillBatches || []).find((item) => item.projectId === project.id);
  if (!batch || samples.some((sample) => !batch.assignments?.some((assignment) => assignment.sampleId === sample.id))) {
    throw createHttpError(409, "VISUAL_ANNOTATION_SAMPLE_UNASSIGNED", "Visual annotation sample assignment is not ready");
  }
  return samples.map((sample) => {
    const draft = (db.visualAnnotationDrafts || [])
      .filter((item) => item.projectId === project.id && item.sampleId === sample.id && item.annotationSide === side)
      .sort((left, right) => right.version - left.version)[0];
    return {
      id: sample.id,
      sampleId: sample.sampleId,
      status: draft?.status || "not_started",
      version: draft?.version || null,
      revision: draft?.revision ?? null
    };
  });
}

router.use(requireAuthAlways);

router.post("/projects", requireRoleAlways("admin"), route(async (req, res) => {
  const created = await projectService.createProject(req.body, req.currentUser);
  const project = await projectService.getProject(created.id, req.currentUser);
  sendSuccess(res, { project }, 201);
}));

router.get("/projects", route(async (req, res) => {
  sendSuccess(res, { projects: await projectService.listProjects(req.currentUser) });
}));

router.get("/projects/:projectId", route(async (req, res) => {
  const project = await projectService.getProject(req.params.projectId, req.currentUser);
  sendSuccess(res, { project });
}));

router.get("/projects/:projectId/metrics", route(async (req, res) => {
  const metrics = await metricsService.getProjectMetrics(req.params.projectId, req.currentUser);
  sendSuccess(res, { metrics });
}));

router.post("/projects/:projectId/import-preview", requireRoleAlways("admin"), receiveMetadata, route(async (req, res) => {
  const rows = await importService.previewImport({
    projectId: req.params.projectId,
    metadataFile: req.file,
    actor: req.currentUser
  });
  sendSuccess(res, { rows });
}));

router.post("/projects/:projectId/samples/activate", requireRoleAlways("admin"), route(async (req, res) => {
  const activated = await importService.activateSamples({
    projectId: req.params.projectId,
    rows: req.body?.rows,
    actor: req.currentUser
  });
  sendSuccess(res, {
    sampleCount: activated.samples.length,
    preparedManifestDigest: activated.preparedManifestDigest
  });
}));

router.post("/projects/:projectId/prefill/estimate", requireRoleAlways("admin"), route(async (req, res) => {
  const estimate = await prefillService.estimatePrefill(
    req.params.projectId,
    req.currentUser,
    { mode: req.body?.mode }
  );
  sendSuccess(res, { estimate });
}));

router.post("/projects/:projectId/prefill/approve", requireRoleAlways("admin"), route(async (req, res) => {
  const estimate = await prefillService.approveSimulatedPrefill({
    projectId: req.params.projectId,
    estimateId: req.body?.estimateId,
    actor: req.currentUser
  });
  sendSuccess(res, { estimate });
}));

router.get("/projects/:projectId/queue", route(async (req, res) => {
  sendSuccess(res, { samples: await queueFor(req.params.projectId, req.currentUser) });
}));

router.get("/projects/:projectId/submissions/current", requireRoleAlways("admin"), route(async (req, res) => {
  const submissions = await draftService.listCurrentSubmissions({ projectId: req.params.projectId }, req.currentUser);
  sendSuccess(res, { submissions });
}));

router.get("/projects/:projectId/samples/:sampleId/image", route(async (req, res) => {
  const { objectKey } = await importService.resolveSampleObject({
    projectId: req.params.projectId,
    sampleId: req.params.sampleId,
    actor: req.currentUser
  });
  const isSignedLocalRead = req.query?.expires !== undefined || req.query?.signature !== undefined;
  if (isSignedLocalRead) {
    requireValidLocalImageSignature(req.params.projectId, req.params.sampleId, req.query);
    const object = await localObjectStorage.getObject({ key: objectKey });
    res.set("Cache-Control", "private, no-store");
    res.type(object.contentType).send(object.body);
    return;
  }
  const signedObjectUrl = await storedImageService.createSignedReadUrl({
    objectKey,
    expiresSeconds: IMAGE_URL_TTL_SECONDS
  });
  res.set("Cache-Control", "private, no-store");
  res.redirect(302, localObjectStorage
    ? signedLocalImageUrl(req.params.projectId, req.params.sampleId)
    : signedObjectUrl);
}));

router.get("/projects/:projectId/samples/:sampleId", route(async (req, res) => {
  const input = {
    projectId: req.params.projectId,
    sampleId: req.params.sampleId
  };
  const [draft, annotationInput] = await Promise.all([
    draftService.getDraft(input, req.currentUser),
    prefillService.annotationInputFor({ ...input, actor: req.currentUser })
  ]);
  sendSuccess(res, {
    sample: { id: req.params.sampleId, sampleId: draft.sourceSampleId },
    annotationInput: {
      ...annotationInput,
      imageUrl: `/api/visual-annotations/projects/${req.params.projectId}/samples/${req.params.sampleId}/image`
    },
    draft
  });
}));

router.patch("/projects/:projectId/samples/:sampleId/draft", route(async (req, res) => {
  const draft = await draftService.saveDraft({
    projectId: req.params.projectId,
    sampleId: req.params.sampleId,
    expectedRevision: req.body?.expectedRevision,
    openDescription: req.body?.openDescription,
    values: req.body?.values,
    confirmedFieldIds: req.body?.confirmedFieldIds
  }, req.currentUser);
  sendSuccess(res, { draft });
}));

router.post("/projects/:projectId/samples/:sampleId/submit", route(async (req, res) => {
  let submission;
  try {
    submission = await draftService.submitDraft({
      projectId: req.params.projectId,
      sampleId: req.params.sampleId,
      expectedRevision: req.body?.expectedRevision
    }, req.currentUser);
  } catch (error) {
    await metricsService.recordSubmissionBlock({
      projectId: req.params.projectId,
      sampleId: req.params.sampleId,
      reason: error.code || "VISUAL_ANNOTATION_SUBMISSION_BLOCKED"
    }, req.currentUser).catch(() => undefined);
    throw error;
  }
  try {
    await adjudicationService.finalizeAnnotatorBatch({ projectId: req.params.projectId }, req.currentUser);
  } catch (error) {
    if (error.code !== "VISUAL_ANNOTATION_BATCH_INCOMPLETE") throw error;
  }
  sendSuccess(res, { submission });
}));

router.post("/projects/:projectId/samples/:sampleId/return", requireRoleAlways("admin"), route(async (req, res) => {
  const draft = await draftService.returnSubmission({
    projectId: req.params.projectId,
    sampleId: req.params.sampleId,
    submissionId: req.body?.submissionId,
    reason: req.body?.reason
  }, req.currentUser);
  sendSuccess(res, { draft });
}));

router.get("/projects/:projectId/adjudications", route(async (req, res) => {
  const adjudications = await adjudicationService.getAdjudicationQueue({
    projectId: req.params.projectId
  }, req.currentUser);
  sendSuccess(res, { adjudications });
}));

router.patch("/projects/:projectId/adjudications/:adjudicationId", route(async (req, res) => {
  const adjudication = await adjudicationService.saveResolution({
    projectId: req.params.projectId,
    adjudicationId: req.params.adjudicationId,
    expectedRevision: req.body?.expectedRevision,
    selection: req.body?.selection,
    canonicalValue: req.body?.canonicalValue,
    leftAnnotationDigest: req.body?.leftAnnotationDigest,
    rightAnnotationDigest: req.body?.rightAnnotationDigest
  }, req.currentUser);
  sendSuccess(res, { adjudication });
}));

router.post("/projects/:projectId/resolve", route(async (req, res) => {
  const resolvedAnnotation = await adjudicationService.finalizeResolvedBatch({
    projectId: req.params.projectId
  }, req.currentUser);
  sendSuccess(res, { resolvedAnnotation });
}));

module.exports = router;
