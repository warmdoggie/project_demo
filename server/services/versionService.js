const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const generationService = require("./generationService");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { isFidelityVerificationEnabled } = require("../config/fidelityVerificationPolicy");
const { normalizeActor, ownershipInconsistent, requireOwnerWrite } = require("./workspaceAccessService");
const {
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf
} = require("./generationAdoptionMetricsDomain");

const REVIEW_DECISIONS = new Set(["approve", "minor_revision", "redo", "reject"]);

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringArray(value) {
  return Array.isArray(value)
    ? value.map(normalizeString).filter(Boolean)
    : [];
}

function normalizeChecks(value) {
  return Array.isArray(value)
    ? value
        .filter((item) => item && typeof item === "object")
        .map((item) => ({
          key: normalizeString(item.key),
          passed: Boolean(item.passed),
          note: normalizeString(item.note)
        }))
        .filter((item) => item.key)
    : [];
}

function reviewStatusFromDecision(decision) {
  if (decision === "approve") return "approved";
  if (decision === "reject") return "rejected";
  return "revision_needed";
}

function adoptVersion(version, generatedAssetIds) {
  const wasSelected = version.isSelected === true;
  return {
    ...version,
    isSelected: true,
    ...(isCountableGeneratedVersion(version, generatedAssetIds)
      ? { selectionCount: selectionCountOf(version) + (wasSelected ? 0 : 1) }
      : {})
  };
}

function assertFidelityPassed(version) {
  const fidelityAccepted = version.verificationStatus === "passed"
    || (version.verificationStatus === "not_required" && !isFidelityVerificationEnabled());
  if ((version.promptOptimizationItemId || version.precisionItemId || version.precisionOperationId)
    && !fidelityAccepted) {
    throw createHttpError(409, "FIDELITY_NOT_PASSED", "Product fidelity verification must pass before adoption", {
      versionId: version.id,
      verificationStatus: version.verificationStatus || "pending"
    });
  }
}

function assertReviewableFidelity(version) {
  if (version.sourceType === "manual" && version.verificationStatus === "manual_review_required") return;
  assertFidelityPassed(version);
}

async function getVersionContext(versionId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const version = db.generatedVersions.find((item) => item.id === versionId);

  if (!version) {
    throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
  }

  const task = db.tasks.find((item) => item.id === version.taskId);

  if (!task) {
    ownershipInconsistent(actor, "Generated version parent task is missing");
  }
  requireOwnerWrite(actor, task.ownerUserId);

  return { actor, db, task, version };
}

