const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { normalizeProductFacts } = require("./productFacts");
const { validateSelectedSlots } = require("./temuSlotCatalog");
const promptAgent = require("../agents/temuPromptAgent");
const generationService = require("./generationService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validation(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function assertEnglishCopy(value) {
  if (!value || /[^\x00-\x7F]/.test(value)) throw validation("englishAdCopy must contain English text only");
}

function assertPromptPreservesFacts(prompt, facts) {
  if (!prompt) throw validation("chinesePrompt is required");
  const missingLockedText = facts.lockedText.filter((value) => !prompt.includes(value));
  if (missingLockedText.length) throw validation("chinesePrompt must retain locked facts", { missingLockedText });
  const allowedSkuIds = new Set(facts.skus.map((sku) => sku.id));
  const mentionedSkuIds = [...prompt.matchAll(/\b([A-Za-z0-9_-]+)\s*色号/g)].map((match) => match[1]);
  const unknownSkuIds = mentionedSkuIds.filter((id) => !allowedSkuIds.has(id));
  if (unknownSkuIds.length) throw validation("chinesePrompt contains an unregistered SKU or color", { unknownSkuIds });
}

async function createPromptOptimization(input = {}, actorId = "local-user") {
  const factsSnapshot = normalizeProductFacts(input.productFacts);
  const slots = validateSelectedSlots(input.selectedSlotIds, factsSnapshot);
  const taskId = text(input.taskId);
  if (!taskId) throw validation("taskId is required");
  const database = await readDatabase();
  if (!database.tasks.some((task) => task.id === taskId)) throw createHttpError(404, "NOT_FOUND", "Task was not found");
  const standardAssets = factsSnapshot.sourceAssetIds.filter((assetId) => (
    database.assets.some((asset) => asset.id === assetId && asset.taskId === taskId)
  ));
  if (standardAssets.length !== factsSnapshot.sourceAssetIds.length) {
    throw validation("Every standard asset must belong to the task");
  }
  const styleReferenceAssetIds = [...new Set((input.styleReferenceAssetIds || []).map(text).filter(Boolean))];
  if (styleReferenceAssetIds.some((assetId) => !database.assets.some((asset) => asset.id === assetId && asset.taskId === taskId))) {
    throw validation("Every style reference asset must belong to the task");
  }
  const now = new Date().toISOString();
  const plan = {
    id: createId("prompt_plan"),
    taskId,
    platform: "TEMU",
    factsSnapshot,
    selectedSlotIds: slots.map((slot) => slot.id),
    styleReferenceAssetIds,
    visualStyle: text(input.visualStyle),
    status: "draft",
    createdBy: actorId,
    createdAt: now,
    updatedAt: now
  };
  await updateDatabase((db) => appendAuditLog({
    ...db,
    promptOptimizationPlans: [plan, ...db.promptOptimizationPlans]
  }, {
    actorId,
    action: "prompt_optimization.created",
    entityType: "promptOptimizationPlan",
    entityId: plan.id,
    metadata: { taskId: plan.taskId, selectedSlotIds: plan.selectedSlotIds },
    createdAt: now
  }));
  return { plan, items: [] };
}

function validateAgentItems(plan, proposals) {
  const expected = plan.selectedSlotIds;
  if (!Array.isArray(proposals) || proposals.length !== expected.length) throw validation("Agent must return one item per selected slot");
  if (new Set(proposals.map((item) => item.slotId)).size !== expected.length) throw validation("Agent returned duplicate slot ids");
  for (const item of proposals) {
    if (!expected.includes(item.slotId)) throw validation("Agent returned an unknown slot id", { slotId: item.slotId });
    assertEnglishCopy(text(item.englishAdCopy));
    assertPromptPreservesFacts(text(item.chinesePrompt), plan.factsSnapshot);
  }
}

