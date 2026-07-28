"use strict";

const { readDatabase } = require("../repositories/storageRepository");
const { createHttpError } = require("../utils/errors");

const PRODUCT_IDENTITY_TYPES = new Set([
  "product_white_bg",
  "product_standard",
  "product_standard_white",
  "product_cutout_rgba",
  "product_angle"
]);
const TRUSTED_REPAIR_TYPES = new Set(["product_standard"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function canAccessTask(db, task, actorId) {
  const actor = db.users.find((user) => user.id === actorId);
  return actor?.role === "admin" || task?.createdBy === actorId || task?.assignedTo === actorId;
}

function confirmedStandardizationJob(db, assetId, asset) {
  const jobId = text(asset?.metadata?.imageProcessingJobId);
  return db.imageProcessingJobs.find((job) => (
    job.status === "confirmed"
    && (job.id === jobId || job.requestedSourceAssetId === assetId)
  ));
}

function resolvedRole(asset, isConfirmedStandardization) {
  if (PRODUCT_IDENTITY_TYPES.has(asset.type) || isConfirmedStandardization) return "product_identity";
  return "style_reference";
}

function resolveStoredAsset(db, requested, actorId) {
  const assetId = text(requested?.assetId);
  const asset = db.assets.find((item) => item.id === assetId);
  const referenceAsset = db.referenceAssets.find((item) => item.id === assetId);
  if (!asset && !referenceAsset) {
    throw createHttpError(404, "NOT_FOUND", "Product retouch asset was not found", { assetId });
  }

  const stored = asset || referenceAsset;
  const actor = db.users.find((user) => user.id === actorId);
  if (asset?.taskId) {
    const task = db.tasks.find((item) => item.id === asset.taskId);
    if (!task || !canAccessTask(db, task, actorId)) {
      throw createHttpError(403, "FORBIDDEN", "Product retouch asset is not accessible", { assetId });
    }
  } else if (actor?.role !== "admin" && stored.createdBy !== actorId) {
    throw createHttpError(403, "FORBIDDEN", "Product retouch asset is not accessible", { assetId });
  }

  const confirmedJob = confirmedStandardizationJob(db, assetId, stored);
  const role = resolvedRole(stored, Boolean(confirmedJob));
  const requestedRole = text(requested?.role);
  if (requestedRole && requestedRole !== role) {
    throw createHttpError(400, "VALIDATION_ERROR", "Product retouch asset role does not match the persisted asset", {
      assetId,
      requestedRole,
      resolvedRole: role
    });
  }

  return {
    assetId,
    role,
    order: Number.isInteger(requested?.order) ? requested.order : 0,
    verifiedForStructureRepair: TRUSTED_REPAIR_TYPES.has(stored.type) || Boolean(confirmedJob)
  };
}

async function resolveProductRetouchAssets(input = {}, actorIdInput) {
  const actorId = text(actorIdInput);
  const requestedAssets = Array.isArray(input?.inputAssets) ? input.inputAssets : [];
  if (!requestedAssets.length) return { ...input, inputAssets: [] };
  if (!actorId) throw createHttpError(401, "UNAUTHORIZED", "Login is required to use saved retouch assets");

  const db = await readDatabase();
  const inputAssets = requestedAssets.map((asset, index) => ({
    ...resolveStoredAsset(db, asset, actorId),
    order: Number.isInteger(asset?.order) ? asset.order : index
  }));
  const verifiedRepairAssetIds = Array.isArray(input?.verifiedRepairAssetIds)
    ? [...new Set(input.verifiedRepairAssetIds.map(text).filter(Boolean))]
    : [];
  const resolvedById = new Map(inputAssets.map((asset) => [asset.assetId, asset]));
  if (verifiedRepairAssetIds.some((assetId) => (
    !resolvedById.get(assetId)?.verifiedForStructureRepair
    || resolvedById.get(assetId)?.role !== "product_identity"
  ))) {
    throw createHttpError(
      400,
      "VALIDATION_ERROR",
      "Verified repair assets must be trusted product identity assets in the resolved input set"
    );
  }

  return { ...input, inputAssets, verifiedRepairAssetIds };
}

module.exports = { resolveProductRetouchAssets };