async function createRevision(versionId, input = {}, actorInput) {
  const { actor, task, version } = await getVersionContext(versionId, actorInput);
  const instruction = normalizeString(input.instruction);
  const now = new Date().toISOString();

  if (!instruction) {
    throw createHttpError(400, "VALIDATION_ERROR", "instruction is required");
  }

  const revision = {
    id: createId("revision"),
    taskId: task.id,
    versionId: version.id,
    targetScopes: normalizeStringArray(input.targetScopes),
    instruction,
    status: "running",
    createdBy: actor.id,
    createdAt: now
  };

  await updateDatabase((db) => appendAuditLog({
    ...db,
    tasks: db.tasks.map((item) => (
      item.id === task.id
        ? {
            ...item,
            status: "generating",
            updatedAt: now
          }
        : item
    )),
    generatedVersions: db.generatedVersions.map((item) => (
      item.id === version.id
        ? {
            ...item,
            status: "revising"
          }
        : item
    )),
    revisionRequests: [revision, ...db.revisionRequests]
  }, {
    actorId: revision.createdBy,
    action: "revision.started",
    entityType: "revisionRequest",
    entityId: revision.id,
    metadata: {
      taskId: task.id,
      versionId: version.id,
      targetScopes: revision.targetScopes
    },
    createdAt: now
  }));

  try {
    const generationResult = await generationService.createGenerationJob(task.id, {
      parentVersionId: version.id,
      inputAssetIds: normalizeStringArray(input.inputAssetIds),
      imageType: normalizeString(input.imageType) || version.imageType || "main",
      requestedCount: Number(input.requestedCount) || 1,
      prompt: {
        userPrompt: instruction,
        systemInstruction: normalizeString(input.systemInstruction),
        negativePrompt: normalizeString(input.negativePrompt),
        preservedElements: normalizeStringArray(input.preservedElements),
        assistScopes: normalizeStringArray(input.targetScopes)
      },
      modelConfig: {
        provider: normalizeString(input.provider) || "mock",
        model: normalizeString(input.model),
        size: normalizeString(input.size) || "1:1",
        quality: normalizeString(input.quality) || "draft"
      }
    }, actor);

    const completedAt = new Date().toISOString();
    const resultVersion = generationResult.versions?.[0] || null;
    const completedRevision = {
      ...revision,
      status: "done",
      resultVersionId: resultVersion?.id,
      completedAt
    };

    await updateDatabase((db) => appendAuditLog({
      ...db,
      revisionRequests: db.revisionRequests.map((item) => (
        item.id === revision.id ? completedRevision : item
      ))
    }, {
      actorId: revision.createdBy,
      action: "revision.done",
      entityType: "revisionRequest",
      entityId: revision.id,
      metadata: {
        taskId: task.id,
        versionId: version.id,
        resultVersionId: completedRevision.resultVersionId
      },
      createdAt: completedAt
    }));

    return {
      revision: completedRevision,
      job: generationResult.job,
      versions: generationResult.versions,
      assets: generationResult.assets
    };
  } catch (error) {
    const failedAt = new Date().toISOString();
    const failedRevision = {
      ...revision,
      status: "failed",
      errorMessage: error.message || "Revision generation failed",
      completedAt: failedAt
    };

    await updateDatabase((db) => appendAuditLog({
      ...db,
      tasks: db.tasks.map((item) => (
        item.id === task.id
          ? {
              ...item,
              status: "generated",
              updatedAt: failedAt
            }
          : item
      )),
      generatedVersions: db.generatedVersions.map((item) => (
        item.id === version.id
          ? {
              ...item,
              status: "generated"
            }
          : item
      )),
      revisionRequests: db.revisionRequests.map((item) => (
        item.id === revision.id ? failedRevision : item
      ))
    }, {
      actorId: revision.createdBy,
      action: "revision.failed",
      entityType: "revisionRequest",
      entityId: revision.id,
      metadata: {
        taskId: task.id,
        versionId: version.id,
        errorMessage: failedRevision.errorMessage
      },
      createdAt: failedAt
    }));

    throw error;
  }
}

async function createReview(versionId, input = {}, actorInput) {
  const { actor, task, version } = await getVersionContext(versionId, actorInput);
  const decision = normalizeString(input.decision) || "minor_revision";

  if (!REVIEW_DECISIONS.has(decision)) {
    throw createHttpError(400, "VALIDATION_ERROR", "decision is not supported");
  }
  if (decision === "approve") assertReviewableFidelity(version);

  const now = new Date().toISOString();
  const nextStatus = reviewStatusFromDecision(decision);
  const precisionStatus = decision === "approve"
    ? "adopted"
    : decision === "reject" ? "rejected" : "revision_needed";
  const review = {
    id: createId("review"),
    taskId: task.id,
    versionId: version.id,
    decision,
    checks: normalizeChecks(input.checks),
    note: normalizeString(input.note),
    reviewerId: actor.id,
    createdAt: now
  };
  let newlySelectedVersionIds = [];
  let savedVersion;

  await updateDatabase((db) => {
    const generatedAssetIds = generatedAssetIdsOf(db.assets);
    const generatedVersions = db.generatedVersions.map((item) => {
      if (item.id !== version.id) return item;
      if (decision === "approve" && item.isSelected !== true && isCountableGeneratedVersion(item, generatedAssetIds)) {
        newlySelectedVersionIds = [item.id];
      }
      const updatedVersion = {
        ...(decision === "approve" ? adoptVersion(item, generatedAssetIds) : item),
        status: nextStatus,
        isSaved: decision === "approve" ? true : item.isSaved
      };
      savedVersion = updatedVersion;
      return updatedVersion;
    });
    const nextDb = appendAuditLog({
      ...db,
      tasks: db.tasks.map((item) => (
        item.id === task.id
          ? {
              ...item,
              status: nextStatus,
              updatedAt: now
            }
          : item
      )),
      generatedVersions,
      precisionItems: db.precisionItems.map((item) => (
        item.id === version.precisionItemId
          ? { ...item, status: precisionStatus, adoptedVersionId: decision === "approve" ? version.id : item.adoptedVersionId, updatedAt: now }
          : item
      )),
      reviewRecords: [review, ...db.reviewRecords]
    }, {
      actorId: review.reviewerId,
      action: "review.created",
      entityType: "reviewRecord",
      entityId: review.id,
      metadata: {
        taskId: task.id,
        versionId: version.id,
        decision
      },
      createdAt: now
    });
    if (!newlySelectedVersionIds.length) return nextDb;
    return appendAuditLog(nextDb, {
      actorId: actor.id,
      action: "version.selection_changed",
      entityType: "generatedVersionSelection",
      entityId: version.id,
      metadata: {
        taskIds: [task.id],
        selectedVersionIds: [version.id],
        newlySelectedVersionIds,
        incrementCount: newlySelectedVersionIds.length
      },
      createdAt: now
    });
  });

  return {
    review,
    version: savedVersion
  };
}

