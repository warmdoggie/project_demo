const fs = require("fs/promises");
const path = require("path");
const { readDatabase, updateDatabase, claimImageProcessingJob } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { uploadsDir } = require("../config/storagePaths");

const SUPPORTED_SOURCE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ACTIVE_STATUSES = new Set(["queued", "processing"]);

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function findSource(db, sourceId) {
  const asset = db.assets.find((item) => item.id === sourceId);
  if (asset) return { source: asset, collection: "assets" };
  const referenceAsset = db.referenceAssets.find((item) => item.id === sourceId);
  if (referenceAsset) return { source: referenceAsset, collection: "referenceAssets" };
  throw createHttpError(404, "NOT_FOUND", "Source asset was not found");
}

function validateSource(source) {
  if (!SUPPORTED_SOURCE_MIME_TYPES.has(normalizeString(source.mimeType).toLowerCase())) {
    throw createHttpError(400, "VALIDATION_ERROR", "Source asset must be a PNG, JPEG, or WebP image");
  }
  if (!normalizeString(source.url)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Source asset URL is required");
  }
}

function sourceSnapshot(db, source, collection, actorId, now) {
  if (source.type === "source_original" && source.metadata?.immutableSnapshot) return source;
  const existing = db.assets.find((asset) => (
    asset.type === "source_original"
    && asset.metadata?.sourceCollection === collection
    && asset.metadata?.sourceRecordId === source.id
  ));
  if (existing) return existing;
  return {
    id: createId("asset"),
    taskId: source.taskId || null,
    type: "source_original",
    fileName: source.fileName,
    mimeType: source.mimeType,
    size: Number(source.size) || 0,
    url: source.url,
    thumbnailUrl: source.thumbnailUrl || source.url,
    storageType: source.storageType || "local",
    metadata: {
      sourceCollection: collection,
      sourceRecordId: source.id,
      immutableSnapshot: true
    },
    createdBy: actorId,
    createdAt: now
  };
}

async function createJob(sourceId, input = {}) {
  const normalizedSourceId = normalizeString(sourceId);
  const actorId = normalizeString(input.actorId) || "system";
  const idempotencyKey = normalizeString(input.idempotencyKey);
  const modelName = normalizeString(input.modelName) || "u2net";
  let created;

  await updateDatabase((db) => {
    const { source, collection } = findSource(db, normalizedSourceId);
    validateSource(source);
    const existing = db.imageProcessingJobs.find((job) => (
      job.requestedSourceAssetId === normalizedSourceId
      && (
        (idempotencyKey && job.idempotencyKey === idempotencyKey)
        || (!idempotencyKey && ACTIVE_STATUSES.has(job.status))
      )
    ));
    if (existing) {
      created = existing;
      return db;
    }

    const now = new Date().toISOString();
    const snapshot = sourceSnapshot(db, source, collection, actorId, now);
    const snapshotExists = db.assets.some((asset) => asset.id === snapshot.id);
    const version = db.imageProcessingJobs
      .filter((job) => job.requestedSourceAssetId === normalizedSourceId)
      .reduce((highest, job) => Math.max(highest, Number(job.version) || 0), 0) + 1;
    created = {
      id: createId("image_job"),
      requestedSourceAssetId: normalizedSourceId,
      sourceAssetId: snapshot.id,
      operation: "product_standardization",
      status: "queued",
      version,
      modelName,
      modelVersion: null,
      outputAssetIds: [],
      riskFlags: [],
      errorCode: null,
      errorMessage: null,
      idempotencyKey: idempotencyKey || null,
      createdBy: actorId,
      confirmedBy: null,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      confirmedAt: null,
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      assets: snapshotExists ? db.assets : [snapshot, ...db.assets],
      imageProcessingJobs: [created, ...db.imageProcessingJobs]
    }, {
      actorId,
      action: "image_processing.created",
      entityType: "imageProcessingJob",
      entityId: created.id,
      metadata: { sourceAssetId: snapshot.id, version, modelName },
      createdAt: now
    });
  });

  return created;
}

async function getJob(jobId) {
  const db = await readDatabase();
  const job = db.imageProcessingJobs.find((item) => item.id === normalizeString(jobId));
  if (!job) throw createHttpError(404, "NOT_FOUND", "Image processing job was not found");
  return {
    job,
    sourceAsset: db.assets.find((asset) => asset.id === job.sourceAssetId) || null,
    outputAssets: db.assets.filter((asset) => job.outputAssetIds.includes(asset.id))
  };
}