async function generatePlanItems(planId, actorId = "local-user") {
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  if (plan.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed plans cannot be regenerated");
  const slots = validateSelectedSlots(plan.selectedSlotIds, plan.factsSnapshot);
  const result = await promptAgent.planSlots({
    facts: plan.factsSnapshot,
    slots,
    styleReferenceAssetIds: plan.styleReferenceAssetIds,
    visualStyle: plan.visualStyle
  });
  validateAgentItems(plan, result.items);
  const now = new Date().toISOString();
  const items = result.items.map((proposal) => ({
    id: createId("prompt_item"),
    planId,
    taskId: plan.taskId,
    ...proposal,
    promptVersion: 1,
    promptRevisions: [{ version: 1, chinesePrompt: proposal.chinesePrompt, actorId, createdAt: now }],
    status: "review",
    createdAt: now,
    updatedAt: now
  }));
  const updatedPlan = { ...plan, status: "planned", updatedAt: now };
  await updateDatabase((current) => appendAuditLog({
    ...current,
    promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item),
    promptOptimizationItems: [...items, ...current.promptOptimizationItems.filter((item) => item.planId !== planId)]
  }, {
    actorId,
    action: "prompt_optimization.planned",
    entityType: "promptOptimizationPlan",
    entityId: planId,
    metadata: { itemCount: items.length },
    createdAt: now
  }));
  return { plan: updatedPlan, items };
}

async function savePlanItemPrompt(itemId, input = {}, actorId = "local-user") {
  const prompt = text(input.chinesePrompt);
  let updated;
  await updateDatabase((db) => {
    const item = db.promptOptimizationItems.find((candidate) => candidate.id === itemId);
    if (!item) throw createHttpError(404, "NOT_FOUND", "Prompt optimization item was not found");
    const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
    if (plan?.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed prompts cannot be edited");
    assertPromptPreservesFacts(prompt, plan.factsSnapshot);
    const now = new Date().toISOString();
    const promptVersion = item.promptVersion + 1;
    updated = {
      ...item,
      chinesePrompt: prompt,
      promptVersion,
      promptRevisions: [...item.promptRevisions, { version: promptVersion, chinesePrompt: prompt, actorId, createdAt: now }],
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      promptOptimizationItems: db.promptOptimizationItems.map((candidate) => candidate.id === itemId ? updated : candidate)
    }, {
      actorId,
      action: "prompt_optimization.revised",
      entityType: "promptOptimizationItem",
      entityId: itemId,
      metadata: { promptVersion },
      createdAt: now
    });
  });
  return updated;
}

async function confirmPlan(planId, actorId = "local-user") {
  let updated;
  await updateDatabase((db) => {
    const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
    if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
    const items = db.promptOptimizationItems.filter((item) => item.planId === planId);
    if (items.length !== plan.selectedSlotIds.length || items.some((item) => !text(item.chinesePrompt))) {
      throw createHttpError(409, "PLAN_INCOMPLETE", "Every selected slot requires a prompt before confirmation");
    }
    const now = new Date().toISOString();
    updated = { ...plan, status: "confirmed", confirmedAt: now, updatedAt: now };
    return appendAuditLog({
      ...db,
      promptOptimizationPlans: db.promptOptimizationPlans.map((item) => item.id === planId ? updated : item)
    }, {
      actorId,
      action: "prompt_optimization.confirmed",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: { itemCount: items.length },
      createdAt: now
    });
  });
  return updated;
}

async function getPromptOptimization(planId) {
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  const items = db.promptOptimizationItems.filter((item) => item.planId === planId);
  const itemIds = new Set(items.map((item) => item.id));
  return {
    plan,
    items,
    verificationReports: db.verificationReports.filter((report) => itemIds.has(report.promptOptimizationItemId))
  };
}

async function startItemGeneration(itemId, input = {}, actorId = "local-user") {
  const db = await readDatabase();
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === itemId);
  if (!item) throw createHttpError(404, "NOT_FOUND", "Prompt optimization item was not found");
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.status !== "confirmed") {
    throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before generation");
  }
  return generationService.createGenerationJob(item.taskId, {
    requestedCount: 1,
    imageType: item.slotId,
    inputAssetIds: item.standardAssetIds,
    prompt: {
      userPrompt: item.chinesePrompt,
      negativePrompt: item.negativePrompt,
      preservedElements: item.lockedFacts,
      assistScopes: ["temu_prompt_optimization"]
    },
    modelConfig: input.modelConfig,
    idempotencyKey: `prompt-item:${item.id}:${item.promptVersion}`,
    canvasSlotId: item.id,
    promptOptimizationItemId: item.id,
    createdBy: actorId
  });
}

module.exports = {
  confirmPlan,
  createPromptOptimization,
  generatePlanItems,
  getPromptOptimization,
  savePlanItemPrompt,
  startItemGeneration
};