async function deleteVersion(versionId, actorInput) {
  const { actor, task, version } = await getVersionContext(versionId, actorInput);
  const now = new Date().toISOString();
  const actorId = actor.id;

  if (version.status === "deleted") {
    return {
      version
    };
  }

  const deletedVersion = {
    ...version,
    status: "deleted",
    deletedAt: now,
    deletedBy: actorId
  };

  await updateDatabase((db) => appendAuditLog({
    ...db,
    generatedVersions: db.generatedVersions.map((item) => (
      item.id === version.id ? deletedVersion : item
    )),
    tasks: db.tasks.map((item) => (
      item.id === task.id
        ? {
            ...item,
            updatedAt: now
          }
        : item
    ))
  }, {
    actorId,
    action: "version.deleted",
    entityType: "generatedVersion",
    entityId: version.id,
    metadata: {
      taskId: task.id,
      jobId: version.jobId,
      assetId: version.assetId
    },
    createdAt: now
  }));

  return {
    version: deletedVersion
  };
}

async function selectVersions(versionIds, actorInput) {
  const actor = normalizeActor(actorInput);
  const normalizedIds = [...new Set(Array.isArray(versionIds) ? versionIds.map(normalizeString).filter(Boolean) : [])];
  if (!normalizedIds.length) throw createHttpError(400, "VALIDATION_ERROR", "versionIds is required");

  let selectedVersions = [];
  await updateDatabase((db) => {
    const targets = db.generatedVersions.filter((item) => normalizedIds.includes(item.id));
    if (targets.length !== normalizedIds.length) {
      const foundIds = new Set(targets.map((item) => item.id));
      throw createHttpError(404, "NOT_FOUND", "One or more generated versions were not found", {
        missingVersionIds: normalizedIds.filter((id) => !foundIds.has(id))
      });
    }
    for (const target of targets) {
      const task = db.tasks.find((candidate) => candidate.id === target.taskId);
      if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
      requireOwnerWrite(actor, task.ownerUserId);
    }
    targets.forEach(assertFidelityPassed);

    const targetIds = new Set(normalizedIds);
    const targetSlots = new Set(targets.map((item) => `${item.taskId}:${item.slotId}`));
    const generatedAssetIds = generatedAssetIdsOf(db.assets);
    const savedAt = new Date().toISOString();
    const newlySelectedVersionIds = targets
      .filter((item) => item.isSelected !== true && isCountableGeneratedVersion(item, generatedAssetIds))
      .map((item) => item.id);
    const generatedVersions = db.generatedVersions.map((item) => {
      const isTarget = targetIds.has(item.id);
      const sharesTargetSlot = targetSlots.has(`${item.taskId}:${item.slotId}`);
      if (!isTarget && !sharesTargetSlot) return item;
      const next = isTarget
        ? {
            ...adoptVersion(item, generatedAssetIds),
            status: item.status === "deleted" ? "generated" : item.status,
            isSaved: true,
            savedAt,
            deletedAt: undefined,
            deletedBy: undefined
          }
        : { ...item, isSelected: false };
      if (isTarget) selectedVersions.push(next);
      return next;
    });
    const nextDb = { ...db, generatedVersions };
    if (!newlySelectedVersionIds.length) return nextDb;
    return appendAuditLog(nextDb, {
      actorId: actor.id,
      action: "version.selection_changed",
      entityType: "generatedVersionSelection",
      entityId: normalizedIds.join(","),
      metadata: {
        taskIds: [...new Set(targets.map(({ taskId }) => taskId))],
        selectedVersionIds: normalizedIds,
        newlySelectedVersionIds,
        incrementCount: newlySelectedVersionIds.length
      },
      createdAt: savedAt
    });
  });
  selectedVersions = normalizedIds.map((id) => selectedVersions.find((version) => version.id === id));
  return { versions: selectedVersions };
}

async function selectVersion(versionId, actorInput) {
  const result = await selectVersions([versionId], actorInput);
  return { version: result.versions[0] };
}

module.exports = {
  createReview,
  createRevision,
  deleteVersion,
  selectVersion,
  selectVersions
};
