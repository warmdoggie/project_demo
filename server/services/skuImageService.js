const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const promptVisualAnalyzer = require("../agents/promptVisualAnalyzer");
const generationService = require("./generationService");
const versionService = require("./versionService");
const { compileSkuImagePrompt, normalizeSkuImageFacts, suggestSkuImageFacts } = require("./skuImagePromptCompiler");
const { createHttpError } = require("../utils/errors");
const { findTaskForAccess, normalizeActor } = require("./workspaceAccessService");

const KIND_IMAGE_TYPE = Object.freeze({ texture: "sku", model: "model" });
const PRODUCT_TYPES = new Set(["product_white_bg", "product_angle", "product_standard"]);
const PRODUCT_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function fail(status, code, message, details) {
  throw createHttpError(status, code, message, details);
}

function latestGenerationJob(jobs, taskId, imageType) {
  return jobs
    .filter((job) => job.taskId === taskId && job.imageType === imageType)
    .sort((left, right) => {
      const createdDifference = String(right.createdAt || "").localeCompare(String(left.createdAt || ""));
      if (createdDifference) return createdDifference;
      const idTimeDifference = (Number(String(right.id).split("_")[1]) || 0) - (Number(String(left.id).split("_")[1]) || 0);
      if (idTimeDifference) return idTimeDifference;
      return (Number(right.versionNumber) || 0) - (Number(left.versionNumber) || 0);
    })[0];
}

async function context(taskId, assetIds, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const task = findTaskForAccess(db, taskId, actor, "write");
  if (task.workflowType !== "sku_image") fail(409, "WORKFLOW_TYPE_MISMATCH", "SKU image operation requires a sku_image task");
  const ids = [...new Set((assetIds || []).map(String))];
  const assets = ids.map((id) => db.assets.find((item) => item.id === id && item.taskId === taskId && PRODUCT_TYPES.has(item.type))).filter(Boolean);
  if (assets.length !== ids.length || assets.length < 1 || assets.length > 2) fail(400, "VALIDATION_ERROR", "Use one or two task-owned product images");
  if (assets.some((asset) => !PRODUCT_IMAGE_MIME_TYPES.has(String(asset.mimeType || "").toLowerCase()))) {
    fail(400, "VALIDATION_ERROR", "Use PNG, JPEG, or WebP task-owned product images");
  }
  return { actor, db, task, assets };
}

async function prefillSkuImage(taskId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const task = findTaskForAccess(db, taskId, actor, "write");
  if (task.workflowType !== "sku_image") fail(409, "WORKFLOW_TYPE_MISMATCH", "SKU image operation requires a sku_image task");
  const assets = db.assets.filter((item) => item.taskId === taskId && PRODUCT_TYPES.has(item.type)).slice(0, 2);
  if (!assets.length) fail(400, "VALIDATION_ERROR", "Upload a product image before prefill");
  const result = await promptVisualAnalyzer.analyzeProduct({ assets });
  const { uncertainties, ...suggestions } = suggestSkuImageFacts(result.data);
  return { suggestions, uncertainties, analyzer: result.meta };
}

async function generateSkuImages(taskId, input = {}, actorInput) {
  const { actor, task, assets } = await context(taskId, input.assetIds, actorInput);
  const facts = normalizeSkuImageFacts(input.facts);
  const repairProductDefects = input.repairProductDefects === true;
  const kinds = [...new Set(Array.isArray(input.kinds) ? input.kinds : ["texture"] )];
  if (!kinds.length || kinds.some((kind) => !KIND_IMAGE_TYPE[kind])) fail(400, "VALIDATION_ERROR", "kinds must contain texture or model");
  const prompts = kinds.map((kind) => ({
    kind,
    prompt: compileSkuImagePrompt({
      kind,
      userPrompt: input.userPrompt,
      facts,
      assetIds: assets.map((asset) => asset.id),
      safeSimplified: input.safeSimplified === true,
      repairProductDefects
    })
  }));
  const taskIdentity = facts.skuName ? { title: facts.skuName, sku: facts.skuName } : {};
  await updateDatabase((db) => {
    findTaskForAccess(db, taskId, actor, "write");
    return {
      ...db,
      tasks: db.tasks.map((item) => item.id === taskId ? {
      ...item,
      ...taskIdentity,
      brief: {
        ...item.brief,
        skuImagePrompt: String(input.userPrompt || "").trim(),
        skuImageFacts: facts,
        skuImageOptions: { repairProductDefects }
      },
      updatedAt: new Date().toISOString()
      } : item)
    };
  });
  const jobs = [];
  for (const { kind, prompt } of prompts) {
    const result = await generationService.createGenerationJob(task.id, {
      inputAssetIds: assets.map((asset) => asset.id),
      imageType: KIND_IMAGE_TYPE[kind],
      requestedCount: 2,
      prompt,
      modelConfig: input.modelConfig,
      idempotencyKey: `${String(input.idempotencyKey || Date.now())}:${kind}`,
      createdBy: actor.id
    }, actor);
    jobs.push({ kind, job: result.job });
  }
  return { task: { ...task, ...taskIdentity }, jobs };
}

async function selectSkuImageResults(taskId, versionIds, actorInput) {
  const actor = normalizeActor(actorInput);
  const ids = [...new Set(Array.isArray(versionIds) ? versionIds.map(String) : [])];
  const db = await readDatabase();
  const task = findTaskForAccess(db, taskId, actor, "write");
  if (task.workflowType !== "sku_image") fail(404, "NOT_FOUND", "SKU image task was not found");
  const versions = ids.map((id) => db.generatedVersions.find((item) => item.id === id && item.taskId === taskId)).filter(Boolean);
  if (versions.length !== ids.length) fail(400, "VALIDATION_ERROR", "Selections must belong to the SKU image task");
  const texture = versions.filter((item) => item.imageType === "sku");
  const model = versions.filter((item) => item.imageType === "model");
  if (texture.length !== 1 || model.length > 1 || texture.length + model.length !== versions.length) {
    fail(400, "VALIDATION_ERROR", "Select exactly one texture result and at most one model result");
  }
  versions.forEach((version) => {
    const latestJob = latestGenerationJob(db.generationJobs, taskId, version.imageType);
    if (!latestJob || version.jobId !== latestJob.id) {
      fail(400, "VALIDATION_ERROR", "Selections must belong to the latest generation job for each image type");
    }
    const currentVersions = db.generatedVersions.filter((item) => item.jobId === latestJob.id && item.status !== "deleted");
    if (latestJob.status !== "succeeded" || latestJob.requestedCount !== 2 || currentVersions.length !== 2) {
      fail(400, "VALIDATION_ERROR", "Selections require a complete generation group with exactly two versions");
    }
  });
  return versionService.selectVersions(ids, actor);
}

module.exports = { generateSkuImages, prefillSkuImage, selectSkuImageResults };
