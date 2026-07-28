const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { normalizeAssetInput } = require("./assetService");
const { buildPromptSuiteTaskView } = require("./promptSuiteTaskView");

const WORKFLOW_TYPES = new Set(["suite", "single", "precision"]);
const PRODUCT_IMAGE_ASSET_TYPES = {
  primary: "product_white_bg",
  angle: "product_angle",
  detail: "product_angle"
};

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringArray(value) {
  return Array.isArray(value)
    ? value.map(normalizeString).filter(Boolean)
    : [];
}

function productCardSelectionStale() {
  return createHttpError(409, "PRODUCT_CARD_SELECTION_STALE", "Reviewed product card selection has changed");
}

function versionMap(items) {
  return new Map((Array.isArray(items) ? items : []).map((item) => [
    normalizeString(item?.id),
    normalizeString(item?.updatedAt)
  ]));
}

function versionIdsMatch(ids, versions) {
  return versions.size === ids.length && ids.every((id) => versions.has(id));
}

function normalizeBrief(value) {
  const brief = value && typeof value === "object" ? value : {};

  return {
    sellingPoints: normalizeString(brief.sellingPoints),
    targetAudience: normalizeString(brief.targetAudience),
    visualStyle: normalizeString(brief.visualStyle),
    layoutRequirement: ["none", "reference", "exact"].includes(brief.layoutRequirement)
      ? brief.layoutRequirement
      : "none",
    productAngle: normalizeString(brief.productAngle),
    copyPlacement: normalizeString(brief.copyPlacement),
    modelProfile: normalizeString(brief.modelProfile),
    outputSize: normalizeString(brief.outputSize),
    deliveryDeadline: normalizeString(brief.deliveryDeadline),
    promptText: normalizeString(brief.promptText),
    notes: normalizeString(brief.notes),
    productCardSource: brief.productCardSource && typeof brief.productCardSource === "object"
      ? {
          productCardId: normalizeString(brief.productCardSource.productCardId),
          productSkuIds: normalizeStringArray(brief.productCardSource.productSkuIds),
          productImageIds: normalizeStringArray(brief.productCardSource.productImageIds)
        }
      : null,
    productFacts: brief.productFacts && typeof brief.productFacts === "object" ? brief.productFacts : null,
    promptSource: ["manual", "ai"].includes(normalizeString(brief.promptSource)) ? normalizeString(brief.promptSource) : "manual",
    promptReviewed: brief.promptReviewed === true
  };
}

function normalizeTaskInput(input) {
  const productName = normalizeString(input?.productName);
  const title = normalizeString(input?.title) || productName;
  const workflowType = normalizeString(input?.workflowType) || "single";

  if (!title) {
    throw createHttpError(400, "VALIDATION_ERROR", "title or productName is required");
  }

  if (!WORKFLOW_TYPES.has(workflowType)) {
    throw createHttpError(400, "VALIDATION_ERROR", "workflowType must be suite, single, or precision");
  }

  return {
    title,
    sku: normalizeString(input?.sku),
    productName: productName || title,
    platform: "TEMU",
    workflowType,
    imageTypes: normalizeStringArray(input?.imageTypes),
    brief: normalizeBrief(input?.brief),
    constraints: normalizeStringArray(input?.constraints),
    createdBy: normalizeString(input?.createdBy) || "local-user",
    assignedTo: normalizeString(input?.assignedTo)
  };
}

async function createTask(input) {
  const normalizedInput = normalizeTaskInput(input);
  const now = new Date().toISOString();
  const task = {
    id: createId("task"),
    ...normalizedInput,
    status: "draft",
    createdAt: now,
    updatedAt: now
  };

  await updateDatabase((db) => appendAuditLog({
    ...db,
    tasks: [task, ...db.tasks]
  }, {
    actorId: task.createdBy,
    action: "task.created",
    entityType: "task",
    entityId: task.id,
    metadata: {
      workflowType: task.workflowType,
      productName: task.productName
    },
    createdAt: now
  }));

  return task;
}

