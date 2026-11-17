const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {
  getTaskWorkspaceSummaryVersion,
  readDatabase,
  readTaskListDatabase,
  readTaskWorkspaceSummaryDatabase,
  updateDatabase
} = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { normalizeAssetInput } = require("./assetService");
const { buildPromptSuiteTaskView } = require("./promptSuiteTaskView");
const { uploadsDir } = require("../config/storagePaths");
const { isFidelityVerificationEnabled } = require("../config/fidelityVerificationPolicy");
const { projectTaskWorkspaceSummary } = require("./taskWorkspaceSummary");
const { stableValue } = require("./promptExecutionPackage");
const { summarizeSlots } = require("./generationState");
const { getIdentityPlanningLeaseMs, getPromptExecutionLeaseMs } = require("./promptExecutionLease");
const { createObjectStorage } = require("../storage/objectStorage");
const defaultGenerationRunner = require("./generationRunner");
const productImageObjectStorage = createObjectStorage();
const {
  filterTasksForRead,
  findTaskForAccess,
  normalizeActor,
  ownerSummary
} = require("./workspaceAccessService");

const WORKFLOW_TYPES = new Set(["suite", "single", "single_conversation", "precision", "sku_image"]);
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

function normalizeClientSubmissionId(value) {
  const clientSubmissionId = normalizeString(value);
  if (!clientSubmissionId) return "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientSubmissionId)) {
    throw createHttpError(400, "VALIDATION_ERROR", "clientSubmissionId must be a UUID string");
  }
  return clientSubmissionId.toLowerCase();
}

function productCardSelectionStale() {
  return createHttpError(409, "PRODUCT_CARD_SELECTION_STALE", "Reviewed product card selection has changed");
}

function productImageUnavailable(image) {
  return createHttpError(409, "PRODUCT_IMAGE_UNAVAILABLE", "商品原图已失效，请在商品卡中重新上传后再生成", {
    productImageId: image?.id || null
  });
}

async function requireProductImageAvailable(image) {
  const objectKey = normalizeString(image?.objectKey);
  if (objectKey) {
    if (!objectKey.startsWith(`frame/product-images/${normalizeString(image?.id)}/`)
      || !(await productImageObjectStorage.exists({ key: objectKey }).catch(() => false))) {
      throw productImageUnavailable(image);
    }
    return;
  }
  if ((normalizeString(image?.storageType) || "local") !== "local") {
    throw productImageUnavailable(image);
  }
  const url = normalizeString(image?.url);
  if (!url.startsWith("/uploads/")) throw productImageUnavailable(image);
  let fileName;
  try {
    fileName = decodeURIComponent(url.slice("/uploads/".length));
  } catch {
    throw productImageUnavailable(image);
  }
  if (!fileName || fileName !== path.basename(fileName) || /[\\/]/.test(fileName)) {
    throw productImageUnavailable(image);
  }
  const candidate = path.resolve(uploadsDir, fileName);
  if (path.dirname(candidate) !== path.resolve(uploadsDir)) throw productImageUnavailable(image);
  let handle;
  try {
    handle = await fs.open(candidate, "r");
    const stat = await handle.stat();
    if (!stat.isFile()) throw productImageUnavailable(image);
  } catch (error) {
    if (error.code === "PRODUCT_IMAGE_UNAVAILABLE") throw error;
    throw productImageUnavailable(image);
  } finally {
    await handle?.close().catch(() => undefined);
  }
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
    throw createHttpError(400, "VALIDATION_ERROR", "workflowType must be suite, single, single_conversation, precision, or sku_image");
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
    assignedTo: normalizeString(input?.assignedTo),
    clientSubmissionId: normalizeClientSubmissionId(input?.clientSubmissionId)
  };
}

function taskSubmissionFingerprint(input) {
  const fingerprintInput = {
    title: input.title,
    sku: input.sku,
    productName: input.productName,
    platform: input.platform,
    workflowType: input.workflowType,
    imageTypes: input.imageTypes,
    brief: input.brief,
    constraints: input.constraints
  };
  return crypto.createHash("sha256")
    .update(JSON.stringify(stableValue(fingerprintInput)))
    .digest("hex");
}

