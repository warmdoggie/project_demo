const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const promptVisualAnalyzer = require("../agents/promptVisualAnalyzer");
const generationService = require("./generationService");
const versionService = require("./versionService");
const { compileSkuImagePrompt, normalizeSkuImageFacts, suggestSkuImageFacts } = require("./skuImagePromptCompiler");
const { createHttpError } = require("../utils/errors");

const KIND_IMAGE_TYPE = Object.freeze({ texture: "sku", model: "model" });
const PRODUCT_TYPES = new Set(["product_white_bg", "product_angle", "product_standard"]);

function fail(status, code, message, details) {
  throw createHttpError(status, code, message, details);
}

async function context(taskId, assetIds) {
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) fail(404, "NOT_FOUND", "SKU image task was not found");
  if (task.workflowType !== "sku_image") fail(409, "WORKFLOW_TYPE_MISMATCH", "SKU image operation requires a sku_image task");
  const ids = [...new Set((assetIds || []).map(String))];
  const assets = ids.map((id) => db.assets.find((item) => item.id === id && item.taskId === taskId && PRODUCT_TYPES.has(item.type))).filter(Boolean);
  if (assets.length !== ids.length || assets.length < 1 || assets.length > 2) fail(400, "VALIDATION_ERROR", "Use one or two task-owned product images");
  return { db, task, assets };
}

async function prefillSkuImage(taskId) {
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) fail(404, "NOT_FOUND", "SKU image task was not found");
  if (task.workflowType !== "sku_image") fail(409, "WORKFLOW_TYPE_MISMATCH", "SKU image operation requires a sku_image task");
  const assets = db.assets.filter((item) => item.taskId === taskId && PRODUCT_TYPES.has(item.type)).slice(0, 2);
  if (!assets.length) fail(400, "VALIDATION_ERROR", "Upload a product image before prefill");
  const result = await promptVisualAnalyzer.analyzeProduct({ assets });
  const { uncertainties, ...suggestions } = suggestSkuImageFacts(result.data);
  return { suggestions, uncertainties, analyzer: result.meta };
}

async function generateSkuImages(taskId, input = {}, actorId) {
  const { task, assets } = await context(taskId, input.assetIds);
  const facts = normalizeSkuImageFacts(input.facts);
  const kinds = [...new Set(Array.isArray(input.kinds) ? input.kinds : ["texture"] )];
  if (!kinds.length || kinds.some((kind) => !KIND_IMAGE_TYPE[kind])) fail(400, "VALIDATION_ERROR", "kinds must contain texture or model");
  const prompts = kinds.map((kind) => ({
    kind,
    prompt: compileSkuImagePrompt({ kind, facts, assetIds: assets.map((asset) => asset.id) })
  }));
  await updateDatabase((db) => ({
    ...db,
    tasks: db.tasks.map((item) => item.id === taskId ? {
      ...item,
      title: facts.skuName,
      sku: facts.skuName,
      brief: { ...item.brief, skuImageFacts: facts },
      updatedAt: new Date().toISOString()
    } : item)
  }));
  const jobs = [];
  for (const { kind, prompt } of prompts) {
    const result = await generationService.createGenerationJob(task.id, {
      inputAssetIds: assets.map((asset) => asset.id),
      imageType: KIND_IMAGE_TYPE[kind],
      requestedCount: 2,
      prompt,
      modelConfig: input.modelConfig,
      idempotencyKey: `${String(input.idempotencyKey || Date.now())}:${kind}`,
      createdBy: actorId
    });
    jobs.push({ kind, job: result.job });
  }
  return { task: { ...task, title: facts.skuName, sku: facts.skuName }, jobs };
}

async function selectSkuImageResults(taskId, versionIds) {
  const ids = [...new Set(Array.isArray(versionIds) ? versionIds.map(String) : [])];
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task || task.workflowType !== "sku_image") fail(404, "NOT_FOUND", "SKU image task was not found");
  const versions = ids.map((id) => db.generatedVersions.find((item) => item.id === id && item.taskId === taskId)).filter(Boolean);
  if (versions.length !== ids.length) fail(400, "VALIDATION_ERROR", "Selections must belong to the SKU image task");
  const texture = versions.filter((item) => item.imageType === "sku");
  const model = versions.filter((item) => item.imageType === "model");
  if (texture.length !== 1 || model.length > 1 || texture.length + model.length !== versions.length) {
    fail(400, "VALIDATION_ERROR", "Select exactly one texture result and at most one model result");
  }
  return versionService.selectVersions(ids);
}

module.exports = { generateSkuImages, prefillSkuImage, selectSkuImageResults };
