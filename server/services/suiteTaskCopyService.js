const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { createObjectStorage } = require("../storage/objectStorage");
const { extensionForMimeType, taskSourceKey } = require("../storage/objectKeys");
const { storedAssetUrl } = require("../storage/storedObjectUrls");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { appendAuditLog } = require("./auditService");
const { findTaskForAccess, normalizeActor } = require("./workspaceAccessService");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function copyValue(value, fallback) {
  return value === undefined ? fallback : structuredClone(value);
}

function normalizeCopyInput(input) {
  const expectedUpdatedAt = text(input?.expectedUpdatedAt);
  const copyRequestId = text(input?.copyRequestId).toLowerCase();
  if (!expectedUpdatedAt) {
    throw createHttpError(400, "VALIDATION_ERROR", "expectedUpdatedAt is required");
  }
  if (!UUID_PATTERN.test(copyRequestId)) {
    throw createHttpError(400, "VALIDATION_ERROR", "copyRequestId must be a UUID string");
  }
  return {
    expectedUpdatedAt,
    copyRequestId,
    title: text(input?.title),
    productName: text(input?.productName)
  };
}

function copyConflict(message, details) {
  return createHttpError(409, "SUITE_TASK_COPY_CONFLICT", message, details);
}

function requireCopyableSource(db, sourceTaskId, actor) {
  const source = findTaskForAccess(db, sourceTaskId, actor, "read");
  if (source.ownerUserId !== actor.id && actor.role !== "admin") {
    throw createHttpError(403, "FORBIDDEN", "Administrator role is required to copy another user's task");
  }
  if (source.workflowType !== "suite") {
    throw copyConflict("Only suite tasks can be copied into this workspace");
  }
  return source;
}

function findExistingCopy(db, actorId, sourceTaskId, copyRequestId) {
  return (db.tasks || []).find((task) => (
    task.ownerUserId === actorId
    && task.copiedFromTaskId === sourceTaskId
    && task.copyRequestId === copyRequestId
  ));
}

function assetsForTask(db, taskId) {
  return (db.assets || []).filter((asset) => asset.taskId === taskId);
}

function projectCopiedTask(source, actor, taskId, normalized, now) {
  return {
    id: taskId,
    title: normalized.title || text(source.title),
    sku: text(source.sku),
    productName: normalized.productName || text(source.productName),
    platform: text(source.platform) || "TEMU",
    workflowType: "suite",
    imageTypes: copyValue(source.imageTypes, []),
    brief: copyValue(source.brief, {}),
    constraints: copyValue(source.constraints, []),
    ownerUserId: actor.id,
    createdBy: actor.id,
    assignedTo: "",
    ownershipState: "owned",
    status: "draft",
    submissionStatus: "preparing",
    clientSubmissionId: normalized.copyRequestId,
    copiedFromTaskId: source.id,
    copyRequestId: normalized.copyRequestId,
    createdAt: now,
    updatedAt: now
  };
}

function commonAssetFields(source, assetId, taskId, actorId, now) {
  return {
    id: assetId,
    taskId,
    type: source.type,
    fileName: source.fileName,
    mimeType: source.mimeType,
    size: source.size,
    sha256: source.sha256,
    width: source.width,
    height: source.height,
    sortOrder: source.sortOrder,
    createdBy: actorId,
    createdAt: now
  };
}

function projectExternalAsset(source, assetId, taskId, actorId, now) {
  return {
    ...commonAssetFields(source, assetId, taskId, actorId, now),
    storageType: "external",
    bucket: "",
    objectKey: "",
    url: source.url,
    thumbnailUrl: source.thumbnailUrl || source.url,
    metadata: {
      ...copyValue(source.metadata, {}),
      workspaceAssetSource: "external",
      copiedFromAssetId: source.id
    }
  };
}

async function removeCreatedObjects(objectStorage, keys) {
  await Promise.allSettled(keys.map((key) => objectStorage.deleteObject({ key })));
}