async function claimJob(jobId, workerId, leaseMs) {
  const now = new Date();
  return claimImageProcessingJob(normalizeString(jobId), {
    workerId: normalizeString(workerId) || "image-worker",
    now: now.toISOString(),
    leaseExpiresAt: new Date(now.getTime() + Math.max(1, Number(leaseMs) || 1)).toISOString()
  });
}

async function updateJob(jobId, allowedStatuses, updater, audit) {
  let updated;
  await updateDatabase((db) => {
    const job = db.imageProcessingJobs.find((item) => item.id === normalizeString(jobId));
    if (!job) throw createHttpError(404, "NOT_FOUND", "Image processing job was not found");
    if (!allowedStatuses.has(job.status)) {
      throw createHttpError(409, "IMAGE_PROCESSING_STATE_CONFLICT", `Cannot update job from ${job.status}`);
    }
    const now = new Date().toISOString();
    updated = updater(job, now);
    const next = {
      ...db,
      imageProcessingJobs: db.imageProcessingJobs.map((item) => item.id === job.id ? updated : item)
    };
    return audit ? appendAuditLog(next, audit(updated, now)) : next;
  });
  return updated;
}

async function markAwaitingConfirmation(jobId, result = {}) {
  const outputAssetIds = Array.isArray(result.outputAssetIds) ? result.outputAssetIds.filter(Boolean) : [];
  if (outputAssetIds.length !== 3) {
    throw createHttpError(400, "VALIDATION_ERROR", "A complete standardization result requires three output assets");
  }
  return updateJob(jobId, new Set(["processing"]), (job, now) => ({
    ...job,
    status: "awaiting_confirmation",
    outputAssetIds,
    riskFlags: Array.isArray(result.riskFlags) ? [...new Set(result.riskFlags.filter(Boolean))] : [],
    modelName: normalizeString(result.modelName) || job.modelName,
    modelVersion: normalizeString(result.modelVersion) || job.modelVersion,
    workerId: null,
    leaseExpiresAt: null,
    completedAt: now,
    updatedAt: now
  }), (job, now) => ({
    actorId: "system",
    action: "image_processing.awaiting_confirmation",
    entityType: "imageProcessingJob",
    entityId: job.id,
    metadata: { outputAssetIds: job.outputAssetIds, riskFlags: job.riskFlags },
    createdAt: now
  }));
}

async function markFailed(jobId, failure = {}) {
  return updateJob(jobId, new Set(["queued", "processing"]), (job, now) => ({
    ...job,
    status: "failed",
    errorCode: normalizeString(failure.errorCode) || "IMAGE_PROCESSING_FAILED",
    errorMessage: normalizeString(failure.errorMessage) || "Image processing failed",
    workerId: null,
    leaseExpiresAt: null,
    completedAt: now,
    updatedAt: now
  }), (job, now) => ({
    actorId: "system",
    action: "image_processing.failed",
    entityType: "imageProcessingJob",
    entityId: job.id,
    metadata: { errorCode: job.errorCode },
    createdAt: now
  }));
}

