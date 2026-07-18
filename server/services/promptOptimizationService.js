const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { normalizeProductFacts } = require("./productFacts");
const { requiredFactValues, validatePromptPreflight, validateSelectedSlots } = require("./temuSlotCatalog");
const promptAgent = require("../agents/temuPromptAgent");
const generationService = require("./generationService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { buildFactRegistry } = require("./promptFactRegistry");
const { routeSlots } = require("./promptSlotRouter");
const { getSlotSkill } = require("./temuSlotSkills");
const { compilePromptItem } = require("./promptCompiler");
const { validateCompiledSuite } = require("./promptQualityGate");
const { failedPlanningRun, readyPlanningRun, sanitizeAgentMeta } = require("./promptPlanningRun");
const { validateCreativeIr } = require("../agents/creativeIrValidator");
const { sanitizePromptInput } = require("./promptInputSafety");
const { getPromptAgentReadiness } = require("../config/providerReadiness");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validation(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function assertEnglishCopy(value) {
  if (!value || /[^\x00-\x7F]/.test(value)) throw validation("englishAdCopy must contain English text only");
}

function assertPromptPreservesFacts(prompt, facts, requiredLockedFacts = facts.lockedText) {
  if (!prompt) throw validation("chinesePrompt is required");
  const missingLockedText = requiredLockedFacts.filter((value) => !prompt.includes(value));
  if (missingLockedText.length) throw validation("chinesePrompt must retain locked facts", { missingLockedText });
  const allowedSkuIds = new Set(facts.skus.map((sku) => sku.id));
  const mentionedSkuIds = [...prompt.matchAll(/\b([A-Za-z0-9_-]+)\s*色号/g)].map((match) => match[1]);
  const unknownSkuIds = mentionedSkuIds.filter((id) => !allowedSkuIds.has(id));
  if (unknownSkuIds.length) throw validation("chinesePrompt contains an unregistered SKU or color", { unknownSkuIds });
}

async function createPromptOptimization(input = {}, actorId = "local-user") {
  const safeInput = sanitizePromptInput(input);
  const factsSnapshot = normalizeProductFacts(safeInput.productFacts);
  const slots = validateSelectedSlots(safeInput.selectedSlotIds, factsSnapshot);
  const taskId = text(safeInput.taskId);
  if (!taskId) throw validation("taskId is required");
  const database = await readDatabase();
  if (!database.tasks.some((task) => task.id === taskId)) throw createHttpError(404, "NOT_FOUND", "Task was not found");
  const standardAssets = factsSnapshot.sourceAssetIds.filter((assetId) => (
    database.assets.some((asset) => asset.id === assetId && asset.taskId === taskId)
  ));
  if (standardAssets.length !== factsSnapshot.sourceAssetIds.length) {
    throw validation("Every standard asset must belong to the task");
  }
  const styleReferenceAssetIds = [...new Set((safeInput.styleReferenceAssetIds || []).map(text).filter(Boolean))];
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
    visualStyle: text(safeInput.visualStyle),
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
  const sameStrings = (left, right) => (
    Array.isArray(left)
    && left.length === right.length
    && [...left].sort().every((value, index) => value === [...right].sort()[index])
  );
  const expected = plan.selectedSlotIds;
  if (!Array.isArray(proposals) || proposals.length !== expected.length) throw validation("Agent must return one item per selected slot");
  if (new Set(proposals.map((item) => item.slotId)).size !== expected.length) throw validation("Agent returned duplicate slot ids");
  for (const item of proposals) {
    if (!expected.includes(item.slotId)) throw validation("Agent returned an unknown slot id", { slotId: item.slotId });
    validateSelectedSlots([item.slotId], plan.factsSnapshot);
    const requiredLockedFacts = buildFactRegistry(plan.factsSnapshot).facts
      .filter((fact) => fact.lockLevel === "exact")
      .map((fact) => fact.value);
    assertEnglishCopy(text(item.englishAdCopy));
    assertPromptPreservesFacts(text(item.chinesePrompt), plan.factsSnapshot, requiredLockedFacts);
    if (!sameStrings(item.lockedFacts, requiredLockedFacts)) {
      throw validation("Agent must return the exact locked facts", { slotId: item.slotId });
    }
    if (!sameStrings(item.standardAssetIds, plan.factsSnapshot.sourceAssetIds)) {
      throw validation("Agent must retain every standard product asset", { slotId: item.slotId });
    }
    if (!sameStrings(item.styleReferenceAssetIds, plan.styleReferenceAssetIds)) {
      throw validation("Agent must retain the plan style reference assets", { slotId: item.slotId });
    }
  }
}

async function generatePlanItems(planId, actorId = "local-user") {
  const db = await readDatabase();
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  if (plan.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed plans cannot be regenerated");
  const slots = validateSelectedSlots(plan.selectedSlotIds, plan.factsSnapshot);
  const standardAssets = plan.factsSnapshot.sourceAssetIds
    .map((assetId) => db.assets.find((asset) => asset.id === assetId))
    .filter(Boolean);
  const styleReferenceAssets = plan.styleReferenceAssetIds
    .map((assetId) => db.assets.find((asset) => asset.id === assetId))
    .filter(Boolean);
  validatePromptPreflight({
    facts: plan.factsSnapshot,
    slotIds: plan.selectedSlotIds,
    standardAssets,
    providerReadiness: getPromptAgentReadiness()
  });
  const startedAt = new Date().toISOString();
  let failureStage = "planning";
  try {
    const registry = buildFactRegistry(plan.factsSnapshot);
    const routes = routeSlots(plan.selectedSlotIds);
    const plannedIds = new Set([...routes.planner, ...routes.hybrid]);
    const plannerSlots = slots.filter((slot) => plannedIds.has(slot.id));
    const result = plannerSlots.length ? await promptAgent.planSlots({
      facts: plan.factsSnapshot,
      factRegistry: registry,
      slots: plannerSlots,
      standardAssets,
      styleReferenceAssets,
      styleReferenceAssetIds: plan.styleReferenceAssetIds,
      visualStyle: plan.visualStyle
    }) : {
      items: [],
      meta: { provider: "deterministic", requestedModel: "none", resolvedModel: "none", providerLatencyMs: 0, usage: { available: false }, finishReason: null }
    };
    if (!Array.isArray(result.items) || result.items.length !== plannerSlots.length) {
      throw validation("Planner must return exactly one Creative IR item per routed slot", {
        expected: plannerSlots.length,
        received: Array.isArray(result.items) ? result.items.length : null
      });
    }
    failureStage = "schema";
    validateCreativeIr(result.items, plannerSlots, registry);
    const creativeBySlot = new Map(result.items.map((item) => [item.slotId, item]));
    if (creativeBySlot.size !== result.items.length || plannerSlots.some((slot) => !creativeBySlot.has(slot.id))) {
      throw validation("Planner returned duplicate or unknown Creative IR slot ids");
    }
    const assetManifestInput = [
      ...standardAssets.map((asset, index) => ({ assetId: asset.id, role: "product_identity", order: index })),
      ...styleReferenceAssets.map((asset, index) => ({ assetId: asset.id, role: "style_reference", order: standardAssets.length + index }))
    ];
    failureStage = "compile";
    const packages = slots.map((slot) => compilePromptItem({
      facts: plan.factsSnapshot,
      registry,
      skill: getSlotSkill(slot.id),
      constraints: { platform: "TEMU", visualStyle: plan.visualStyle, approvedCopy: {} },
      creativeIr: creativeBySlot.get(slot.id) || null,
      assets: assetManifestInput
    }));
    failureStage = "quality";
    validateCompiledSuite(packages);
    const now = new Date().toISOString();
    const priorItems = db.promptOptimizationItems.filter((item) => item.planId === planId);
    const priorBySlot = new Map(priorItems.map((item) => [item.slotId, item]));
    const exactFacts = registry.facts.filter((fact) => fact.lockLevel === "exact").map((fact) => fact.value);
    const items = packages.map((executionPackage) => {
      const previous = priorBySlot.get(executionPackage.slotId);
      const promptVersion = previous ? previous.promptVersion + 1 : 1;
      const promptRevisions = [...(previous?.promptRevisions || []), { version: promptVersion, chinesePrompt: executionPackage.renderedPromptText, actorId, createdAt: now }];
      return {
        id: previous?.id || createId("prompt_item"),
        planId,
        taskId: plan.taskId,
        ...executionPackage,
        chinesePrompt: executionPackage.renderedPromptText,
        negativePrompt: executionPackage.negativeInstructions.map((item) => item.text).join("，"),
        lockedFacts: [...new Set(exactFacts)],
        standardAssetIds: executionPackage.assetManifest.filter((asset) => asset.role === "product_identity").map((asset) => asset.assetId),
        styleReferenceAssetIds: executionPackage.assetManifest.filter((asset) => asset.role === "style_reference").map((asset) => asset.assetId),
        promptVersion,
        promptRevisions,
        status: "review",
        createdAt: previous?.createdAt || now,
        updatedAt: now
      };
    });
    const run = readyPlanningRun({ meta: result.meta, items: packages, startedAt, completedAt: now });
    const updatedPlan = { ...plan, status: "planned", agentRun: sanitizeAgentMeta(result.meta), versionBundle: packages[0]?.versions || null, planningRuns: [run, ...(plan.planningRuns || [])], updatedAt: now };
    await updateDatabase((current) => appendAuditLog({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item),
      promptOptimizationItems: [...items, ...current.promptOptimizationItems.filter((item) => item.planId !== planId)]
    }, {
      actorId,
      action: "prompt_optimization.planned",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: { itemCount: items.length, planningRunId: run.id },
      createdAt: now
    }));
    return { plan: updatedPlan, items };
  } catch (error) {
    const now = new Date().toISOString();
    const run = failedPlanningRun({ error, stage: failureStage, startedAt, completedAt: now });
    await updateDatabase((current) => ({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? { ...item, planningRuns: [run, ...(item.planningRuns || [])], updatedAt: now } : item)
    }));
    if (error?.code) throw error;
    throw validation(error.message || "Prompt planning failed");
  }
}

async function savePlanItemPrompt(itemId, input = {}, actorId = "local-user") {
  const prompt = text(input.chinesePrompt);
  let updated;
  await updateDatabase((db) => {
    const item = db.promptOptimizationItems.find((candidate) => candidate.id === itemId);
    if (!item) throw createHttpError(404, "NOT_FOUND", "Prompt optimization item was not found");
    const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
    if (plan?.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed prompts cannot be edited");
    const slot = validateSelectedSlots([item.slotId], plan.factsSnapshot)[0];
    const requiredLockedFacts = [...new Set([
      ...plan.factsSnapshot.lockedText,
      ...requiredFactValues(slot, plan.factsSnapshot)
    ])];
    assertPromptPreservesFacts(prompt, plan.factsSnapshot, requiredLockedFacts);
    const now = new Date().toISOString();
    const promptVersion = item.promptVersion + 1;
    updated = {
      ...item,
      chinesePrompt: prompt,
      renderedPromptText: prompt,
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
  const baseIdempotencyKey = `prompt-item:${item.id}:${item.promptVersion}`;
  const previousAttempts = db.generationJobs.filter((job) => (
    job.promptOptimizationItemId === item.id && String(job.idempotencyKey || "").startsWith(baseIdempotencyKey)
  )).length;
  const idempotencyKey = input.regenerate
    ? `${baseIdempotencyKey}:attempt:${previousAttempts + 1}`
    : baseIdempotencyKey;
  return generationService.createGenerationJob(item.taskId, {
    requestedCount: 1,
    imageType: item.slotId,
    inputAssetIds: item.standardAssetIds,
    prompt: {
      userPrompt: `${item.chinesePrompt}\n图片内必须逐字使用以下英文广告文案，不得翻译、改写、增删或替换：${item.englishAdCopy}`,
      negativePrompt: item.negativePrompt,
      preservedElements: item.lockedFacts,
      assistScopes: ["temu_prompt_optimization"]
    },
    modelConfig: {
      ...input.modelConfig,
      provider: input.modelConfig?.provider || process.env.AI_PROVIDER || "mock"
    },
    idempotencyKey,
    canvasSlotId: item.id,
    promptOptimizationItemId: item.id,
    createdBy: actorId
  });
}

async function startCompiledItemGeneration(itemId, input = {}, actorId = "local-user") {
  const db = await readDatabase();
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === itemId);
  if (!item) throw createHttpError(404, "NOT_FOUND", "Prompt optimization item was not found");
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.status !== "confirmed") throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before generation");
  const registry = buildFactRegistry(plan.factsSnapshot);
  const currentPackage = compilePromptItem({
    facts: plan.factsSnapshot,
    registry,
    skill: getSlotSkill(item.slotId),
    constraints: { platform: "TEMU", visualStyle: plan.visualStyle, approvedCopy: {} },
    creativeIr: item.creativePlan,
    assets: item.assetManifest,
    versions: item.versions
  });
  if (JSON.stringify(currentPackage.versions) !== JSON.stringify(item.versions) || currentPackage.inputFingerprint !== item.inputFingerprint) {
    throw createHttpError(409, "PROMPT_PLAN_STALE", "Product facts or prompt constraints changed after compilation");
  }
  const baseIdempotencyKey = `prompt-item:${item.id}:${item.promptVersion}`;
  const previousAttempts = db.generationJobs.filter((job) => job.promptOptimizationItemId === item.id && String(job.idempotencyKey || "").startsWith(baseIdempotencyKey)).length;
  const idempotencyKey = input.regenerate ? `${baseIdempotencyKey}:attempt:${previousAttempts + 1}` : baseIdempotencyKey;
  return generationService.createGenerationJob(item.taskId, {
    requestedCount: 1,
    imageType: item.slotId,
    inputAssetIds: item.assetManifest.map((asset) => asset.assetId),
    prompt: {
      userPrompt: item.renderedPromptText,
      renderedPromptText: item.renderedPromptText,
      negativeInstructions: item.negativeInstructions,
      assetManifest: item.assetManifest,
      inputFingerprint: item.inputFingerprint,
      negativePrompt: item.negativePrompt,
      preservedElements: item.lockedFacts,
      assistScopes: ["temu_prompt_optimization"]
    },
    modelConfig: { ...input.modelConfig, provider: input.modelConfig?.provider || process.env.AI_PROVIDER || "mock" },
    idempotencyKey,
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
  startItemGeneration: startCompiledItemGeneration
};