async function copySuiteTask(sourceTaskId, input, actorInput, dependencies = {}) {
  const actor = normalizeActor(actorInput);
  const normalized = normalizeCopyInput(input);
  const read = dependencies.readDatabase || readDatabase;
  const update = dependencies.updateDatabase || updateDatabase;
  const allocateId = dependencies.createId || createId;
  const currentTime = dependencies.now || (() => new Date().toISOString());
  const objectStorage = dependencies.objectStorage || createObjectStorage();

  const snapshot = await read();
  const source = requireCopyableSource(snapshot, text(sourceTaskId), actor);
  const existing = findExistingCopy(snapshot, actor.id, source.id, normalized.copyRequestId);
  if (existing) {
    return { task: existing, assets: assetsForTask(snapshot, existing.id), created: false };
  }
  if (source.updatedAt !== normalized.expectedUpdatedAt) {
    throw copyConflict("The source task changed before it could be copied", {
      sourceTaskId: source.id,
      expectedUpdatedAt: normalized.expectedUpdatedAt,
      actualUpdatedAt: source.updatedAt
    });
  }

  const now = currentTime();
  const copiedTask = projectCopiedTask(
    source,
    actor,
    allocateId("task"),
    normalized,
    now
  );
  const createdObjectKeys = [];
  const copiedAssets = [];

  try {
    for (const sourceAsset of assetsForTask(snapshot, source.id)) {
      const copiedAssetId = allocateId("asset");
      if (!text(sourceAsset.objectKey).startsWith("frame/")) {
        copiedAssets.push(projectExternalAsset(
          sourceAsset,
          copiedAssetId,
          copiedTask.id,
          actor.id,
          now
        ));
        continue;
      }

      const sourceObject = await objectStorage.getObject({ key: sourceAsset.objectKey });
      const contentType = text(sourceObject.contentType) || text(sourceAsset.mimeType);
      const destinationKey = taskSourceKey({
        taskId: copiedTask.id,
        assetId: copiedAssetId,
        extension: extensionForMimeType(contentType)
      });
      await objectStorage.putObject({
        key: destinationKey,
        body: sourceObject.body,
        contentType,
        metadata: { copiedFromTaskId: source.id, copiedFromAssetId: sourceAsset.id },
        ifAbsent: true
      });
      createdObjectKeys.push(destinationKey);
      const url = storedAssetUrl(copiedAssetId);
      copiedAssets.push({
        ...commonAssetFields(sourceAsset, copiedAssetId, copiedTask.id, actor.id, now),
        storageType: sourceAsset.storageType,
        bucket: sourceAsset.bucket,
        objectKey: destinationKey,
        url,
        thumbnailUrl: url,
        metadata: {
          ...copyValue(sourceAsset.metadata, {}),
          workspaceAssetSource: "task",
          copiedFromAssetId: sourceAsset.id
        }
      });
    }

    copiedTask.status = copiedAssets.length ? "asset_uploaded" : "draft";
    copiedTask.submissionAssetIds = copiedAssets.map((asset) => asset.id);
    let persistedTask = copiedTask;
    let persistedAssets = copiedAssets;
    let created = true;

    await update((db) => {
      const currentSource = requireCopyableSource(db, source.id, actor);
      const concurrentCopy = findExistingCopy(db, actor.id, source.id, normalized.copyRequestId);
      if (concurrentCopy) {
        persistedTask = concurrentCopy;
        persistedAssets = assetsForTask(db, concurrentCopy.id);
        created = false;
        return db;
      }
      if (currentSource.updatedAt !== normalized.expectedUpdatedAt) {
        throw copyConflict("The source task changed before it could be copied", {
          sourceTaskId: source.id,
          expectedUpdatedAt: normalized.expectedUpdatedAt,
          actualUpdatedAt: currentSource.updatedAt
        });
      }
      return appendAuditLog({
        ...db,
        tasks: [copiedTask, ...(db.tasks || [])],
        assets: [...copiedAssets, ...(db.assets || [])]
      }, {
        actorId: actor.id,
        action: "task.copied",
        entityType: "task",
        entityId: copiedTask.id,
        metadata: { sourceTaskId: source.id, copiedTaskId: copiedTask.id },
        createdAt: now
      });
    });

    if (!created) await removeCreatedObjects(objectStorage, createdObjectKeys);
    return { task: persistedTask, assets: persistedAssets, created };
  } catch (error) {
    await removeCreatedObjects(objectStorage, createdObjectKeys);
    throw error;
  }
}

module.exports = {
  copySuiteTask
};