async function persistResult(jobId, result = {}) {
  const detail = await getJob(jobId);
  if (detail.job.status !== "processing") {
    throw createHttpError(409, "IMAGE_PROCESSING_STATE_CONFLICT", `Cannot persist result from ${detail.job.status}`);
  }
  const artifactRoles = {
    "cutout.png": "product_cutout_rgba",
    "mask.png": "product_mask",
    "white.png": "product_standard_white"
  };
  for (const artifactName of Object.keys(artifactRoles)) {
    if (!Buffer.isBuffer(result.files?.[artifactName])) {
      throw createHttpError(400, "VALIDATION_ERROR", `Missing ${artifactName} result`);
    }
  }

  await fs.mkdir(uploadsDir, { recursive: true });
  const now = new Date().toISOString();
  const assets = Object.entries(artifactRoles).map(([artifactName, type]) => {
    const id = createId("asset");
    const safeJobId = detail.job.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    const fileName = `standardized_${safeJobId}_${detail.job.version}_${id}_${type}.png`;
    return {
      id,
      taskId: detail.sourceAsset?.taskId || null,
      type,
      fileName,
      mimeType: "image/png",
      size: result.files[artifactName].length,
      url: `/uploads/${fileName}`,
      thumbnailUrl: `/uploads/${fileName}`,
      storageType: "local",
      metadata: {
        sourceAssetId: detail.job.sourceAssetId,
        imageProcessingJobId: detail.job.id,
        standardizationVersion: detail.job.version,
        sha256: result.metadata.sha256[artifactName],
        width: result.metadata.width,
        height: result.metadata.height
      },
      createdBy: detail.job.createdBy,
      createdAt: now,
      artifactName,
      buffer: result.files[artifactName]
    };
  });
  const writtenPaths = [];

  try {
    for (const asset of assets) {
      const finalPath = path.join(uploadsDir, asset.fileName);
      const temporaryPath = `${finalPath}.${process.pid}.tmp`;
      await fs.writeFile(temporaryPath, asset.buffer, { flag: "wx" });
      await fs.rename(temporaryPath, finalPath);
      writtenPaths.push(finalPath);
    }

    let persistedJob;
    await updateDatabase((db) => {
      const current = db.imageProcessingJobs.find((job) => job.id === detail.job.id);
      if (!current || current.status !== "processing") {
        throw createHttpError(409, "IMAGE_PROCESSING_STATE_CONFLICT", "Image processing job is no longer processing");
      }
      const publicAssets = assets.map(({ artifactName, buffer, ...asset }) => asset);
      persistedJob = {
        ...current,
        status: "awaiting_confirmation",
        outputAssetIds: publicAssets.map((asset) => asset.id),
        riskFlags: Array.isArray(result.metadata.riskFlags) ? [...new Set(result.metadata.riskFlags)] : [],
        modelName: normalizeString(result.metadata.modelName) || current.modelName,
        modelVersion: normalizeString(result.metadata.modelVersion) || current.modelVersion,
        workerId: null,
        leaseExpiresAt: null,
        completedAt: now,
        updatedAt: now
      };
      return appendAuditLog({
        ...db,
        assets: [...publicAssets, ...db.assets],
        imageProcessingJobs: db.imageProcessingJobs.map((job) => job.id === current.id ? persistedJob : job)
      }, {
        actorId: "system",
        action: "image_processing.awaiting_confirmation",
        entityType: "imageProcessingJob",
        entityId: current.id,
        metadata: { outputAssetIds: persistedJob.outputAssetIds, riskFlags: persistedJob.riskFlags },
        createdAt: now
      });
    });
    return {
      job: persistedJob,
      assets: assets.map(({ artifactName, buffer, ...asset }) => asset)
    };
  } catch (error) {
    await Promise.all(writtenPaths.map((filePath) => fs.unlink(filePath).catch(() => undefined)));
    throw error;
  }
}

async function confirmJob(jobId, actorId) {
  const detail = await getJob(jobId);
  if (detail.job.status === "confirmed") return detail.job;
  return updateJob(jobId, new Set(["awaiting_confirmation"]), (job, now) => ({
    ...job,
    status: "confirmed",
    confirmedBy: normalizeString(actorId) || "system",
    confirmedAt: now,
    updatedAt: now
  }), (job, now) => ({
    actorId: job.confirmedBy,
    action: "image_processing.confirmed",
    entityType: "imageProcessingJob",
    entityId: job.id,
    metadata: { version: job.version },
    createdAt: now
  }));
}

async function recoverStaleJobs(nowInput = new Date().toISOString()) {
  const recoveredIds = [];
  await updateDatabase((db) => {
    let next = {
      ...db,
      imageProcessingJobs: db.imageProcessingJobs.map((job) => {
        if (
          job.status !== "processing"
          || !job.leaseExpiresAt
          || String(job.leaseExpiresAt) > String(nowInput)
        ) return job;
        recoveredIds.push(job.id);
        return {
          ...job,
          status: "queued",
          workerId: null,
          leaseExpiresAt: null,
          updatedAt: nowInput
        };
      })
    };
    for (const jobId of recoveredIds) {
      next = appendAuditLog(next, {
        actorId: "system",
        action: "image_processing.recovered",
        entityType: "imageProcessingJob",
        entityId: jobId,
        metadata: {},
        createdAt: nowInput
      });
    }
    return next;
  });
  return recoveredIds;
}

async function listQueuedJobs() {
  const db = await readDatabase();
  return db.imageProcessingJobs.filter((job) => job.status === "queued");
}

module.exports = {
  claimJob,
  confirmJob,
  createJob,
  getJob,
  listQueuedJobs,
  markAwaitingConfirmation,
  markFailed,
  persistResult,
  recoverStaleJobs
};