function submissionIdempotencyConflict() {
  return createHttpError(409, "SUBMISSION_IDEMPOTENCY_CONFLICT", "Submission ID was already used with different task content");
}

async function createTask(input, actorInput) {
  const actor = normalizeActor(actorInput);
  const normalizedInput = normalizeTaskInput({ ...input, createdBy: actor.id });
  if (normalizedInput.brief.productCardSource) {
    throw createHttpError(400, "VALIDATION_ERROR", "Use the atomic product-card task endpoint for sourced tasks");
  }
  const submissionFingerprint = taskSubmissionFingerprint(normalizedInput);
  let createdTask;
  await updateDatabase((db) => {
    const existing = normalizedInput.clientSubmissionId && db.tasks.find((task) => (
      task.ownerUserId === actor.id && task.clientSubmissionId === normalizedInput.clientSubmissionId
    ));
    if (existing) {
      if (existing.submissionFingerprint !== submissionFingerprint) throw submissionIdempotencyConflict();
      createdTask = existing;
      return db;
    }
    const now = new Date().toISOString();
    createdTask = {
      id: createId("task"),
      ...normalizedInput,
      ownerUserId: actor.id,
      ownershipState: "owned",
      status: "draft",
      submissionStatus: "preparing",
      submissionFingerprint,
      createdAt: now,
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      tasks: [createdTask, ...db.tasks]
    }, {
      actorId: createdTask.createdBy,
      action: "task.created",
      entityType: "task",
      entityId: createdTask.id,
      metadata: {
        workflowType: createdTask.workflowType,
        productName: createdTask.productName
      },
      createdAt: now
    });
  });
  return createdTask;
}

