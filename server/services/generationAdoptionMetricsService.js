const { readDatabase, readGenerationAdoptionMetricsDatabase, updateDatabase } = require("../repositories/storageRepository");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { appendAuditLog } = require("./auditService");
const { filterTasksForRead, normalizeActor, ownershipInconsistent, requireOwnerWrite } = require("./workspaceAccessService");
const { SLOT_CATALOG } = require("./temuSlotCatalog");
const { normalizeFidelityCheckState } = require("./productFidelityService");
const {
  GENERATION_OUTCOMES,
  calculateExtendedMetrics,
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf,
  downloadCountOf
} = require("./generationAdoptionMetricsDomain");

const QUERY_DIMENSIONS = Object.freeze(["pipelineVersion", "model", "productCategory", "slotType"]);
const QUERY_VALUE_ALLOWLISTS = Object.freeze({
  pipelineVersion: new Set(["legacy_v5", "identity_creative_v1"]),
  model: new Set([
    "mock", "gpt-image-1", "gpt-image-2", "gpt-image-2.5-flare", "gemini-3-pro-image-preview",
    "gemini-3-pro-image-preview-official", "nano-banana-pro-ext", "nano-banana-pro"
  ]),
  productCategory: new Set(["general", "beauty", "home", "electronics", "apparel", "accessories", "health", "food"]),
  slotType: new Set(["main", "selling_point", "scene", "detail", "sku", ...SLOT_CATALOG.map((slot) => slot.id)])
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeFilters(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Metrics filters must be an object");
  }
  const unknown = Object.keys(input).filter((key) => !QUERY_DIMENSIONS.includes(key));
  if (unknown.length) throw createHttpError(400, "VALIDATION_ERROR", "Unsupported metrics filter", { fields: unknown });
  const normalized = {};
  for (const key of QUERY_DIMENSIONS) {
    if (input[key] === undefined || input[key] === "") continue;
    const value = text(input[key]);
    if (!value || !QUERY_VALUE_ALLOWLISTS[key].has(value)) {
      throw createHttpError(400, "VALIDATION_ERROR", `Unsupported ${key} filter`, { field: key });
    }
    normalized[key] = value;
  }
  return normalized;
}

function earlierReport(left, right) {
  if (!left) return right;
  const leftTime = Date.parse(left.createdAt || "");
  const rightTime = Date.parse(right.createdAt || "");
  const comparison = (Number.isFinite(leftTime) ? leftTime : Number.MAX_SAFE_INTEGER)
    - (Number.isFinite(rightTime) ? rightTime : Number.MAX_SAFE_INTEGER)
    || String(left.id).localeCompare(String(right.id));
  return comparison <= 0 ? left : right;
}

function databaseIndexes(db) {
  const firstReportsByVersion = new Map();
  const repairCountsByVersion = new Map();
  for (const report of db.verificationReports) {
    firstReportsByVersion.set(report.versionId, earlierReport(firstReportsByVersion.get(report.versionId), report));
  }
  for (const job of db.generationJobs) {
    const sourceVersionId = text(job.repairOfVersionId);
    if (sourceVersionId) repairCountsByVersion.set(sourceVersionId, (repairCountsByVersion.get(sourceVersionId) || 0) + 1);
  }
  return {
    assets: new Map(db.assets.map((candidate) => [candidate.id, candidate])),
    cards: new Map(db.productCards.map((candidate) => [candidate.id, candidate])),
    items: new Map(db.promptOptimizationItems.map((candidate) => [candidate.id, candidate])),
    jobs: new Map(db.generationJobs.map((candidate) => [candidate.id, candidate])),
    plans: new Map(db.promptOptimizationPlans.map((candidate) => [candidate.id, candidate])),
    repairCounts: repairCountsByVersion,
    reports: firstReportsByVersion,
    tasks: new Map(db.tasks.map((candidate) => [candidate.id, candidate]))
  };
}

function promptContext(db, version, indexes = databaseIndexes(db)) {
  const job = indexes.jobs.get(version.jobId);
  const itemId = version.promptOptimizationItemId || job?.promptOptimizationItemId;
  const item = indexes.items.get(itemId);
  const plan = indexes.plans.get(item?.planId);
  const task = indexes.tasks.get(version.taskId);
  const cardId = task?.brief?.productCardSource?.productCardId;
  const card = indexes.cards.get(cardId);
  const asset = indexes.assets.get(version.assetId);
  const slot = job?.slots?.find((candidate) => candidate.versionId === version.id)
    || job?.slots?.find((candidate) => candidate.id === version.slotId)
    || null;
  return { asset, card, item, job, plan, slot, task };
}

function dimensionsOf(context, version) {
  return {
    pipelineVersion: text(context.job?.pipelineVersion || context.plan?.pipelineVersion || context.item?.pipelineVersion || version.pipelineVersion) || "legacy_v5",
    model: text(context.asset?.metadata?.model || context.job?.modelConfig?.model),
    productCategory: text(context.plan?.brief?.category || context.task?.brief?.category || context.card?.category) || "general",
    slotType: text(context.item?.slotType || version.imageType || context.job?.imageType) || "main"
  };
}

function finiteNonNegative(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return null;
}

function latencyOf(slot, job) {
  const startedAt = Date.parse(slot?.startedAt || job?.createdAt || "");
  const completedAt = Date.parse(slot?.completedAt || "");
  return Number.isFinite(startedAt) && Number.isFinite(completedAt) && completedAt >= startedAt
    ? completedAt - startedAt : null;
}

function reportStats(indexes, version) {
  const report = indexes.reports.get(version.id);
  const checks = Array.isArray(report?.checks) ? report.checks.filter((check) => check.required !== false) : [];
  return {
    requiredAnchorCount: checks.length,
    requiredAnchorsPassed: checks.filter((check) => normalizeFidelityCheckState(check) === "match").length
  };
}

function copyStats(item) {
  const copy = item?.copy && typeof item.copy === "object" ? item.copy : {};
  const copyText = text(copy.text || item?.englishAdCopy);
  const refs = Array.isArray(copy.factRefs) ? copy.factRefs.map(text).filter(Boolean) : [text(copy.factRef)].filter(Boolean);
  return { hasCopy: Boolean(copyText), productSpecificCopy: Boolean(copyText && refs.length) };
}

function versionSamples(db, taskIds, generatedAssetIds) {
  const indexes = databaseIndexes(db);
  const versions = db.generatedVersions
    .filter((version) => taskIds.has(version.taskId) && isCountableGeneratedVersion(version, generatedAssetIds))
    .map((version) => ({ version, context: promptContext(db, version, indexes) }));
  const versionIds = new Set(versions.map((entry) => entry.version.id));
  const outcomesByVersion = new Map();
  for (const outcome of db.generationOutcomes || []) {
    if (!versionIds.has(outcome.versionId)) continue;
    if (outcomesByVersion.has(outcome.versionId)) {
      throw createHttpError(409, "GENERATION_OUTCOME_INTEGRITY_ERROR", "Multiple outcomes exist for one generated version");
    }
    outcomesByVersion.set(outcome.versionId, outcome);
  }
  const lineageMembers = new Map();
  for (const entry of versions) {
    const dimensions = dimensionsOf(entry.context, entry.version);
    const lineage = entry.context.item?.id || `${entry.version.taskId}:${dimensions.slotType}`;
    entry.dimensions = dimensions;
    entry.lineage = lineage;
    if (!lineageMembers.has(lineage)) lineageMembers.set(lineage, []);
    lineageMembers.get(lineage).push(entry);
  }
  for (const members of lineageMembers.values()) {
    members.sort((left, right) => (
      Date.parse(left.version.createdAt || "") - Date.parse(right.version.createdAt || "")
      || Number(left.version.versionNumber || 0) - Number(right.version.versionNumber || 0)
      || String(left.version.id).localeCompare(String(right.version.id))
    ));
  }
  return versions.map((entry) => {
    const { asset, item, job, slot } = entry.context;
    const outcome = outcomesByVersion.get(entry.version.id)?.outcome || "";
    const members = lineageMembers.get(entry.lineage);
    const sourceType = text(entry.version.sourceType).toLowerCase();
    const status = text(entry.version.status).toLowerCase();
    const invalid = ["invalid", "failed", "provider_rejected"].includes(status);
    const cancelled = status === "cancelled";
    const manual = ["manual", "external"].includes(sourceType);
    const validMembers = members.filter((member) => {
      const memberStatus = text(member.version.status).toLowerCase();
      const memberSource = text(member.version.sourceType).toLowerCase();
      return !["invalid", "failed", "provider_rejected", "cancelled"].includes(memberStatus)
        && !["manual", "external"].includes(memberSource);
    });
    const validIndex = validMembers.indexOf(entry);
    const laterRegenerations = validIndex === 0 ? new Set(validMembers.slice(1)
      .filter((member) => !member.context.job?.repairOfVersionId && !member.context.job?.fidelityRepairPlan)
      .map((member) => member.context.job?.id || `version:${member.version.id}`)).size : 0;
    return {
      version: entry.version,
      ...entry.dimensions,
      outcome,
      adopted: outcome === "accepted",
      firstValidVersion: validIndex === 0,
      providerRejected: status === "provider_rejected",
      cancelled,
      manual,
      invalid,
      repairCount: (job?.repairOfVersionId || job?.fidelityRepairPlan ? 1 : 0) + (indexes.repairCounts.get(entry.version.id) || 0),
      regenerationCount: validIndex === 0 ? laterRegenerations : Math.max(0, validIndex),
      retryCount: slot ? Math.max(0, Number(slot.attemptCount || 1) - 1) : null,
      cost: finiteNonNegative(slot?.billing?.cost, slot?.usage?.cost, asset?.metadata?.providerCost, asset?.metadata?.cost),
      latencyMs: latencyOf(slot, job),
      ...reportStats(indexes, entry.version),
      ...copyStats(item)
    };
  });
}

function matchesFilters(sample, filters) {
  return QUERY_DIMENSIONS.every((key) => !filters[key] || sample[key] === filters[key]);
}

async function getGenerationAdoptionMetrics(actorInput, filterInput = {}) {
  const actor = normalizeActor(actorInput);
  const filters = normalizeFilters(filterInput);
  const db = await readGenerationAdoptionMetricsDatabase(actor);
  const taskIds = new Set(filterTasksForRead(db.tasks, actor).map(({ id }) => id));
  const assets = db.assets.filter(({ taskId }) => taskIds.has(taskId));
  const generatedAssetIds = generatedAssetIdsOf(assets);
  const samples = versionSamples(db, taskIds, generatedAssetIds).filter((sample) => matchesFilters(sample, filters));
  const adoptedImageCount = samples.filter(({ version }) => selectionCountOf(version) > 0).length;
  const downloadCount = samples.reduce((total, { version }) => total + downloadCountOf(version), 0);
  const downloadedImageCount = samples.filter(({ version }) => downloadCountOf(version) > 0).length;
  return {
    generatedImageCount: samples.length,
    adoptedImageCount,
    adoptionRate: samples.length ? adoptedImageCount / samples.length : 0,
    downloadCount,
    downloadedImageCount,
    downloadAdoptionRate: samples.length ? downloadedImageCount / samples.length : 0,
    ...calculateExtendedMetrics(samples)
  };
}

async function recordGenerationOutcome(versionIdInput, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const versionId = text(versionIdInput);
  const outcome = text(input?.outcome);
  if (!GENERATION_OUTCOMES.includes(outcome)) {
    throw createHttpError(400, "VALIDATION_ERROR", "Unsupported generation outcome", { field: "outcome" });
  }
  let saved;
  await updateDatabase((db) => {
    const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
    if (!version) throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
    const task = db.tasks.find((candidate) => candidate.id === version.taskId);
    if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
    requireOwnerWrite(actor, task.ownerUserId);
    const matches = (db.generationOutcomes || []).filter((candidate) => candidate.versionId === version.id);
    if (matches.length > 1) {
      throw createHttpError(409, "GENERATION_OUTCOME_INTEGRITY_ERROR", "Multiple outcomes exist for one generated version", { versionId });
    }
    const existing = matches[0];
    if (existing) {
      if (existing.outcome !== outcome) {
        throw createHttpError(409, "GENERATION_OUTCOME_CONFLICT", "A different outcome is already recorded for this generated version", { versionId });
      }
      saved = existing;
      return db;
    }
    const now = new Date().toISOString();
    const dimensions = dimensionsOf(promptContext(db, version, databaseIndexes(db)), version);
    saved = {
      id: createId("generation_outcome"),
      versionId: version.id,
      taskId: task.id,
      ownerUserId: task.ownerUserId,
      outcome,
      ...dimensions,
      recordedBy: actor.id,
      createdAt: now
    };
    return appendAuditLog({ ...db, generationOutcomes: [saved, ...(db.generationOutcomes || [])] }, {
      actorId: actor.id,
      action: "generation_outcome.recorded",
      entityType: "generationOutcome",
      entityId: saved.id,
      metadata: { taskId: task.id, versionId: version.id, outcome },
      createdAt: now
    });
  });
  return { outcome: saved };
}

module.exports = {
  QUERY_DIMENSIONS,
  getGenerationAdoptionMetrics,
  normalizeFilters,
  recordGenerationOutcome
};