async function createTaskFromProductCard(input, actorId) {
  const normalizedInput = normalizeTaskInput({
    ...(input?.task || {}),
    createdBy: actorId || input?.task?.createdBy
  });
  const source = normalizedInput.brief.productCardSource;
  if (!source?.productCardId) {
    throw createHttpError(400, "VALIDATION_ERROR", "task.brief.productCardSource is required");
  }

  let createdTask;
  let createdAssets = [];
  await updateDatabase((db) => {
    const expectedCard = input?.expectedSelection?.card || {};
    const expectedSkusById = versionMap(input?.expectedSelection?.skus);
    const expectedImagesById = versionMap(input?.expectedSelection?.images);
    const card = (db.productCards || []).find((item) => item.id === source.productCardId);
    if (!card || card.status !== "active"
      || normalizeString(expectedCard.id) !== card.id
      || normalizeString(expectedCard.updatedAt) !== card.updatedAt
      || !versionIdsMatch(source.productSkuIds, expectedSkusById)
      || !versionIdsMatch(source.productImageIds, expectedImagesById)) {
      throw productCardSelectionStale();
    }
    const skusById = new Map((db.productSkus || []).map((sku) => [sku.id, sku]));
    const selectedSkuIds = new Set(source.productSkuIds);
    source.productSkuIds.forEach((id) => {
      const sku = skusById.get(id);
      if (!sku || sku.status !== "active" || sku.productCardId !== card.id
        || expectedSkusById.get(id) !== sku.updatedAt) {
        throw productCardSelectionStale();
      }
    });
    const imagesById = new Map((db.productImages || []).map((image) => [image.id, image]));
    const images = source.productImageIds.map((id) => {
      const image = imagesById.get(id);
      if (!image || image.status !== "active" || image.productCardId !== card.id
        || (image.productSkuId && !selectedSkuIds.has(image.productSkuId))
        || expectedImagesById.get(id) !== image.updatedAt) {
        throw productCardSelectionStale();
      }
      return image;
    });
    const normalizedAssets = images.map((image, index) => normalizeAssetInput({
      type: PRODUCT_IMAGE_ASSET_TYPES[image.role],
      storageType: image.storageType || "local",
      fileName: image.fileName,
      mimeType: image.mimeType,
      size: image.size,
      url: image.url,
      thumbnailUrl: image.thumbnailUrl,
      sortOrder: index,
      metadata: {
        productCardId: source.productCardId,
        productSkuId: image.productSkuId || null,
        productImageId: image.id,
        productImageRole: image.role
      }
    }));
    const now = new Date().toISOString();
    createdTask = {
      id: createId("task"),
      ...normalizedInput,
      status: images.length ? "asset_uploaded" : "draft",
      createdAt: now,
      updatedAt: now
    };
    createdAssets = normalizedAssets.map((asset) => ({
      id: createId("asset"),
      taskId: createdTask.id,
      ...asset,
      createdBy: normalizedInput.createdBy,
      createdAt: now
    }));
    let next = appendAuditLog({
      ...db,
      tasks: [createdTask, ...db.tasks],
      assets: [...createdAssets, ...db.assets]
    }, {
      actorId: createdTask.createdBy,
      action: "task.created",
      entityType: "task",
      entityId: createdTask.id,
      metadata: { workflowType: createdTask.workflowType, productName: createdTask.productName },
      createdAt: now
    });
    createdAssets.forEach((asset) => {
      next = appendAuditLog(next, {
        actorId: asset.createdBy,
        action: "asset.created",
        entityType: "asset",
        entityId: asset.id,
        metadata: {
          taskId: createdTask.id,
          type: asset.type,
          storageType: asset.storageType,
          productCardId: source.productCardId,
          productImageId: asset.metadata.productImageId
        },
        createdAt: now
      });
    });
    return next;
  });
  return { task: createdTask, assets: createdAssets };
}

async function listTasks(filters = {}) {
  const db = await readDatabase();
  const status = normalizeString(filters.status);
  const workflowType = normalizeString(filters.workflowType);
  const limit = Math.min(Number(filters.limit) || 50, 100);

  return db.tasks
    .filter((task) => !status || task.status === status)
    .filter((task) => !workflowType || task.workflowType === workflowType)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit)
    .map((task) => ({
      ...task,
      latestJob: db.generationJobs
        .filter((job) => job.taskId === task.id)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
    }));
}

async function getTaskDetail(id) {
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === id);

  if (!task) {
    throw createHttpError(404, "NOT_FOUND", "Task was not found");
  }

  const jobs = db.generationJobs
    .filter((job) => job.taskId === id)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((job) => ({
      ...job,
      slots: Array.isArray(job.slots)
        ? [...job.slots].sort((a, b) => a.index - b.index)
        : []
    }));
  const versions = db.generatedVersions
    .filter((version) => version.taskId === id)
    .sort((a, b) => (
      Number(a.candidateIndex || 0) - Number(b.candidateIndex || 0)
      || Number(a.versionNumber || 0) - Number(b.versionNumber || 0)
    ));
  const promptItems = db.promptOptimizationItems.filter((item) => item.taskId === id);

  return {
    task,
    assets: db.assets.filter((asset) => asset.taskId === id),
    jobs,
    versions,
    promptSuite: buildPromptSuiteTaskView({ jobs, items: promptItems, versions })
  };
}

async function getTaskById(id) {
  const db = await readDatabase();
  return db.tasks.find((task) => task.id === id) || null;
}

module.exports = {
  createTask,
  createTaskFromProductCard,
  getTaskById,
  getTaskDetail,
  listTasks
};