async function createTaskFromProductCard(input, actorInput) {
  const actor = normalizeActor(actorInput);
  const normalizedInput = normalizeTaskInput({
    ...(input?.task || {}),
    createdBy: actor.id
  });
  const source = normalizedInput.brief.productCardSource;
  if (!source?.productCardId) {
    throw createHttpError(400, "VALIDATION_ERROR", "task.brief.productCardSource is required");
  }
  if (!source.productSkuIds.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "task.brief.productCardSource requires at least one SKU");
  }
  const submissionFingerprint = taskSubmissionFingerprint(normalizedInput);

  let createdTask;
  let createdAssets = [];
  await updateDatabase(async (db) => {
    const existing = normalizedInput.clientSubmissionId && db.tasks.find((task) => (
      task.ownerUserId === actor.id && task.clientSubmissionId === normalizedInput.clientSubmissionId
    ));
    if (existing) {
      if (existing.submissionFingerprint !== submissionFingerprint) throw submissionIdempotencyConflict();
      createdTask = existing;
      const originalAssetIds = new Set(existing.submissionAssetIds || []);
      createdAssets = db.assets.filter((asset) => originalAssetIds.has(asset.id));
      return db;
    }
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
    await Promise.all(images.map(requireProductImageAvailable));
    const normalizedAssets = images.map((image, index) => normalizeAssetInput({
      type: PRODUCT_IMAGE_ASSET_TYPES[image.role],
      storageType: image.storageType || "local",
      fileName: image.fileName,
      mimeType: image.mimeType,
      size: image.size,
      bucket: image.bucket,
      objectKey: image.objectKey,
      sha256: image.sha256,
      width: image.width,
      height: image.height,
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
      ownerUserId: actor.id,
      ownershipState: "owned",
      status: images.length ? "asset_uploaded" : "draft",
      submissionStatus: "preparing",
      submissionFingerprint,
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
    createdTask.submissionAssetIds = createdAssets.map((asset) => asset.id);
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

async function listTasks(filters = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readTaskListDatabase(actor);
  const status = normalizeString(filters.status);
  const workflowType = normalizeString(filters.workflowType);
  const limit = Math.min(Number(filters.limit) || 50, 100);

  return filterTasksForRead(db.tasks, actor)
    .filter((task) => !status || task.status === status)
    .filter((task) => !workflowType || task.workflowType === workflowType)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit)
    .map((task) => {
      const result = {
        ...task,
        latestJob: db.generationJobs
        .filter((job) => job.taskId === task.id)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]
      };
      const owner = ownerSummary(db, task.ownerUserId, actor);
      return owner === undefined ? result : { ...result, owner };
    });
}

async function listTaskWorkspaceSummaries(actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readTaskWorkspaceSummaryDatabase(actor);

  return filterTasksForRead(db.tasks, actor)
    .filter((task) => !task.sidebarHiddenAt)
    .map((task) => {
      const owner = ownerSummary(db, task.ownerUserId, actor);
      return projectTaskWorkspaceSummary({
        task,
        jobs: db.generationJobs.filter((job) => job.taskId === task.id),
        versions: db.generatedVersions.filter((version) => version.taskId === task.id),
        owner
      });
    })
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function taskWorkspaceSummaryVersion(actorInput) {
  const actor = normalizeActor(actorInput);
  const version = await getTaskWorkspaceSummaryVersion(actor);
  if (!version) return null;
  return crypto.createHash("sha256")
    .update(`${actor.id}:${actor.role}:${version}`)
    .digest("hex");
}

async function getTaskDetail(id, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const task = findTaskForAccess(db, id, actor, "read");
  const owner = ownerSummary(db, task.ownerUserId, actor);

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
  const promptPlans = db.promptOptimizationPlans
    .filter((plan) => plan.taskId === id)
    .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
  const promptPlan = promptPlans[0] || null;
  const promptPlanRevision = Number(promptPlan?.creativeRevision);
  const currentCreativeRevision = Number.isInteger(promptPlanRevision) && promptPlanRevision > 0 ? promptPlanRevision : 1;
  const promptItems = promptPlan
    ? db.promptOptimizationItems
      .filter((item) => item.taskId === id
        && item.planId === promptPlan.id
        && (promptPlan.pipelineVersion !== "identity_creative_v1" || (
          (Number(item.creativeRevision) || 1) === currentCreativeRevision && item.status !== "stale"
        )))
      .sort((left, right) => Number(left.slotIndex || 0) - Number(right.slotIndex || 0))
    : [];
  const promptExecutionLeaseMs = getPromptExecutionLeaseMs();
  const identityPlanningLeaseMs = getIdentityPlanningLeaseMs();
  const promptOptimization = promptPlan ? {
    plan: { ...promptPlan, executionLeaseMs: promptExecutionLeaseMs, identityPlanningLeaseMs },
    items: promptItems
  } : null;
  const revisionRequests = db.revisionRequests
    .filter((request) => request.taskId === id)
    .sort((left, right) => String(left.createdAt || "").localeCompare(String(right.createdAt || "")));

  return {
    task: owner === undefined ? task : { ...task, owner },
    assets: db.assets.filter((asset) => asset.taskId === id),
    jobs,
    versions,
    revisionRequests,
    promptSuite: buildPromptSuiteTaskView({ jobs, items: promptItems, versions }),
    promptOptimization,
    promptExecutionLeaseMs,
    identityPlanningLeaseMs,
    fidelityVerificationEnabled: isFidelityVerificationEnabled({
      pipelineVersion: promptPlan?.pipelineVersion
        || (jobs.some((job) => job.pipelineVersion === "identity_creative_v1") ? "identity_creative_v1" : "legacy_v5")
    }, process.env)
  };
}

async function getTaskById(id) {
  const db = await readDatabase();
  return db.tasks.find((task) => task.id === id) || null;
}

async function cancelTaskGeneration(id, actorInput, options = {}) {
  const actor = normalizeActor(actorInput);
  const generationRunner = options.generationRunner || defaultGenerationRunner;
  let result;
  let cancelledSlots = [];

  await updateDatabase((db) => {
    const task = findTaskForAccess(db, id, actor, "write");
    const jobs = db.generationJobs.filter((job) => job.taskId === task.id);
    const continuingStatuses = new Set(["running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
    if (task.generationCancellationRequestedAt) {
      result = {
        taskId: task.id,
        cancelledSlotCount: jobs.flatMap((job) => job.slots || [])
          .filter((slot) => slot.cancellationReason === "user_request").length,
        continuingSlotCount: jobs.flatMap((job) => job.slots || [])
          .filter((slot) => continuingStatuses.has(slot.status)).length
      };
      return db;
    }

    const now = new Date().toISOString();
    const generationJobs = db.generationJobs.map((job) => {
      if (job.taskId !== task.id) return job;
      const slots = (job.slots || []).map((slot) => {
        const cancellable = slot.status === "queued"
          || (slot.status === "waiting_recovery" && !normalizeString(slot.upstreamTaskId));
        if (!cancellable) return slot;
        cancelledSlots.push({ jobId: job.id, slotId: slot.id });
        return {
          ...slot,
          status: "cancelled",
          cancelledAt: now,
          cancellationReason: "user_request",
          nextRetryAt: undefined
        };
      });
      return { ...job, slots, ...summarizeSlots(slots), updatedAt: now };
    });
    const continuingSlotCount = generationJobs.filter((job) => job.taskId === task.id)
      .flatMap((job) => job.slots || [])
      .filter((slot) => continuingStatuses.has(slot.status)).length;
    result = { taskId: task.id, cancelledSlotCount: cancelledSlots.length, continuingSlotCount };
    const next = {
      ...db,
      generationJobs,
      tasks: db.tasks.map((item) => item.id === task.id ? {
        ...item,
        generationCancellationRequestedAt: now,
        generationCancellationRequestedBy: actor.id,
        status: continuingSlotCount > 0 ? "cancelling" : "cancelled",
        updatedAt: now
      } : item)
    };
    return appendAuditLog(next, {
      actorId: actor.id,
      action: "generation.cancel_requested",
      entityType: "task",
      entityId: task.id,
      metadata: { workflowType: task.workflowType, cancelledSlotCount: cancelledSlots.length, continuingSlotCount },
      createdAt: now
    });
  });

  if (cancelledSlots.length) generationRunner.cancelGenerationSlots(cancelledSlots);
  return result;
}

async function stopConversationGeneration(id, input, actorInput, options = {}) {
  const actor = normalizeActor(actorInput);
  const generationRunner = options.generationRunner || defaultGenerationRunner;
  const idempotencyKey = normalizeString(input?.idempotencyKey);
  const jobId = normalizeString(input?.jobId);
  if ((!idempotencyKey && !jobId) || idempotencyKey.length > 200) {
    throw createHttpError(400, "VALIDATION_ERROR", "A conversation turn key or jobId is required");
  }
  const cancelledSlots = [];
  await updateDatabase((db) => {
    const task = findTaskForAccess(db, id, actor, "write");
    if (task.workflowType !== "single_conversation") {
      throw createHttpError(400, "VALIDATION_ERROR", "Only conversation tasks support stopping a turn");
    }
    const targetJob = jobId ? db.generationJobs.find((job) => job.id === jobId && job.taskId === id) : null;
    if (jobId && !targetJob) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const turnKey = idempotencyKey || targetJob?.idempotencyKey;
    const now = new Date().toISOString();
    const activeStatuses = new Set(["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
    const matchesTurn = (job) => job.taskId === id && (jobId ? job.id === jobId : job.idempotencyKey === turnKey);
    const generationJobs = db.generationJobs.map((job) => {
      if (!matchesTurn(job)) return job;
      const slots = (job.slots || []).map((slot) => {
        if (!activeStatuses.has(slot.status)) return slot;
        cancelledSlots.push({ jobId: job.id, slotId: slot.id });
        return { ...slot, status: "cancelled", cancelledAt: now, cancellationReason: "user_request", nextRetryAt: undefined };
      });
      return { ...job, slots, ...summarizeSlots(slots), updatedAt: now };
    });
    const stillGenerating = generationJobs.some((job) => job.taskId === id && job.slots?.some((slot) => activeStatuses.has(slot.status)));
    const latestJob = generationJobs.filter((job) => job.taskId === id)
      .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))[0];
    return {
      ...db,
      generationJobs,
      tasks: db.tasks.map((item) => item.id === id ? {
        ...item,
        stoppedGenerationKeys: [...new Set([...(item.stoppedGenerationKeys || []), ...(turnKey ? [turnKey] : [])])],
        status: stillGenerating ? "generating" : !latestJob || matchesTurn(latestJob) ? "cancelled" : item.status,
        updatedAt: now
      } : item)
    };
  });
  if (cancelledSlots.length) generationRunner.cancelGenerationSlots(cancelledSlots);
  return { taskId: id, cancelledSlotCount: cancelledSlots.length };
}

async function removeTaskFromSidebar(id, actorInput, options = {}) {
  const actor = normalizeActor(actorInput);
  const generationRunner = options.generationRunner || defaultGenerationRunner;
  let result;
  let cancelledSlots = [];

  await updateDatabase((db) => {
    const task = findTaskForAccess(db, id, actor, "write");
    const jobs = db.generationJobs.filter((job) => job.taskId === task.id);
    const continuingStatuses = new Set(["running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
    if (task.sidebarHiddenAt) {
      const cancelledSlotCount = jobs.flatMap((job) => job.slots || [])
        .filter((slot) => slot.cancellationReason === "sidebar_removal").length;
      const continuingSlotCount = jobs.flatMap((job) => job.slots || [])
        .filter((slot) => continuingStatuses.has(slot.status)).length;
      result = {
        taskId: task.id,
        sidebarHidden: true,
        cancelledSlotCount,
        continuingSlotCount
      };
      return db;
    }

    const now = new Date().toISOString();
    const generationJobs = db.generationJobs.map((job) => {
      if (job.taskId !== task.id) return job;
      const slots = (job.slots || []).map((slot) => {
        const cancellable = slot.status === "queued"
          || (slot.status === "waiting_recovery" && !normalizeString(slot.upstreamTaskId));
        if (!cancellable) return slot;
        cancelledSlots.push({ jobId: job.id, slotId: slot.id });
        return {
          ...slot,
          status: "cancelled",
          cancelledAt: now,
          cancellationReason: "sidebar_removal",
          nextRetryAt: undefined
        };
      });
      return { ...job, slots, ...summarizeSlots(slots), updatedAt: now };
    });
    const continuingSlotCount = generationJobs.filter((job) => job.taskId === task.id)
      .flatMap((job) => job.slots || [])
      .filter((slot) => continuingStatuses.has(slot.status)).length;
    result = {
      taskId: task.id,
      sidebarHidden: true,
      cancelledSlotCount: cancelledSlots.length,
      continuingSlotCount
    };
    const next = {
      ...db,
      generationJobs,
      tasks: db.tasks.map((item) => item.id === task.id ? {
        ...item,
        sidebarHiddenAt: now,
        sidebarHiddenBy: actor.id,
        cancellationRequestedAt: now,
        cancellationRequestedBy: actor.id,
        status: continuingSlotCount > 0 ? "cancelling" : "cancelled",
        updatedAt: now
      } : item)
    };
    return appendAuditLog(next, {
      actorId: actor.id,
      action: "task.sidebar_hidden",
      entityType: "task",
      entityId: task.id,
      metadata: {
        workflowType: task.workflowType,
        generationJobCount: jobs.length,
        cancelledSlotCount: cancelledSlots.length,
        continuingSlotCount
      },
      createdAt: now
    });
  });

  if (cancelledSlots.length) generationRunner.cancelGenerationSlots(cancelledSlots);
  return result;
}

async function deleteTask(id, actorInput, options = {}) {
  const actor = normalizeActor(actorInput);
  const generationRunner = options.generationRunner || defaultGenerationRunner;
  const objectStorage = options.objectStorage || createObjectStorage();
  const logger = options.logger || console;
  let jobIds = [];
  let objectKeys = [];

  await updateDatabase((db) => {
    const task = findTaskForAccess(db, id, actor, "write");
    const taskId = task.id;
    const jobs = db.generationJobs.filter((item) => item.taskId === taskId);
    const assets = db.assets.filter((item) => item.taskId === taskId);
    const versions = db.generatedVersions.filter((item) => item.taskId === taskId);
    const batches = db.revisionBatches.filter((item) => item.taskId === taskId);
    jobIds = jobs.map((item) => item.id);
    objectKeys = [...new Set(assets.map((item) => normalizeString(item.objectKey)).filter(Boolean))];
    const jobIdSet = new Set(jobIds);
    const assetIdSet = new Set(assets.map((item) => item.id));
    const versionIdSet = new Set(versions.map((item) => item.id));
    const batchIdSet = new Set(batches.map((item) => item.id));
    const belongsToTask = (item) => item.taskId === taskId
      || jobIdSet.has(item.jobId)
      || assetIdSet.has(item.assetId)
      || assetIdSet.has(item.sourceAssetId)
      || versionIdSet.has(item.versionId)
      || batchIdSet.has(item.batchId);
    const next = {
      ...db,
      tasks: db.tasks.filter((item) => item.id !== taskId),
      assets: db.assets.filter((item) => !belongsToTask(item)),
      imageProcessingJobs: db.imageProcessingJobs.filter((item) => !belongsToTask(item)),
      generationJobs: db.generationJobs.filter((item) => !belongsToTask(item)),
      generatedVersions: db.generatedVersions.filter((item) => !belongsToTask(item)),
      generationOutcomes: (db.generationOutcomes || []).filter((item) => !belongsToTask(item)),
      promptOptimizationPlans: db.promptOptimizationPlans.filter((item) => !belongsToTask(item)),
      promptOptimizationItems: db.promptOptimizationItems.filter((item) => !belongsToTask(item)),
      verificationReports: db.verificationReports.filter((item) => !belongsToTask(item)),
      fidelityRepairContexts: db.fidelityRepairContexts.filter((item) => !belongsToTask(item)),
      revisionBatches: db.revisionBatches.filter((item) => !belongsToTask(item)),
      revisionRequests: db.revisionRequests.filter((item) => !belongsToTask(item)),
      reviewRecords: db.reviewRecords.filter((item) => !belongsToTask(item)),
      precisionItems: db.precisionItems.filter((item) => !belongsToTask(item)),
      precisionOperations: db.precisionOperations.filter((item) => !belongsToTask(item)),
      performanceFeedback: db.performanceFeedback.filter((item) => !belongsToTask(item))
    };
    return appendAuditLog(next, {
      actorId: actor.id,
      action: "task.deleted",
      entityType: "task",
      entityId: taskId,
      metadata: { workflowType: task.workflowType },
      createdAt: new Date().toISOString()
    });
  });

  generationRunner.cancelGenerationJobs(jobIds);
  await Promise.all(objectKeys.map(async (objectKey) => {
    try {
      await objectStorage.deleteObject({ key: objectKey });
    } catch (error) {
      logger.error("Task object cleanup failed", { taskId: id, objectKey, error });
    }
  }));
  return { taskId: id, deleted: true };
}

module.exports = {
  stopConversationGeneration,
  cancelTaskGeneration,
  createTask,
  createTaskFromProductCard,
  deleteTask,
  getTaskById,
  getTaskDetail,
  listTaskWorkspaceSummaries,
  getTaskWorkspaceSummaryVersion: taskWorkspaceSummaryVersion,
  listTasks,
  removeTaskFromSidebar
};
