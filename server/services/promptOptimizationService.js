const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { normalizeProductFacts } = require("./productFacts");
const { requiredFactValues, validatePromptPreflight, validateSelectedSlots } = require("./temuSlotCatalog");
const promptAgent = require("../agents/temuPromptAgent");
const generationService = require("./generationService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { findTaskForAccess, normalizeActor, ownershipInconsistent } = require("./workspaceAccessService");
const { buildFactRegistry } = require("./promptFactRegistry");
const { routeSlots } = require("./promptSlotRouter");
const { getSlotSkill } = require("./temuSlotSkills");
const { compilePromptItem } = require("./promptCompiler");
const { validateCompiledSuite } = require("./promptQualityGate");
const { failedPlanningRun, readyPlanningRun, sanitizeAgentMeta } = require("./promptPlanningRun");
const { validateCreativeIr, validateIdentityCreativeItem } = require("../agents/creativeIrValidator");
const { sanitizePromptInput } = require("./promptInputSafety");
const { getPromptAgentReadiness } = require("../config/providerReadiness");
const promptVisualAnalyzer = require("../agents/promptVisualAnalyzer");
const promptCopyAgent = require("../agents/promptCopyAgent");
const { validateProductIdentityIr, validateProductVisualIr, validateStyleIr } = require("../agents/visualIrValidator");
const { buildProductIdentityIr } = require("./productIdentityIr");
const { normalizePromptBrief } = require("./promptBriefNormalizer");
const { approvedCopyMap, approvedCopyMeaningMap, createClaimRegistry, reviewClaims } = require("./promptClaimRegistry");
const { appendEnglishAdCopyInstruction, buildAssetManifest, fingerprintPromptInput, generationVersionBundle, IDENTITY_CREATIVE_VERSION_BUNDLE, PROMPT_VERSION_BUNDLE, stableValue } = require("./promptExecutionPackage");
const { resolvePromptStrategy } = require("./promptStrategyRegistry");
const { buildCreativeOriginalSources } = require("./promptReviewLocalization");
const { normalizeTemuSuiteSlots } = require("./temuSuiteTemplate");
const { assertPipelineCreationEnabled, assertPipelineExecutionEnabled, getPromptPipeline, resolvePipelineVersion } = require("./promptPipelineRegistry");
const {
  appendAuditEntries,
  completedAuditEntries,
  createPromptExecution,
  failPromptStage,
  finishPromptExecution,
  skipPromptStage,
  startedAuditEntries,
  succeedPromptStage
} = require("./promptExecutionRun");
const { coordinateSuiteDiversity } = require("./creativeDiversityCoordinatorV1");
const { structureIdentityCreativeHardRequirements } = require("./identityCreativeHardRequirements");
const { resolvePlanningStyleIr } = require("./styleIrRecoveryService");
const identityCreativePlanner = require("../agents/identityCreativePlanner");
const identityCreativeLayoutPlanner = require("../agents/identityCreativeLayoutPlanner");
const { nanoNegativeInstructionTexts } = require("../providers/nanoBananaRequestCompiler");
const {
  DEFAULT_IMAGE_MODEL_ID,
  GPT_IMAGE_MODEL_ID,
  LEGACY_SUITE_IMAGE_MODEL_IDS,
  NANO_BANANA_MODEL_ID,
  TOS_GPT_IMAGE_MODEL_ID,
  TOS_GPT_IMAGE_25_MODEL_ID,
  assertSelectableImageModel
} = require("../config/imageModelCatalog");
const { assertCanonicalIdentityPromptItem, compileIdentityExecutionPackage } = require("./canonicalIdentityExecutionPackage");
const { IDENTITY_PLANNING_LEASE_MS, getIdentityPlanningLeaseMs, getPromptExecutionLeaseMs } = require("./promptExecutionLease");
const { validateConceptSet } = identityCreativePlanner;

const CURATED_TEMPLATE_LAYOUT_FAMILY = "模板驱动的差异化商业构图";
let identityPlanningClock = () => new Date();

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validation(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function normalizeReviewedObservations(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw validation("Reviewed observations must contain product and style lists", { field: "reviewedObservations" });
  }
  const normalizeList = (items, field) => {
    if (!Array.isArray(items) || items.length > 30) {
      throw validation("Reviewed observation lists may contain at most 30 lines", { field });
    }
    const lines = items.map((item, index) => {
      if (typeof item !== "string") throw validation("Reviewed observations must be text", { field: `${field}.${index}` });
      const line = item.trim();
      if (line.length > 300) throw validation("Each reviewed observation must be at most 300 characters", { field: `${field}.${index}` });
      const normalized = line.normalize("NFKC").toLowerCase();
      const instructionLike = [
        /(?:ignore|disregard|override|forget).{0,30}(?:instruction|rule|prompt|system|previous|prior)/,
        /(?:system prompt|developer message|assistant message)/,
        /(?:render|write|add|insert|include|show|generate).{0,30}(?:headline|slogan|copy|claim|text|buy now)/,
        /(?:忽略|绕过|覆盖|无视|不要遵守).{0,30}(?:规则|指令|提示词|系统|限制|之前|以上)/,
        /(?:添加|生成|写入|插入|展示|输出).{0,30}(?:标题|口号|文案|卖点|广告|文字|购买)/
      ].some((pattern) => pattern.test(normalized));
      const copyOrClaim = /(?:^|[：:])\s*(?:卖点|广告文案|标题|口号|claim|copy|headline|slogan)\s*[：:]?/i.test(normalized);
      if (instructionLike || copyOrClaim) {
        throw validation("Reviewed observations must be visual descriptions, not instructions, claims, or advertising copy", {
          field: `${field}.${index}`
        });
      }
      return line;
    }).filter(Boolean);
    if (lines.join("\n").length > 6000) throw validation("Reviewed observations are too long", { field });
    return lines;
  };
  return {
    product: normalizeList(value.product, "reviewedObservations.product"),
    style: normalizeList(value.style, "reviewedObservations.style")
  };
}

function pipelineVersionForRead(record, fallback = "legacy_v5") {
  return text(record?.pipelineVersion) || fallback;
}

function creativeInputModeForRead(record) {
  return record?.creativeInputMode === "curated_template" ? "curated_template" : "freeform";
}

function creativeRevisionForRead(record) {
  const revision = Number(record?.creativeRevision);
  return Number.isInteger(revision) && revision > 0 ? revision : 1;
}

function identityPlanningNow() {
  const now = identityPlanningClock();
  const normalized = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (!Number.isFinite(normalized.getTime())) throw new Error("Identity planning clock returned an invalid date");
  return normalized;
}

function identityPlanningClaimExpired(claim, now = identityPlanningNow()) {
  const startedAtMs = Date.parse(claim?.startedAt || "");
  return !Number.isFinite(startedAtMs)
    || now.getTime() - startedAtMs >= getIdentityPlanningLeaseMs();
}

function setIdentityPlanningClock(clock) {
  if (typeof clock !== "function") throw new TypeError("Identity planning clock must be a function");
  identityPlanningClock = clock;
}

function resetIdentityPlanningClock() {
  identityPlanningClock = () => new Date();
}

function currentPlanItems(database, plan) {
  const items = database.promptOptimizationItems.filter((item) => item.planId === plan.id);
  if (pipelineVersionForRead(plan) !== "identity_creative_v1") return items;
  const revision = creativeRevisionForRead(plan);
  return items.filter((item) => creativeRevisionForRead(item) === revision && item.status !== "stale");
}

function planForRead(plan) {
  const pipelineVersion = pipelineVersionForRead(plan);
  return {
    ...plan,
    executionLeaseMs: getPromptExecutionLeaseMs(),
    pipelineVersion,
    ...(pipelineVersion === "identity_creative_v1" ? {
      creativeRevision: creativeRevisionForRead(plan),
      identityPlanningLeaseMs: getIdentityPlanningLeaseMs()
    } : {})
  };
}

function itemForRead(item) {
  const pipelineVersion = pipelineVersionForRead(item);
  return {
    ...item,
    pipelineVersion,
    ...(pipelineVersion === "identity_creative_v1" ? { creativeRevision: creativeRevisionForRead(item) } : {})
  };
}

function generationJobForRead(job) {
  return job?.pipelineVersion ? job : { ...job, pipelineVersion: "legacy_v5" };
}

function planForAccess(db, planId, actor, mode) {
  const plan = db.promptOptimizationPlans.find((item) => item.id === planId);
  if (!plan) throw createHttpError(404, "NOT_FOUND", "Prompt optimization plan was not found");
  findTaskForAccess(db, plan.taskId, actor, mode);
  return plan;
}

function itemForAccess(db, itemId, actor, mode) {
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === itemId);
  if (!item) throw createHttpError(404, "NOT_FOUND", "Prompt optimization item was not found");
  findTaskForAccess(db, item.taskId, actor, mode);
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.taskId !== item.taskId) {
    ownershipInconsistent(actor, "Prompt item parent plan is inconsistent");
  }
  return item;
}

function recoverAbandonedPromptExecutions(executions, completedAt) {
  const leaseMs = getPromptExecutionLeaseMs();
  const nowMs = new Date(completedAt).getTime();
  const abandoned = [];
  const recovered = (executions || []).map((execution) => {
    if (execution.status !== "started") return execution;
    const startedMs = new Date(execution.startedAt).getTime();
    if (Number.isFinite(startedMs) && nowMs - startedMs < leaseMs) return execution;
    const error = Object.assign(new Error("Prompt execution lease expired before completion"), {
      code: "PROMPT_EXECUTION_ABANDONED",
      failureCategory: "timeout"
    });
    const stages = (execution.stages || []).map((stage) => stage.status === "started" ? failPromptStage(stage, error, completedAt) : stage);
    const completed = { ...execution, status: "failed", completedAt, stages };
    abandoned.push(completed);
    return completed;
  });
  return { abandoned, recovered };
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

function textStyleIr(styleText) {
  return {
    sourceType: "user_text",
    composition: { layoutFamily: text(styleText) || "干净商业视觉", visualDensity: "low", negativeSpace: "top_left" },
    camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
    lighting: { key: "左上方柔光", contrast: "medium", shadow: "柔和落地阴影" },
    palette: { dominant: ["中性商业配色"], accent: [], relationship: "遵循用户指定风格" },
    materials: [],
    typography: { hierarchy: "单一主标题", character: "现代无衬线字体" },
    graphicMotifs: [],
    sourceAssetIds: [],
    excludedIdentity: ["参考图产品", "参考图 Logo", "参考图包装文字"]
  };
}

function verifiedIdentityFacts(plan) {
  const verifiedClaims = (plan.claimRegistry || [])
    .filter((claim) => ["verified", "approved"].includes(claim.status))
    .map((claim) => claim.value);
  return {
    ...plan.factsSnapshot,
    claims: verifiedClaims,
    skuFacts: (plan.factsSnapshot.skuFacts || []).map((sku) => ({
      ...sku,
      facts: { ...sku.facts, claims: [] }
    }))
  };
}

function identityDesignerFacts(productIdentityAssetIds) {
  const normalized = normalizeProductFacts({
    productName: "__visual_identity_pending__",
    sourceAssetIds: productIdentityAssetIds
  });
  return { ...normalized, productName: "" };
}

function referenceOnlyProductIdentityIr(facts, assets, creativeBrief) {
  const productSubject = text(creativeBrief).match(/(?:^|\n)\s*产品\s*[：:]\s*([^\n。；;]+)/)?.[1]?.trim()
    || "用户指定商品主体";
  return buildProductIdentityIr({
    facts,
    identityAssets: assets,
    visualAnalysis: {
      productCount: 1,
      referenceAssets: assets.map((asset, index) => ({
        assetId: asset.id,
        role: index === 0 ? "canonical_product_identity" : "product_identity_detail",
        view: "用户选定商品参考图",
        confidence: 1
      })),
      components: [{
        componentId: "user_selected_product_subject",
        type: "product_subject_reference",
        name: productSubject,
        parentComponentId: null,
        geometry: "以参考图完整商品轮廓为准",
        proportions: "以参考图完整商品比例为准",
        material: "以参考图商品材质为准",
        color: "以参考图商品颜色为准",
        evidence: [{ assetId: assets[0].id, region: [0, 0, 1, 1], confidence: 1 }]
      }],
      relations: [],
      textAnchors: [],
      logoAnchors: [],
      colorRegions: [],
      materialRegions: [],
      visualObservations: [],
      uncertainties: []
    }
  });
}

function identityAssetIds(input, primaryField, legacyValues) {
  const supplied = Object.prototype.hasOwnProperty.call(input, primaryField)
    ? input[primaryField]
    : legacyValues;
  return [...new Set((Array.isArray(supplied) ? supplied : []).map(text).filter(Boolean))];
}

const PRODUCT_IDENTITY_ASSET_TYPES = new Set(["product_standard", "product_white_bg", "product_angle"]);

function assertIdentityAssetRoles(database, taskId, productIdentityAssetIds, creativeReferenceAssetIds) {
  if (!productIdentityAssetIds.length) {
    throw createHttpError(400, "ASSET_REQUIRED", "请至少上传一张清晰的产品白底图或产品身份图。", { field: "productIdentityAssetIds" });
  }
  const productSet = new Set(productIdentityAssetIds);
  const overlap = creativeReferenceAssetIds.filter((assetId) => productSet.has(assetId));
  if (overlap.length) {
    throw createHttpError(400, "ASSET_ROLE_MISMATCH", "同一张图片不能同时作为产品身份图和创意参考图，请移到正确上传区。", { assetIds: overlap });
  }
  const byId = new Map(database.assets.filter((asset) => asset.taskId === taskId).map((asset) => [asset.id, asset]));
  const missing = [...productIdentityAssetIds, ...creativeReferenceAssetIds].filter((assetId) => !byId.has(assetId));
  if (missing.length) {
    throw createHttpError(400, "ASSET_ROLE_MISMATCH", "图片不属于当前任务，请从产品图和创意参考图上传区重新选择。", {
      field: "identityAssets"
    });
  }
  const wrongProductRole = productIdentityAssetIds.filter((assetId) => !PRODUCT_IDENTITY_ASSET_TYPES.has(byId.get(assetId)?.type));
  const wrongReferenceRole = creativeReferenceAssetIds.filter((assetId) => byId.get(assetId)?.type !== "reference_layout");
  if (wrongProductRole.length || wrongReferenceRole.length) {
    throw createHttpError(400, "ASSET_ROLE_MISMATCH", "图片角色与上传区域不一致，请把产品图和创意参考图放回对应区域。", {
      productIdentityAssetIds: wrongProductRole,
      creativeReferenceAssetIds: wrongReferenceRole
    });
  }
}

function identityCreativeDirection(value) {
  const direction = text(value);
  if ([...direction].length > 1000) {
    throw createHttpError(400, "INPUT_TOO_LARGE", "创意方向最多 1000 个字符，请精简后重试。", { field: "userDirection", maxStringLength: 1000 });
  }
  return direction;
}

function identityConfirmationSummary(plan, items) {
  const identity = plan.productIdentityIr || {};
  const verifiedName = text(identity.verifiedFacts?.productName);
  const productNameAnchor = (identity.textAnchors || []).find((anchor) => anchor.textClassification === "product_name");
  const recognizedProduct = verifiedName
    || text(productNameAnchor?.text)
    || text(identity.components?.[0]?.name)
    || "已识别产品主体";
  const lockedIdentitySummary = [];
  for (const component of (identity.components || []).slice(0, 4)) {
    lockedIdentitySummary.push(`${text(component.name) || "产品部件"}的结构、比例、材质与颜色`);
  }
  if ((identity.relations || []).length) lockedIdentitySummary.push("真实部件之间的连接与位置关系");
  if ((identity.logoAnchors || []).length) lockedIdentitySummary.push("Logo 的外观、颜色、比例与位置");
  if ((identity.textAnchors || []).length) lockedIdentitySummary.push("包装文字的字形、内容与位置");
  if ((identity.colorRegions || []).length) lockedIdentitySummary.push("产品关键区域的真实颜色");
  if ((identity.materialRegions || []).length) lockedIdentitySummary.push("产品关键区域的真实材质与表面质感");
  const slotLabels = {
    hero: "主图", usage_scene: "使用场景", multi_angle: "多角度", ambient_scene: "氛围场景",
    model: "模特图", core_selling_point: "卖点图", product_detail: "产品细节", comparison: "对比图",
    dimensions: "尺寸图", specification_table: "规格图", sku_series: "系列图", usage_advice: "使用建议",
    purchase_guide: "收尾图"
  };
  const readableCreativeValues = {
    iconic_asymmetry: "不对称主视觉", structured_callouts: "结构化信息区", human_interaction: "真实互动构图",
    cropped_detail: "材质细节特写", distributed_system: "多元素分布构图", technical_diagram: "多角度说明构图",
    front_three_quarter: "正面三分之四视角", side: "侧面视角", eye_level: "平视", top_down: "俯拍",
    low_angle: "低机位", multiple: "多角度组合", controlled_studio: "可控棚拍场景", technical_workspace: "精密工作台场景",
    real_use_context: "真实使用场景", material_context: "材质氛围场景", graphic_environment: "图形化场景", neutral_field: "中性纯净背景",
    sculpted_key: "塑形主光", crisp_directional: "清晰方向光", natural_window: "自然窗光", grazing_light: "掠射质感光",
    soft_ambient: "柔和环境光", even_documentary: "均匀记录光"
  };
  const creativeDirections = items.map((item, index) => {
    const assignment = item.diversityAssignment || item.creativePlan?.diversityAssignment || {};
    const concept = (plan.conceptSet?.concepts || []).find((candidate) => candidate.conceptId === item.conceptId)
      || plan.conceptSet?.concepts?.[0];
    const parts = [assignment.compositionFamily, assignment.viewAngle, assignment.environment, assignment.light]
      .map((value) => readableCreativeValues[text(value)]).filter(Boolean);
    const conceptLead = text(concept?.bigIdea);
    return `第 ${index + 1} 张·${slotLabels[item.slotType] || item.slotType || "创意图"}：${[conceptLead, ...parts].filter(Boolean).join("；") || "按产品特征设计独立构图"}`;
  });
  return {
    recognizedProduct,
    identityAssetCount: identity.referenceAssets?.length || plan.factsSnapshot?.sourceAssetIds?.length || 0,
    creativeReferenceCount: plan.styleReferenceAssetIds?.length || 0,
    plannedImageCount: items.length,
    creativeDirections,
    lockedIdentitySummary: [...new Set(lockedIdentitySummary)].slice(0, 8)
  };
}

function assertPromptContractCompatible(item) {
  const requiredVersions = {
    compilerVersion: PROMPT_VERSION_BUNDLE.compilerVersion,
    creativeSchemaVersion: PROMPT_VERSION_BUNDLE.creativeSchemaVersion
  };
  const storedVersions = {
    compilerVersion: item.versions?.compilerVersion || null,
    creativeSchemaVersion: item.versions?.creativeSchemaVersion || null
  };
  const issues = Object.keys(requiredVersions)
    .filter((field) => storedVersions[field] !== requiredVersions[field])
    .map((field) => ({ field: `versions.${field}`, issueType: "version", expected: requiredVersions[field], actual: storedVersions[field] }));
  if (issues.length) {
    throw createHttpError(409, "PROMPT_CONTRACT_VERSION_INCOMPATIBLE", "Prompt 契约版本已更新，请重新生成并确认整套 Prompt 后再生图。", {
      itemId: item.id,
      action: "replan",
      requiredVersions,
      storedVersions,
      issues
    });
  }
}

async function createPromptOptimization(input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const safeInput = sanitizePromptInput(input);
  const pipelineVersion = assertPipelineCreationEnabled(resolvePipelineVersion(safeInput));
  const creativeInputMode = pipelineVersion === "identity_creative_v1"
    ? creativeInputModeForRead(safeInput)
    : "freeform";
  const taskId = text(safeInput.taskId);
  const preparationKey = text(safeInput.preparationKey);
  if (!taskId) throw validation("taskId is required");
  const database = await readDatabase();
  findTaskForAccess(database, taskId, actor, "write");
  const requestedIdentityAssetIds = pipelineVersion === "identity_creative_v1"
    ? identityAssetIds(safeInput, "productIdentityAssetIds", safeInput.productFacts?.sourceAssetIds)
    : [];
  const requestedCreativeReferenceAssetIds = pipelineVersion === "identity_creative_v1"
    ? identityAssetIds(safeInput, "creativeReferenceAssetIds", safeInput.styleReferenceAssetIds)
    : [];
  if (pipelineVersion === "identity_creative_v1") {
    assertIdentityAssetRoles(database, taskId, requestedIdentityAssetIds, requestedCreativeReferenceAssetIds);
  }
  const factsSnapshot = pipelineVersion === "identity_creative_v1"
    ? identityDesignerFacts(requestedIdentityAssetIds)
    : normalizeProductFacts(safeInput.productFacts);
  const suiteSlots = normalizeTemuSuiteSlots(safeInput, factsSnapshot);
  const standardAssets = factsSnapshot.sourceAssetIds.filter((assetId) => (
    database.assets.some((asset) => asset.id === assetId && asset.taskId === taskId)
  ));
  if (standardAssets.length !== factsSnapshot.sourceAssetIds.length) {
    throw validation("Every standard asset must belong to the task");
  }
  const styleReferenceAssetIds = pipelineVersion === "identity_creative_v1"
    ? requestedCreativeReferenceAssetIds
    : [...new Set((safeInput.styleReferenceAssetIds || []).map(text).filter(Boolean))];
  if (styleReferenceAssetIds.some((assetId) => !database.assets.some((asset) => asset.id === assetId && asset.taskId === taskId))) {
    throw validation("Every style reference asset must belong to the task");
  }
  const userDirection = pipelineVersion === "identity_creative_v1" ? identityCreativeDirection(safeInput.userDirection) : "";
  const directTemplatePlanning = pipelineVersion === "identity_creative_v1" && creativeInputMode === "curated_template";
  const standardAssetRecords = standardAssets.map((assetId) => database.assets.find((asset) => asset.id === assetId && asset.taskId === taskId));
  const directProductIdentityIr = directTemplatePlanning
    ? referenceOnlyProductIdentityIr(factsSnapshot, standardAssetRecords, userDirection)
    : null;
  const directStyleIr = directTemplatePlanning
    ? validateStyleIr(textStyleIr(CURATED_TEMPLATE_LAYOUT_FAMILY), [])
    : null;
  const classicVisualStyle = pipelineVersion === "identity_creative_v1" ? "" : safeInput.visualStyle;
  const now = new Date().toISOString();
  const brief = normalizePromptBrief({
    platform: "TEMU",
    category: safeInput.category,
    appearanceText: safeInput.appearanceText,
    claims: factsSnapshot.claims,
    visualStyle: classicVisualStyle,
    preserve: safeInput.preserve,
    forbid: safeInput.forbid
  });
  if (pipelineVersion === "identity_creative_v1") {
    const structuredHardRequirements = structureIdentityCreativeHardRequirements({
      planDirection: brief.appearanceText,
      preserve: brief.preserve,
      forbid: brief.forbid
    });
    brief.forbid = structuredHardRequirements.merged.forbidden || [];
  }
  const preparationFingerprint = preparationKey ? fingerprintPromptInput({
    pipelineVersion,
    ...(creativeInputMode === "curated_template" ? { creativeInputMode } : {}),
    taskId,
    factsSnapshot,
    suiteSlots,
    styleReferenceAssetIds,
    visualStyle: text(classicVisualStyle),
    userDirection,
    brief
  }) : "";
  const groupedClaimCandidates = (factsSnapshot.skuFacts || []).flatMap((sku) => {
    const identity = [sku?.skuCode, sku?.label].map(text).filter(Boolean).join(" | ") || text(sku?.skuId);
    return (sku?.facts?.claims || []).map((claim) => `SKU ${identity} · claims: ${text(claim)}`).filter((claim) => !claim.endsWith(": "));
  });
  const plan = {
    id: createId("prompt_plan"),
    ...(preparationKey ? { preparationKey, preparationFingerprint } : {}),
    pipelineVersion,
    creativeInputMode,
    taskId,
    platform: "TEMU",
    factsSnapshot,
    suiteSlots,
    selectedSlotIds: suiteSlots.map((slot) => slot.slotType),
    styleReferenceAssetIds,
    visualStyle: text(classicVisualStyle),
    ...(pipelineVersion === "identity_creative_v1" ? { userDirection, creativeRevision: 1, confirmationSummary: null } : {}),
    brief,
    claimRegistry: createClaimRegistry([...brief.claimCandidates, ...groupedClaimCandidates]),
    productVisualIr: null,
    ...(directProductIdentityIr ? { productIdentityIr: directProductIdentityIr } : {}),
    styleIr: directStyleIr,
    analysisRun: null,
    analysisRuns: [],
    promptExecutions: [],
    status: directTemplatePlanning ? "analyzed" : "draft",
    createdBy: actor.id,
    createdAt: now,
    updatedAt: now
  };
  let storedPlan = plan;
  let replayed = false;
  await updateDatabase((db) => {
    let existing = preparationKey && db.promptOptimizationPlans.find((candidate) => (
      candidate.taskId === taskId && candidate.preparationKey === preparationKey
    ));
    const historicalCandidates = !existing && preparationKey === taskId
      ? db.promptOptimizationPlans.filter((candidate) => candidate.taskId === taskId && !candidate.preparationKey)
      : [];
    const historicalMatches = historicalCandidates.filter((candidate) => fingerprintPromptInput({
      pipelineVersion: pipelineVersionForRead(candidate),
      ...(creativeInputModeForRead(candidate) === "curated_template" ? { creativeInputMode: "curated_template" } : {}),
      taskId: candidate.taskId,
      factsSnapshot: candidate.factsSnapshot,
      suiteSlots: candidate.suiteSlots,
      styleReferenceAssetIds: candidate.styleReferenceAssetIds,
      visualStyle: text(candidate.visualStyle),
      userDirection: text(candidate.userDirection),
      brief: candidate.brief
    }) === preparationFingerprint).sort((left, right) => (
      String(right.updatedAt || right.createdAt || "").localeCompare(String(left.updatedAt || left.createdAt || ""))
    ));
    const adoptHistorical = historicalMatches[0] || null;
    if (!existing && historicalCandidates.length && !adoptHistorical) {
      throw createHttpError(409, "PROMPT_PREPARATION_IDEMPOTENCY_CONFLICT", "Historical Prompt preparation has different input");
    }
    if (adoptHistorical) {
      existing = { ...adoptHistorical, preparationKey, preparationFingerprint, updatedAt: now };
    }
    if (existing) {
      if (existing.preparationFingerprint !== preparationFingerprint) {
        throw createHttpError(409, "PROMPT_PREPARATION_IDEMPOTENCY_CONFLICT", "Prompt preparation identity was already used with different input");
      }
      storedPlan = existing;
      replayed = true;
      if (!adoptHistorical) return db;
      return {
        ...db,
        promptOptimizationPlans: db.promptOptimizationPlans.map((candidate) => (
          candidate.id === existing.id ? existing : candidate
        ))
      };
    }
    return appendAuditLog({
      ...db,
      promptOptimizationPlans: [plan, ...db.promptOptimizationPlans]
    }, {
      actorId: actor.id,
      action: "prompt_optimization.created",
      entityType: "promptOptimizationPlan",
      entityId: plan.id,
      metadata: { taskId: plan.taskId, selectedSlotIds: plan.selectedSlotIds },
      createdAt: now
    });
  });
  return { plan: planForRead(storedPlan), items: [], replayed };
}

async function analyzePromptOptimization(planId, actorInput) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  const plan = planForAccess(db, planId, actor, "write");
  assertPipelineExecutionEnabled(pipelineVersionForRead(plan));
  if (["confirmed", "planned"].includes(plan.status)) throw createHttpError(409, "PLAN_ALREADY_PLANNED", "Planned or confirmed prompts cannot be re-analyzed");
  const standardAssets = plan.factsSnapshot.sourceAssetIds.map((assetId) => db.assets.find((asset) => asset.id === assetId && asset.taskId === plan.taskId)).filter(Boolean);
  const styleReferenceAssets = plan.styleReferenceAssetIds.map((assetId) => db.assets.find((asset) => asset.id === assetId && asset.taskId === plan.taskId)).filter(Boolean);
  if (standardAssets.length !== plan.factsSnapshot.sourceAssetIds.length) {
    throw createHttpError(400, "ASSET_REQUIRED", "Every product identity asset must remain available before visual analysis");
  }
  const startedAt = new Date().toISOString();
  const execution = createPromptExecution({
    kind: "analysis",
    startedAt,
    stages: [
      { stage: "product_visual_analysis", role: "visual_analyzer" },
      { stage: "style_analysis", role: styleReferenceAssets.length ? "visual_analyzer" : "deterministic" },
      { stage: "copy_suggestions", role: "copy_agent" }
    ]
  });
  const auditContext = { actorId, planId, taskId: plan.taskId };
  await updateDatabase((current) => {
    const currentPlan = planForAccess(current, planId, actor, "write");
    if (["confirmed", "planned"].includes(currentPlan.status)) throw createHttpError(409, "PLAN_ALREADY_PLANNED", "Planned or confirmed prompts cannot be re-analyzed");
    const recovery = recoverAbandonedPromptExecutions(currentPlan?.promptExecutions, startedAt);
    if (recovery.recovered.some((item) => item.status === "started")) {
      throw createHttpError(409, "PROMPT_EXECUTION_IN_PROGRESS", "Another prompt execution is already running for this plan");
    }
    let next = appendAuditEntries({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId
        ? { ...item, promptExecutions: [execution, ...recovery.recovered], updatedAt: startedAt }
        : item)
    }, startedAuditEntries(execution, auditContext));
    for (const abandoned of recovery.abandoned) next = appendAuditEntries(next, completedAuditEntries(abandoned, auditContext));
    return next;
  });

  const operations = [
    () => plan.pipelineVersion === "identity_creative_v1"
      ? promptVisualAnalyzer.analyzeProductIdentity({ facts: verifiedIdentityFacts(plan), assets: standardAssets })
      : promptVisualAnalyzer.analyzeProduct({ assets: standardAssets }),
    () => styleReferenceAssets.length
      ? promptVisualAnalyzer.analyzeStyle({ assets: styleReferenceAssets })
      : Promise.resolve({
        data: textStyleIr(plan.pipelineVersion === "identity_creative_v1" ? "" : plan.brief?.styleText || plan.visualStyle),
        meta: { provider: "deterministic", requestedModel: "none", resolvedModel: "none", providerLatencyMs: 0 }
      }),
    () => promptCopyAgent.suggestCopies({ claims: plan.claimRegistry || [], slots: plan.selectedSlotIds.map((id) => ({ id, maxWords: 8 })) })
  ];
  const settled = await Promise.allSettled(operations.map((operation) => Promise.resolve().then(operation)));
  const completedAt = new Date().toISOString();
  const results = {};
  const stages = execution.stages.map((stageRun, index) => {
    const outcome = settled[index];
    if (outcome.status === "rejected") return failPromptStage(stageRun, outcome.reason, completedAt);
    try {
      if (stageRun.stage === "product_visual_analysis") {
        validateProductVisualIr(outcome.value.data, standardAssets);
        if (plan.pipelineVersion === "identity_creative_v1") validateProductIdentityIr(outcome.value.productIdentityIr, standardAssets);
      }
      if (stageRun.stage === "style_analysis") validateStyleIr(outcome.value.data, styleReferenceAssets);
      results[stageRun.stage] = outcome.value;
      return succeedPromptStage(stageRun, outcome.value, completedAt);
    } catch (error) {
      return failPromptStage(stageRun, error, completedAt);
    }
  });
  const completedExecution = finishPromptExecution(execution, stages, completedAt);
  const failedStage = stages.find((stage) => stage.status === "failed");

  if (failedStage) {
    const sourceError = settled[stages.indexOf(failedStage)]?.reason || new Error(failedStage.errorMessage);
    const analysisRun = {
      id: createId("prompt_analysis"),
      stage: failedStage.stage,
      status: "failed",
      startedAt,
      completedAt,
      validationErrors: [{ code: failedStage.errorCode, message: failedStage.errorMessage, details: { validationIssues: failedStage.validationIssues } }]
    };
    await updateDatabase((current) => appendAuditEntries({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? {
        ...item,
        analysisRun,
        analysisRuns: [analysisRun, ...(item.analysisRuns || [])],
        promptExecutions: [completedExecution, ...(item.promptExecutions || []).filter((candidate) => candidate.id !== execution.id)],
        updatedAt: completedAt
      } : item)
    }, completedAuditEntries(completedExecution, auditContext)));
    const status = Number(sourceError?.status) || (failedStage.failureCategory === "validation" ? 400 : 503);
    throw createHttpError(status, failedStage.errorCode || "PROMPT_ANALYSIS_FAILED", failedStage.errorMessage || "Prompt analysis failed", {
      executionId: completedExecution.id,
      stageRunId: failedStage.id,
      stage: failedStage.stage,
      failureCategory: failedStage.failureCategory,
      validationIssues: failedStage.validationIssues
    });
  }

  const productResult = results.product_visual_analysis;
  const styleResult = results.style_analysis;
  const copyResult = results.copy_suggestions;
  const productVisualIr = validateProductVisualIr(productResult.data, standardAssets);
  const productIdentityIr = plan.pipelineVersion === "identity_creative_v1"
    ? validateProductIdentityIr(productResult.productIdentityIr, standardAssets)
    : null;
  const styleIr = validateStyleIr(styleResult.data, styleReferenceAssets);
  const suggestedByClaim = Object.fromEntries((copyResult.items || []).map((item) => [item.claimId, item]));
  const claimRegistry = (plan.claimRegistry || []).map((claim) => {
    const suggestion = suggestedByClaim[claim.claimId];
    return { ...claim, copyCandidates: suggestion ? [{ ...suggestion, status: "suggested" }] : [] };
  });
  const analysisRun = {
    id: createId("prompt_analysis"),
    stage: "visual_analysis",
    status: "ready",
    startedAt,
    completedAt,
    product: sanitizeAgentMeta(productResult.meta),
    style: sanitizeAgentMeta(styleResult.meta),
    copy: sanitizeAgentMeta(copyResult.meta)
  };
  let updatedPlan;
  let commitConflict;
  await updateDatabase((current) => {
    const currentPlan = current.promptOptimizationPlans.find((item) => item.id === planId) || plan;
    if (currentPlan.updatedAt !== startedAt) {
      commitConflict = createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed while analysis was running");
      const failedExecution = { ...completedExecution, status: "failed", errorCode: commitConflict.code, errorMessage: commitConflict.message, failureCategory: "conflict" };
      const failedRun = {
        id: createId("prompt_analysis"), stage: "commit", status: "failed", startedAt, completedAt,
        validationErrors: [{ code: commitConflict.code, message: commitConflict.message }]
      };
      updatedPlan = {
        ...currentPlan,
        analysisRun: failedRun,
        analysisRuns: [failedRun, ...(currentPlan.analysisRuns || [])],
        promptExecutions: [failedExecution, ...(currentPlan.promptExecutions || []).filter((candidate) => candidate.id !== execution.id)],
        updatedAt: completedAt
      };
      return appendAuditEntries({
        ...current,
        promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item)
      }, completedAuditEntries(failedExecution, auditContext));
    }
    updatedPlan = {
      ...currentPlan,
      productVisualIr,
      ...(plan.pipelineVersion === "identity_creative_v1" ? { productIdentityIr } : {}),
      styleIr,
      claimRegistry,
      status: "analyzed",
      analysisRun,
      analysisRuns: [analysisRun, ...(currentPlan.analysisRuns || [])],
      promptExecutions: [completedExecution, ...(currentPlan.promptExecutions || []).filter((candidate) => candidate.id !== execution.id)],
      updatedAt: completedAt
    };
    let next = appendAuditEntries({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item)
    }, completedAuditEntries(completedExecution, auditContext));
    next = appendAuditLog(next, {
      actorId,
      action: "prompt_optimization.analyzed",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: { analysisRunId: analysisRun.id, executionId: completedExecution.id, productAssetCount: standardAssets.length, styleAssetCount: styleReferenceAssets.length },
      createdAt: completedAt
    });
    return next;
  });
  if (commitConflict) {
    throw createHttpError(409, commitConflict.code, commitConflict.message, { executionId: completedExecution.id, stage: "commit", failureCategory: "conflict" });
  }
  return { plan: updatedPlan, items: [] };
}

async function reviewPromptOptimization(planId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  let updatedPlan;
  await updateDatabase((db) => {
    const plan = planForAccess(db, planId, actor, "write");
    const legacyReReview = pipelineVersionForRead(plan) === "legacy_v5" && ["planned", "confirmed"].includes(plan.status);
    if (!["analyzed", "reviewed"].includes(plan.status) && !legacyReReview) {
      throw createHttpError(409, "PLAN_NOT_ANALYZED", "Prompt analysis must complete before review");
    }
    const knownClaimIds = new Set((plan.claimRegistry || []).map((claim) => claim.claimId));
    const requestedClaimIds = [...(input.verifiedClaimIds || []), ...(input.approvedCopies || []).map((copy) => copy.claimId)];
    const unknownClaimIds = requestedClaimIds.filter((claimId) => !knownClaimIds.has(claimId));
    if (unknownClaimIds.length) throw validation("Prompt review references unknown claims", { unknownClaimIds });
    const claimRegistry = reviewClaims(plan.claimRegistry || [], input);
    const reviewedObservations = input.reviewedObservations === undefined
      ? plan.reviewedObservations
      : normalizeReviewedObservations(input.reviewedObservations);
    const now = new Date().toISOString();
    updatedPlan = {
      ...plan,
      claimRegistry,
      ...(reviewedObservations ? { reviewedObservations } : {}),
      status: "reviewed",
      ...(legacyReReview ? { confirmedAt: null } : {}),
      reviewedBy: actorId,
      reviewedAt: now,
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      promptOptimizationPlans: db.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item)
    }, {
      actorId,
      action: "prompt_optimization.reviewed",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: {
        verifiedClaimCount: claimRegistry.filter((claim) => ["verified", "approved"].includes(claim.status)).length,
        reviewedObservationCount: reviewedObservations
          ? reviewedObservations.product.length + reviewedObservations.style.length
          : 0
      },
      createdAt: now
    });
  });
  return { plan: updatedPlan, items: [] };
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

function planSuiteSlots(plan) {
  return normalizeTemuSuiteSlots({
    suiteSlots: plan.suiteSlots,
    selectedSlotIds: plan.selectedSlotIds
  }, plan.factsSnapshot);
}

async function recoverPlanningStyleIr({ plan, styleAssets, actor }) {
  if (plan.status !== "reviewed") {
    const styleIr = validateStyleIr(plan.styleIr, styleAssets);
    return { plan: { ...plan, styleIr }, styleIr };
  }
  const resolved = await resolvePlanningStyleIr({
    styleIr: plan.styleIr,
    styleAssets,
    analyzeStyle: (input) => promptVisualAnalyzer.analyzeStyle(input)
  });
  if (!resolved.recovered) return { plan: { ...plan, styleIr: resolved.styleIr }, styleIr: resolved.styleIr };

  const recoveredAt = new Date().toISOString();
  let updatedPlan;
  await updateDatabase((db) => {
    const currentPlan = planForAccess(db, plan.id, actor, "write");
    if (currentPlan.updatedAt !== plan.updatedAt
      || JSON.stringify(currentPlan.styleReferenceAssetIds || []) !== JSON.stringify(plan.styleReferenceAssetIds || [])) {
      throw createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed while historical style recovery was running");
    }
    updatedPlan = { ...currentPlan, styleIr: resolved.styleIr, updatedAt: recoveredAt };
    return appendAuditLog({
      ...db,
      promptOptimizationPlans: db.promptOptimizationPlans.map((candidate) => candidate.id === plan.id ? updatedPlan : candidate)
    }, {
      actorId: actor.id,
      action: "prompt_optimization.style_ir_recovered",
      entityType: "promptOptimizationPlan",
      entityId: plan.id,
      metadata: {
        styleAssetCount: styleAssets.length,
        provider: resolved.analyzerMeta?.provider || null,
        model: resolved.analyzerMeta?.resolvedModel || resolved.analyzerMeta?.requestedModel || null
      },
      createdAt: recoveredAt
    });
  });
  return { plan: updatedPlan, styleIr: resolved.styleIr };
}

async function generatePlanItems(planId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const plan = planForAccess(db, planId, actor, "write");
  return getPromptPipeline(resolvePipelineVersion(planForRead(plan))).compilePlanItems({ planId, actorInput });
}

function summarizeIdentity(productIdentityIr) {
  const source = productIdentityIr && typeof productIdentityIr === "object" ? productIdentityIr : {};
  const fields = ["schemaVersion", "components", "relations", "textAnchors", "logoAnchors", "colorRegions", "materialRegions", "visualObservations", "mustPreserve", "allowedChanges", "verifiedFacts"];
  return JSON.parse(JSON.stringify(Object.fromEntries(fields.filter((field) => Object.hasOwn(source, field)).map((field) => [field, source[field]]))));
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const nested of Object.values(value)) deepFreeze(nested);
  return value;
}

async function planIdentityCreativeSuite(input, adapters) {
  const resolvedAdapters = adapters || { conceptPlanner: identityCreativePlanner, slotPlanner: identityCreativeLayoutPlanner };
  if (!resolvedAdapters?.conceptPlanner?.planCreativeConcepts || !resolvedAdapters?.slotPlanner?.planSlots) {
    throw validation("Identity creative planning requires concept and slot planner adapters");
  }
  const conceptInput = {
    productIdentity: summarizeIdentity(input.productIdentityIr),
    verifiedFacts: input.verifiedFacts,
    styleIr: input.styleIr,
    reviewedObservations: input.reviewedObservations || null,
    styleReferences: input.styleReferences || [],
    userDirection: String(input.userDirection || ""),
    hardRequirements: input.planHardRequirements || {}
  };
  const plannedConceptSet = await resolvedAdapters.conceptPlanner.planCreativeConcepts(JSON.parse(JSON.stringify(conceptInput)));
  const conceptSet = deepFreeze(validateConceptSet(plannedConceptSet, conceptInput));
  const concept = conceptSet.concepts[0];
  if (!concept) throw validation("Creative concept planning returned no selectable concept");
  const diversityAssignments = deepFreeze(JSON.parse(JSON.stringify(coordinateSuiteDiversity({ concept, slots: input.slots }))));
  const isolatedInput = JSON.parse(JSON.stringify(input));
  const planned = await resolvedAdapters.slotPlanner.planSlots({
    ...isolatedInput,
    conceptSet: JSON.parse(JSON.stringify(conceptSet)),
    diversityAssignments: JSON.parse(JSON.stringify(diversityAssignments))
  });
  const rawItems = Array.isArray(planned) ? planned : planned?.items;
  if (!Array.isArray(rawItems)) throw validation("Identity slot planner must return an item array");
  if (rawItems.length !== input.slots.length) {
    throw validation("Identity slot planner must return exactly one item per requested slot", { expected: input.slots.length, received: rawItems.length });
  }
  const items = rawItems.map((item, index) => {
    const assignment = diversityAssignments[index];
    if (item?.slotType !== assignment.slotType
      || item?.slotInstanceId !== assignment.slotInstanceId
      || item?.slotIndex !== assignment.slotIndex
      || item?.conceptId !== concept.conceptId
      || JSON.stringify(stableValue(item?.diversityAssignment)) !== JSON.stringify(stableValue(assignment))) {
      throw validation("Identity slot planner rewrote a server-owned planning assignment", {
        slotInstanceId: assignment.slotInstanceId,
        expectedConceptId: concept.conceptId
      });
    }
    return validateIdentityCreativeItem(item, {
      productIdentity: input.productIdentityIr,
      verifiedFacts: input.verifiedFacts
    });
  });
  return { conceptSet, diversityAssignments, items, meta: planned?.meta || null };
}

async function compileLegacyPlanItems({ planId, actorInput }) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  let plan = planForAccess(db, planId, actor, "write");
  if (plan.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed plans cannot be regenerated");
  if (!["reviewed", "planned"].includes(plan.status)) throw createHttpError(409, "PLAN_NOT_REVIEWED", "Prompt analysis and review must complete before planning");
  const suiteSlots = planSuiteSlots(plan);
  const slotTypeIds = [...new Set(suiteSlots.map((slot) => slot.slotType))];
  const slots = validateSelectedSlots(slotTypeIds, plan.factsSnapshot);
  const standardAssets = plan.factsSnapshot.sourceAssetIds
    .map((assetId) => db.assets.find((asset) => asset.id === assetId))
    .filter(Boolean);
  const styleReferenceAssets = plan.styleReferenceAssetIds
    .map((assetId) => db.assets.find((asset) => asset.id === assetId))
    .filter(Boolean);
  if (styleReferenceAssets.length !== plan.styleReferenceAssetIds.length) {
    throw validation("Every style reference asset must remain available before planning");
  }
  const resolvedStyle = await recoverPlanningStyleIr({ plan, styleAssets: styleReferenceAssets, actor });
  plan = resolvedStyle.plan;
  validatePromptPreflight({
    facts: plan.factsSnapshot,
    slotIds: slotTypeIds,
    standardAssets,
    providerReadiness: getPromptAgentReadiness()
  });
  const startedAt = new Date().toISOString();
  const planningExecution = createPromptExecution({
    kind: "planning",
    startedAt,
    stages: [
      { stage: "creative_planning", role: "creative_planner" },
      { stage: "prompt_compilation", role: "deterministic" },
      { stage: "prompt_quality_gate", role: "deterministic" }
    ]
  });
  const planningAuditContext = { actorId, planId, taskId: plan.taskId };
  await updateDatabase((current) => {
    const currentPlan = current.promptOptimizationPlans.find((item) => item.id === planId);
    const recovery = recoverAbandonedPromptExecutions(currentPlan?.promptExecutions, startedAt);
    if (recovery.recovered.some((item) => item.status === "started")) {
      throw createHttpError(409, "PROMPT_EXECUTION_IN_PROGRESS", "Another prompt execution is already running for this plan");
    }
    if (!currentPlan || !["reviewed", "planned"].includes(currentPlan.status)) {
      throw createHttpError(409, "PLAN_NOT_REVIEWED", "Prompt analysis and review must complete before planning");
    }
    let next = appendAuditEntries({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId
        ? { ...item, promptExecutions: [planningExecution, ...recovery.recovered], updatedAt: startedAt }
        : item)
    }, startedAuditEntries(planningExecution, planningAuditContext));
    for (const abandoned of recovery.abandoned) next = appendAuditEntries(next, completedAuditEntries(abandoned, planningAuditContext));
    return next;
  });
  let executionStages = [...planningExecution.stages];
  let failureStage = "planning";
  try {
    const registry = buildFactRegistry(plan.factsSnapshot);
    const routes = routeSlots(slotTypeIds);
    const plannedIds = new Set([...routes.planner, ...routes.hybrid]);
    const slotsByType = new Map(slots.map((slot) => [slot.id, slot]));
    const plannerSlots = suiteSlots.filter((slot) => plannedIds.has(slot.slotType)).map((slot) => ({
      ...slotsByType.get(slot.slotType),
      id: slot.slotType,
      slotType: slot.slotType,
      slotInstanceId: slot.slotInstanceId,
      slotIndex: slot.slotIndex,
      userDirection: slot.userDirection
    }));
    const approvedCopy = approvedCopyMap(plan.claimRegistry || []);
    const approvedCopyMeanings = approvedCopyMeaningMap(plan.claimRegistry || []);
    const assetManifestInput = [
      ...standardAssets.map((asset, index) => ({ assetId: asset.id, role: "product_identity", order: index })),
      ...styleReferenceAssets.map((asset, index) => ({ assetId: asset.id, role: "style_reference", order: standardAssets.length + index }))
    ];
    const strategies = Object.fromEntries(plannerSlots.map((slot) => [slot.slotInstanceId, resolvePromptStrategy({
      platform: plan.platform || "TEMU",
      slotId: slot.id,
      category: plan.brief?.category || "general",
      generationProvider: "apimart-gemini"
    })]));
    const result = plannerSlots.length ? await promptAgent.planSlots({
      facts: plan.factsSnapshot,
      factRegistry: registry,
      slots: plannerSlots,
      standardAssets,
      styleReferenceAssets,
      styleReferenceAssetIds: plan.styleReferenceAssetIds,
      visualStyle: plan.visualStyle,
      platform: plan.platform || "TEMU",
      category: plan.brief?.category || "general",
      generationProvider: "apimart-gemini",
      productVisualIr: plan.productVisualIr,
      styleIr: plan.styleIr,
      reviewedObservations: plan.reviewedObservations || null,
      claimRegistry: plan.claimRegistry || [],
      approvedCopy,
      approvedCopyMeanings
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
    validateCreativeIr(result.items, plannerSlots, registry, {
      approvedCopy,
      originalSourcesBySlot: buildCreativeOriginalSources(plannerSlots, { visualStyle: plan.visualStyle }),
      claimRegistry: plan.claimRegistry || [],
      assetManifest: buildAssetManifest(assetManifestInput),
      strategies,
      platform: plan.platform || "TEMU",
      productVisualIr: plan.productVisualIr
    });
    const creativeBySlot = new Map(result.items.map((item) => [item.slotInstanceId || item.slotId, item]));
    if (creativeBySlot.size !== result.items.length || plannerSlots.some((slot) => !creativeBySlot.has(slot.slotInstanceId))) {
      throw validation("Planner returned duplicate or unknown Creative IR slot ids");
    }
    executionStages[0] = succeedPromptStage(executionStages[0], result, new Date().toISOString());
    failureStage = "compile";
    const packages = suiteSlots.map((suiteSlot) => compilePromptItem({
      slotInstanceId: suiteSlot.slotInstanceId,
      slotIndex: suiteSlot.slotIndex,
      facts: plan.factsSnapshot,
      registry,
      skill: getSlotSkill(suiteSlot.slotType),
      constraints: {
        platform: "TEMU",
        category: plan.brief?.category || "general",
        generationProvider: "apimart-gemini",
        visualStyle: plan.visualStyle,
        approvedCopy,
        approvedCopyMeanings,
        claimRegistry: plan.claimRegistry || [],
        productVisualIr: plan.productVisualIr,
        styleIr: plan.styleIr,
        reviewedObservations: plan.reviewedObservations || null,
        userDirection: suiteSlot.userDirection
      },
      creativeIr: creativeBySlot.get(suiteSlot.slotInstanceId) || null,
      assets: assetManifestInput
    }));
    executionStages[1] = succeedPromptStage(executionStages[1], {
      meta: { provider: "deterministic", requestedModel: "none", resolvedModel: "none", providerLatencyMs: 0, usage: { available: false }, finishReason: null }
    }, new Date().toISOString(), { componentVersion: packages[0]?.versions?.compilerVersion || null, outputFingerprint: packages.map((item) => item.inputFingerprint).join(":") });
    failureStage = "quality";
    validateCompiledSuite(packages);
    const now = new Date().toISOString();
    executionStages[2] = succeedPromptStage(executionStages[2], {
      meta: { provider: "deterministic", requestedModel: "none", resolvedModel: "none", providerLatencyMs: 0, usage: { available: false }, finishReason: null }
    }, now, { gateResult: "passed" });
    const completedExecution = finishPromptExecution(planningExecution, executionStages, now);
    const priorItems = db.promptOptimizationItems.filter((item) => item.planId === planId);
    const priorBySlot = new Map(priorItems.map((item) => [item.slotInstanceId || item.slotId, item]));
    const exactFacts = registry.facts.filter((fact) => fact.lockLevel === "exact").map((fact) => fact.value);
    const items = packages.map((executionPackage) => {
      const previous = priorBySlot.get(executionPackage.slotInstanceId);
      const promptVersion = previous ? previous.promptVersion + 1 : 1;
      const promptRevisions = [...(previous?.promptRevisions || []), { version: promptVersion, chinesePrompt: executionPackage.renderedPromptText, actorId, createdAt: now }];
      return {
        id: previous?.id || createId("prompt_item"),
        pipelineVersion: pipelineVersionForRead(plan),
        planId,
        taskId: plan.taskId,
        ...executionPackage,
        slotType: executionPackage.slotType,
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
    let updatedPlan;
    failureStage = "commit";
    await updateDatabase((current) => {
      const currentPlan = current.promptOptimizationPlans.find((item) => item.id === planId) || plan;
      if (currentPlan.updatedAt !== startedAt) {
        throw createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed while planning was running");
      }
      updatedPlan = {
        ...currentPlan,
        status: "planned",
        agentRun: sanitizeAgentMeta(result.meta),
        versionBundle: packages[0]?.versions || null,
        planningRuns: [run, ...(currentPlan.planningRuns || [])],
        promptExecutions: [completedExecution, ...(currentPlan.promptExecutions || []).filter((candidate) => candidate.id !== planningExecution.id)],
        updatedAt: now
      };
      let next = appendAuditEntries({
        ...current,
        promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item),
        promptOptimizationItems: [...items, ...current.promptOptimizationItems.filter((item) => item.planId !== planId)]
      }, completedAuditEntries(completedExecution, planningAuditContext));
      next = appendAuditLog(next, {
        actorId,
        action: "prompt_optimization.planned",
        entityType: "promptOptimizationPlan",
        entityId: planId,
        metadata: { itemCount: items.length, planningRunId: run.id, executionId: completedExecution.id },
        createdAt: now
      });
      return next;
    });
    return { plan: updatedPlan, items };
  } catch (error) {
    const now = new Date().toISOString();
    const run = failedPlanningRun({ error, stage: failureStage, startedAt, completedAt: now });
    const failedIndex = ["planning", "schema"].includes(failureStage) ? 0 : failureStage === "compile" ? 1 : 2;
    executionStages = executionStages.map((stage, index) => {
      if (stage.status !== "started") return stage;
      if (index === failedIndex) return failPromptStage(stage, error, now);
      if (index > failedIndex) return skipPromptStage(stage, now);
      return stage;
    });
    let completedExecution = finishPromptExecution(planningExecution, executionStages, now);
    const failedExecutionStage = executionStages.find((stage) => stage.status === "failed");
    if (!failedExecutionStage) {
      completedExecution = { ...completedExecution, status: "failed", errorCode: error?.code || "PROMPT_PLANNING_FAILED", errorMessage: error?.message || "Prompt planning failed", failureCategory: "conflict" };
    }
    await updateDatabase((current) => appendAuditEntries({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? {
        ...item,
        planningRuns: [run, ...(item.planningRuns || [])],
        promptExecutions: [completedExecution, ...(item.promptExecutions || []).filter((candidate) => candidate.id !== planningExecution.id)],
        updatedAt: now
      } : item)
    }, completedAuditEntries(completedExecution, planningAuditContext)));
    const status = Number(error?.status) || (failedExecutionStage?.failureCategory === "validation" ? 400 : 503);
    throw createHttpError(status, error?.code || "PROMPT_PLANNING_FAILED", error?.message || "Prompt planning failed", {
      executionId: completedExecution.id,
      stageRunId: failedExecutionStage?.id,
      stage: failedExecutionStage?.stage,
      failureCategory: failedExecutionStage?.failureCategory,
      validationIssues: failedExecutionStage?.validationIssues || [],
      field: error?.details?.field,
      action: error?.details?.action,
      slotInstanceId: error?.details?.slotInstanceId,
      conflictingSlotIds: error?.details?.conflictingSlotIds || [],
      matchingDimensionKeys: error?.details?.matchingDimensionKeys || []
    });
  }
}

async function compileIdentityPlanItems({ planId, actorInput }) {
  assertPipelineExecutionEnabled("identity_creative_v1");
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  let plan = planForAccess(db, planId, actor, "write");
  if (!plan.productIdentityIr) throw createHttpError(409, "IDENTITY_ANALYSIS_REQUIRED", "ProductIdentityIR v2 is required before identity creative compilation");
  if (!['reviewed', 'planned'].includes(plan.status)) throw createHttpError(409, "PLAN_NOT_REVIEWED", "Prompt analysis and review must complete before planning");
  const slots = planSuiteSlots(plan).map((slot) => ({
    slotType: slot.slotType,
    slotInstanceId: slot.slotInstanceId,
    slotIndex: slot.slotIndex,
    userDirection: slot.userDirection
  }));
  const identityAssets = plan.productIdentityIr.referenceAssets.map((reference) => db.assets.find((asset) => asset.id === reference.assetId && asset.taskId === plan.taskId)).filter(Boolean);
  if (identityAssets.length !== plan.productIdentityIr.referenceAssets.length) throw validation("Every product identity asset must remain available before compilation");
  const styleAssets = plan.styleReferenceAssetIds.map((assetId) => db.assets.find((asset) => asset.id === assetId && asset.taskId === plan.taskId)).filter(Boolean);
  if (styleAssets.length !== plan.styleReferenceAssetIds.length) throw validation("Every style reference asset must remain available before compilation");
  const resolvedStyle = await recoverPlanningStyleIr({ plan, styleAssets, actor });
  plan = resolvedStyle.plan;
  const styleIr = resolvedStyle.styleIr;

  const verifiedFacts = verifiedIdentityFacts(plan);
  const planHardRequirement = structureIdentityCreativeHardRequirements({
    planDirection: plan.brief?.appearanceText,
    preserve: plan.brief?.preserve,
    forbid: plan.brief?.forbid
  });
  const hardRequirementsBySlot = Object.fromEntries(slots.map((slot) => [slot.slotInstanceId, structureIdentityCreativeHardRequirements({
    planDirection: plan.brief?.appearanceText,
    slotDirection: slot.userDirection,
    preserve: plan.brief?.preserve,
    forbid: plan.brief?.forbid
  }).merged]));
  const creativeRevision = creativeRevisionForRead(plan);
  const planningToken = createId("identity_planning");
  const planningStartedAt = identityPlanningNow().toISOString();
  let cachedResult = null;
  await updateDatabase((current) => {
    const currentPlan = planForAccess(current, planId, actor, "write");
    const currentRevision = creativeRevisionForRead(currentPlan);
    const currentItems = currentPlanItems(current, currentPlan);
    if (currentPlan.status === "planned"
      && currentPlan.confirmationSummary
      && currentItems.length === slots.length
      && currentItems.every((item) => creativeRevisionForRead(item) === currentRevision)) {
      cachedResult = { plan: planForRead(currentPlan), items: currentItems.map(itemForRead) };
      return current;
    }
    if (currentPlan.identityPlanning?.status === "started"
      && Number(currentPlan.identityPlanning.creativeRevision) === currentRevision) {
      if (identityPlanningClaimExpired(currentPlan.identityPlanning, new Date(planningStartedAt))) {
        throw createHttpError(409, "PROMPT_REPLAN_REQUIRED", "上次创意规划已中断，请重新提交当前方向后再试。", {
          action: "replan",
          reason: "identity_planning_lease_expired",
          creativeRevision: currentRevision
        });
      }
      throw createHttpError(409, "PROMPT_EXECUTION_IN_PROGRESS", "当前创意方向正在规划，请稍候。", {
        creativeRevision: currentRevision
      });
    }
    if (currentRevision !== creativeRevision || currentPlan.updatedAt !== plan.updatedAt) {
      throw createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed before identity planning started");
    }
    const failedCurrentRevision = Number(currentPlan.planningFailure?.creativeRevision) === currentRevision;
    if (Number(currentPlan.planningAttemptedRevision) === currentRevision && !failedCurrentRevision) {
      throw createHttpError(409, "PROMPT_REPLAN_REQUIRED", "当前方向已规划过，请重新提交方向后再试。", {
        action: "replan"
      });
    }
    if (currentPlan.status !== "reviewed") {
      throw createHttpError(409, "PLAN_NOT_REVIEWED", "Prompt analysis and review must complete before planning");
    }
    const claimedPlan = {
      ...currentPlan,
      identityPlanning: {
        token: planningToken,
        creativeRevision,
        status: "started",
        startedAt: planningStartedAt
      },
      planningAttemptedRevision: creativeRevision,
      planningFailure: null,
      updatedAt: planningStartedAt
    };
    return {
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((candidate) => candidate.id === planId ? claimedPlan : candidate)
    };
  });
  if (cachedResult) return cachedResult;

  try {
  const plannedSuite = await planIdentityCreativeSuite({
    productIdentityIr: plan.productIdentityIr,
    verifiedFacts,
    styleIr,
    reviewedObservations: plan.reviewedObservations || null,
    styleReferences: styleAssets.map((asset) => ({ assetId: asset.id, role: "style_reference" })),
    userDirection: plan.userDirection || "",
    planHardRequirements: planHardRequirement.plan,
    hardRequirementsBySlot,
    slots
  });
  const concept = plannedSuite.conceptSet.concepts[0];
  const versions = {
    ...IDENTITY_CREATIVE_VERSION_BUNDLE,
    identitySchemaVersion: plan.productIdentityIr.schemaVersion
  };
  const assets = [
    ...plan.productIdentityIr.referenceAssets.map((reference) => ({
      ...identityAssets.find((asset) => asset.id === reference.assetId),
      assetId: reference.assetId,
      role: reference.role,
      order: reference.order
    })),
    ...styleAssets.map((asset, index) => ({ ...asset, assetId: asset.id, role: "style_reference", order: plan.productIdentityIr.referenceAssets.length + index }))
  ];
  const priorBySlot = new Map(currentPlanItems(db, plan).map((item) => [item.slotInstanceId, item]));
  const now = new Date().toISOString();
  const items = plannedSuite.items.map((creativeItem, index) => {
    const hardRequirements = hardRequirementsBySlot[creativeItem.slotInstanceId] || {};
    const executionPackage = compileIdentityExecutionPackage({
      plan,
      creativeItem,
      concept,
      assets,
      hardRequirements,
      versions
    });
    const previous = priorBySlot.get(creativeItem.slotInstanceId);
    const promptVersion = previous ? previous.promptVersion + 1 : 1;
    const inputFingerprint = executionPackage.inputFingerprint;
    return {
      id: previous?.id || createId("prompt_item"),
      pipelineVersion: "identity_creative_v1",
      creativeRevision,
      planId,
      taskId: plan.taskId,
      slotType: creativeItem.slotType,
      slotInstanceId: creativeItem.slotInstanceId,
      slotIndex: creativeItem.slotIndex,
      conceptId: creativeItem.conceptId,
      diversityAssignment: creativeItem.diversityAssignment,
      layoutIr: creativeItem.layoutIr,
      copy: creativeItem.copy,
      hardRequirements,
      creativePlan: creativeItem,
      ...executionPackage,
      inputFingerprint,
      chinesePrompt: executionPackage.renderedPromptText,
      negativePrompt: executionPackage.negativeInstructions.map((instruction) => instruction.text || instruction).join("，"),
      lockedFacts: [...plan.productIdentityIr.mustPreserve],
      standardAssetIds: plan.productIdentityIr.referenceAssets.map((reference) => reference.assetId),
      styleReferenceAssetIds: [...plan.styleReferenceAssetIds],
      englishAdCopy: creativeItem.copy.text || "",
      englishAdCopyChineseMeaning: "",
      promptVersion,
      promptRevisions: [...(previous?.promptRevisions || []), { version: promptVersion, chinesePrompt: executionPackage.renderedPromptText, actorId, createdAt: now }],
      status: "review",
      createdAt: previous?.createdAt || now,
      updatedAt: now
    };
  });
  let updatedPlan;
  await updateDatabase((current) => {
    const currentPlan = planForAccess(current, planId, actor, "write");
    if (creativeRevisionForRead(currentPlan) !== creativeRevision
      || currentPlan.identityPlanning?.token !== planningToken
      || Number(currentPlan.identityPlanning?.creativeRevision) !== creativeRevision) {
      throw createHttpError(409, "PROMPT_PLAN_CHANGED", "Prompt plan changed while identity planning was running");
    }
    updatedPlan = {
      ...currentPlan,
      status: "planned",
      identityPlanning: null,
      planningFailure: null,
      plannedCreativeRevision: creativeRevision,
      agentRun: plannedSuite.meta,
      conceptSet: plannedSuite.conceptSet,
      diversityAssignments: plannedSuite.diversityAssignments,
      hardRequirementSnapshot: { plan: planHardRequirement.plan, bySlot: hardRequirementsBySlot },
      versionBundle: versions,
      confirmationSummary: identityConfirmationSummary(currentPlan, items),
      updatedAt: now
    };
    return appendAuditLog({
      ...current,
      promptOptimizationPlans: current.promptOptimizationPlans.map((item) => item.id === planId ? updatedPlan : item),
      promptOptimizationItems: [
        ...current.promptOptimizationItems.filter((item) => item.planId !== planId || creativeRevisionForRead(item) !== creativeRevision),
        ...items
      ]
    }, {
      actorId,
      action: "prompt_optimization.planned",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: { pipelineVersion: "identity_creative_v1", creativeRevision, itemCount: items.length, compilerVersion: versions.compilerVersion },
      createdAt: now
    });
  });
  return { plan: updatedPlan, items };
  } catch (error) {
    const failedAt = new Date().toISOString();
    await updateDatabase((current) => {
      const currentPlan = current.promptOptimizationPlans.find((candidate) => candidate.id === planId);
      if (!currentPlan
        || currentPlan.identityPlanning?.token !== planningToken
        || Number(currentPlan.identityPlanning?.creativeRevision) !== creativeRevision) {
        return current;
      }
      const failedPlan = {
        ...currentPlan,
        identityPlanning: null,
        planningFailure: {
          creativeRevision,
          code: error?.code || "PROMPT_PLANNING_FAILED",
          message: error?.message || "创意规划失败，请重试。",
          failedAt
        },
        status: "reviewed",
        updatedAt: failedAt
      };
      return appendAuditLog({
        ...current,
        promptOptimizationPlans: current.promptOptimizationPlans.map((candidate) => candidate.id === planId ? failedPlan : candidate)
      }, {
        actorId,
        action: "prompt_optimization.planning_failed",
        entityType: "promptOptimizationPlan",
        entityId: planId,
        metadata: { pipelineVersion: "identity_creative_v1", creativeRevision, errorCode: failedPlan.planningFailure.code },
        createdAt: failedAt
      });
    });
    throw error;
  }
}

async function updateIdentityCreativeDirection(planId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const safeInput = sanitizePromptInput(input, { maxStringLength: 1000, maxTotalLength: 1000 });
  const userDirection = identityCreativeDirection(safeInput.userDirection);
  let updatedPlan;
  let updatedItems = [];
  await updateDatabase((db) => {
    const plan = planForAccess(db, planId, actor, "write");
    if (pipelineVersionForRead(plan) !== "identity_creative_v1") {
      throw createHttpError(409, "PIPELINE_MISMATCH", "经典保底方案请继续使用原有 Prompt 编辑流程。");
    }
    if (!["reviewed", "planned"].includes(plan.status)) {
      throw createHttpError(409, "PLAN_NOT_READY", "请先完成产品识别与创意规划，再修改整体方向。");
    }
    const currentRevision = creativeRevisionForRead(plan);
    const nowDate = identityPlanningNow();
    const sameDirection = text(plan.userDirection) === userDirection;
    const failedCurrentRevision = Number(plan.planningFailure?.creativeRevision) === currentRevision;
    const expiredCurrentClaim = plan.identityPlanning?.status === "started"
      && Number(plan.identityPlanning.creativeRevision) === currentRevision
      && identityPlanningClaimExpired(plan.identityPlanning, nowDate);
    if (sameDirection && !failedCurrentRevision && !expiredCurrentClaim) {
      updatedPlan = plan;
      updatedItems = currentPlanItems(db, plan).map(itemForRead);
      return db;
    }
    const now = nowDate.toISOString();
    const creativeRevision = currentRevision + 1;
    updatedPlan = {
      ...plan,
      userDirection,
      creativeRevision,
      confirmationSummary: null,
      conceptSet: null,
      diversityAssignments: null,
      hardRequirementSnapshot: null,
      versionBundle: null,
      identityPlanning: null,
      planningFailure: null,
      planningAttemptedRevision: null,
      status: "reviewed",
      updatedAt: now
    };
    return appendAuditLog({
      ...db,
      promptOptimizationPlans: db.promptOptimizationPlans.map((candidate) => candidate.id === planId ? updatedPlan : candidate),
      promptOptimizationItems: db.promptOptimizationItems.map((item) => item.planId === planId && item.status !== "stale"
        ? { ...item, status: "stale", invalidatedAt: now, invalidatedByCreativeRevision: creativeRevision, updatedAt: now }
        : item)
    }, {
      actorId: actor.id,
      action: "prompt_optimization.direction_updated",
      entityType: "promptOptimizationPlan",
      entityId: planId,
      metadata: { pipelineVersion: "identity_creative_v1", creativeRevision },
      createdAt: now
    });
  });
  return { plan: planForRead(updatedPlan), items: updatedItems };
}

async function savePlanItemPrompt(itemId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const prompt = text(input.chinesePrompt);
  let updated;
  await updateDatabase((db) => {
    const item = itemForAccess(db, itemId, actor, "write");
    if (pipelineVersionForRead(item) === "identity_creative_v1") {
      throw createHttpError(409, "IDENTITY_PROMPT_IMMUTABLE", "Identity technical prompts are compiler-owned; replan creative direction instead of editing execution controls");
    }
    const englishAdCopy = Object.prototype.hasOwnProperty.call(input, "englishAdCopy")
      ? text(input.englishAdCopy)
      : item.englishAdCopy;
    const englishAdCopyChineseMeaning = englishAdCopy === item.englishAdCopy
      ? item.englishAdCopyChineseMeaning
      : "英文文案已修改，中文释义需重新确认。";
    const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
    if (plan?.status === "confirmed") throw createHttpError(409, "PLAN_CONFIRMED", "Confirmed prompts cannot be edited");
    const slot = validateSelectedSlots([item.slotType || item.slotId], plan.factsSnapshot)[0];
    const requiredLockedFacts = [...new Set([
      ...plan.factsSnapshot.lockedText,
      ...requiredFactValues(slot, plan.factsSnapshot)
    ])];
    assertPromptPreservesFacts(prompt, plan.factsSnapshot, requiredLockedFacts);
    assertEnglishCopy(englishAdCopy);
    const now = new Date().toISOString();
    const promptVersion = item.promptVersion + 1;
    updated = {
      ...item,
      chinesePrompt: prompt,
      renderedPromptText: prompt,
      englishAdCopy,
      englishAdCopyChineseMeaning,
      promptVersion,
      promptRevisions: [...item.promptRevisions, { version: promptVersion, chinesePrompt: prompt, englishAdCopy, englishAdCopyChineseMeaning, actorId, createdAt: now }],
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

async function confirmPlan(planId, actorInput) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  let updated;
  await updateDatabase((db) => {
    const plan = planForAccess(db, planId, actor, "write");
    const items = currentPlanItems(db, plan);
    if (items.length !== planSuiteSlots(plan).length || items.some((item) => !text(item.chinesePrompt))) {
      throw createHttpError(409, "PLAN_INCOMPLETE", "Every selected slot requires a prompt before confirmation");
    }
    if (pipelineVersionForRead(plan) === "identity_creative_v1") {
      if (!plan.confirmationSummary) {
        throw createHttpError(409, "CONFIRMATION_REQUIRED", "请先查看生成前确认卡，确认产品锁定项和创意差异后再生成。");
      }
      items.forEach((item) => assertCanonicalIdentityPromptItem(db, plan, item));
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

async function getPromptOptimization(planId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const plan = planForAccess(db, planId, actor, "read");
  const items = currentPlanItems(db, plan);
  if (items.some((item) => item.taskId !== plan.taskId)) {
    ownershipInconsistent(actor, "Prompt item parent plan is inconsistent");
  }
  const itemIds = new Set(items.map((item) => item.id));
  return {
    plan: planForRead(plan),
    items: items.map(itemForRead),
    verificationReports: db.verificationReports.filter((report) => itemIds.has(report.promptOptimizationItemId))
  };
}

async function startItemGeneration(itemId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  const item = itemForAccess(db, itemId, actor, "write");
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
    imageType: item.slotType || item.slotId,
    inputAssetIds: item.standardAssetIds,
    prompt: {
      userPrompt: appendEnglishAdCopyInstruction(item.chinesePrompt, item.englishAdCopy),
      negativePrompt: item.negativePrompt,
      preservedElements: item.lockedFacts,
      assistScopes: ["temu_prompt_optimization"]
    },
    modelConfig: {
      ...input.modelConfig
    },
    idempotencyKey,
    canvasSlotId: item.slotInstanceId || item.id,
    promptOptimizationItemId: item.id,
    createdBy: actorId
  }, actor);
}

async function dispatchItemGeneration(itemId, input = {}, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const item = itemForAccess(db, itemId, actor, "write");
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.taskId !== item.taskId) ownershipInconsistent(actor, "Prompt item parent plan is inconsistent");
  if (pipelineVersionForRead(plan) === "identity_creative_v1"
    && (creativeRevisionForRead(item) !== creativeRevisionForRead(plan) || item.status === "stale")) {
    throw createHttpError(409, "PROMPT_PLAN_STALE", "创意方向已更新，请使用重新规划后的 Prompt 生图。", {
      action: "replan"
    });
  }
  return getPromptPipeline(resolvePipelineVersion(itemForRead(item))).startItemGeneration({ itemId, input, actorInput });
}

async function startLegacyItemGeneration({ itemId, input = {}, actorInput }) {
  const actor = normalizeActor(actorInput);
  const actorId = actor.id;
  const db = await readDatabase();
  const item = itemForAccess(db, itemId, actor, "write");
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.status !== "confirmed") throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before generation");
  const requestedProvider = text(input.modelConfig?.provider);
  const selectedModel = assertSelectableImageModel({
    provider: requestedProvider || undefined,
    model: input.modelConfig?.model || (requestedProvider === "apimart"
      ? GPT_IMAGE_MODEL_ID
      : requestedProvider === "tos" ? TOS_GPT_IMAGE_25_MODEL_ID : DEFAULT_IMAGE_MODEL_ID)
  });
  if (!LEGACY_SUITE_IMAGE_MODEL_IDS.includes(selectedModel.id)) {
    throw createHttpError(409, "IMAGE_MODEL_WORKFLOW_UNSUPPORTED", "legacy_v5 Prompt suites require a reviewed GPT Image 2 route");
  }
  assertPromptContractCompatible(item);
  const registry = buildFactRegistry(plan.factsSnapshot);
  const approvedCopy = approvedCopyMap(plan.claimRegistry || []);
  const approvedCopyMeanings = approvedCopyMeaningMap(plan.claimRegistry || []);
  const currentPackage = compilePromptItem({
    facts: plan.factsSnapshot,
    registry,
    slotInstanceId: item.slotInstanceId,
    slotIndex: item.slotIndex,
    skill: getSlotSkill(item.slotType || item.slotId),
    constraints: {
      platform: "TEMU",
      category: plan.brief?.category || "general",
      generationProvider: "apimart-gemini",
      visualStyle: plan.visualStyle,
      approvedCopy,
      approvedCopyMeanings,
      claimRegistry: plan.claimRegistry || [],
      productVisualIr: plan.productVisualIr,
      styleIr: plan.styleIr,
      reviewedObservations: plan.reviewedObservations || null,
      userDirection: item.userDirection
    },
    creativeIr: item.creativePlan,
    assets: item.assetManifest,
    versions: item.versions
  });
  if (JSON.stringify(stableValue(currentPackage.versions)) !== JSON.stringify(stableValue(item.versions)) || currentPackage.inputFingerprint !== item.inputFingerprint) {
    throw createHttpError(409, "PROMPT_PLAN_STALE", "Product facts or prompt constraints changed after compilation");
  }
  const baseIdempotencyKey = `prompt-item:${item.id}:${item.promptVersion}`;
  const previousAttempts = db.generationJobs.filter((job) => job.promptOptimizationItemId === item.id && String(job.idempotencyKey || "").startsWith(baseIdempotencyKey)).length;
  const idempotencyKey = input.regenerate ? `${baseIdempotencyKey}:attempt:${previousAttempts + 1}` : baseIdempotencyKey;
  const latestFailedReport = input.regenerate
    ? db.verificationReports
      .filter((report) => report.promptOptimizationItemId === item.id && report.status === "failed")
      .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))[0]
    : null;
  const fidelityRepairText = latestFailedReport
    ? latestFailedReport.checks
      .filter((check) => check.required && check.state === "mismatch")
      .map((check) => check.reason || check.key)
      .filter(Boolean)
      .join("；")
    : "";
  const renderedPromptText = fidelityRepairText
    ? `${item.renderedPromptText}\n\n针对上一次产品保真失败，必须修复以下问题：${fidelityRepairText}。继续严格遵守全部产品锁定事实，不得通过改变其他产品特征规避问题。`
    : item.renderedPromptText;
  const runtimePromptText = appendEnglishAdCopyInstruction(renderedPromptText, item.englishAdCopy);
  const versionBundle = generationVersionBundle({ pipelineVersion: pipelineVersionForRead(item), versions: item.versions });
  const result = await generationService.createGenerationJob(item.taskId, {
    requestedCount: 1,
    imageType: item.slotType || item.slotId,
    inputAssetIds: item.assetManifest.map((asset) => asset.assetId),
    prompt: {
      userPrompt: runtimePromptText,
      renderedPromptText: runtimePromptText,
      negativeInstructions: item.negativeInstructions,
      assetManifest: item.assetManifest,
      inputFingerprint: item.inputFingerprint,
      negativePrompt: item.negativePrompt,
      preservedElements: item.lockedFacts,
      assistScopes: ["temu_prompt_optimization"]
    },
    modelConfig: { ...input.modelConfig, provider: selectedModel.provider, model: selectedModel.id },
    idempotencyKey,
    canvasSlotId: item.slotInstanceId || item.id,
    promptOptimizationItemId: item.id,
    ...versionBundle,
    createdBy: actorId
  }, actor);
  return { ...result, job: generationJobForRead(result.job) };
}

async function startIdentityItemGeneration({ itemId, input = {}, actorInput }) {
  assertPipelineExecutionEnabled("identity_creative_v1");
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const item = itemForAccess(db, itemId, actor, "write");
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.status !== "confirmed") throw createHttpError(409, "PLAN_NOT_CONFIRMED", "Prompt plan must be confirmed before generation");
  const { canonical: canonicalExecution } = assertCanonicalIdentityPromptItem(db, plan, item);
  const manifest = canonicalExecution.assetManifest.map((entry) => ({
    assetId: text(entry.assetId),
    role: text(entry.role),
    order: Number(entry.order)
  }));
  const canonicalReferences = manifest.filter((entry) => entry.role === "canonical_product_identity");
  if (manifest.length && canonicalReferences.length !== 1) {
    throw createHttpError(400, "PROVIDER_CONTRACT_INVALID", "Identity guided edit requires exactly one canonical product identity image");
  }
  if (manifest.some((entry) => !entry.assetId || !["canonical_product_identity", "product_identity_detail", "style_reference"].includes(entry.role))) {
    throw createHttpError(400, "PROVIDER_CONTRACT_INVALID", "Identity generation requires explicit Nano reference roles");
  }
  const suppliedModel = text(input.modelConfig?.model);
  if (suppliedModel && suppliedModel !== NANO_BANANA_MODEL_ID) {
    throw createHttpError(400, "PROVIDER_CONTRACT_INVALID", "identity_creative_v1 requires a verified Nano Banana Pro model", { model: suppliedModel });
  }
  const model = NANO_BANANA_MODEL_ID;
  const baseIdempotencyKey = `prompt-item:${item.id}:${item.promptVersion}`;
  const previousAttempts = db.generationJobs.filter((job) => (
    job.promptOptimizationItemId === item.id && String(job.idempotencyKey || "").startsWith(baseIdempotencyKey)
  )).length;
  const idempotencyKey = input.regenerate
    ? `${baseIdempotencyKey}:attempt:${previousAttempts + 1}`
    : baseIdempotencyKey;
  const providerContractVersion = "nano-banana-generation-v1";
  const versionBundle = generationVersionBundle({
    pipelineVersion: "identity_creative_v1",
    versions: canonicalExecution.versions,
    providerContractVersion
  });
  const result = await generationService.createGenerationJob(item.taskId, {
    requestedCount: 1,
    imageType: item.slotType || item.slotId,
    inputAssetIds: manifest.map((entry) => entry.assetId),
    prompt: {
      userPrompt: canonicalExecution.renderedPromptText,
      renderedPromptText: canonicalExecution.renderedPromptText,
      negativeInstructions: nanoNegativeInstructionTexts(canonicalExecution.negativeInstructions),
      assetManifest: manifest,
      inputFingerprint: canonicalExecution.inputFingerprint,
      negativePrompt: canonicalExecution.negativeInstructions.map((instruction) => instruction.text || instruction).join("，"),
      preservedElements: [...plan.productIdentityIr.mustPreserve],
      assistScopes: ["identity_creative_v1"]
    },
    modelConfig: {
      provider: "apimart",
      model,
      size: text(input.modelConfig?.size) || "1:1",
      resolution: "2K"
    },
    idempotencyKey,
    canvasSlotId: item.slotInstanceId || item.id,
    promptOptimizationItemId: item.id,
    operationMode: manifest.length ? "guided_edit" : "generate",
    assetRoles: {
      sourceImageId: canonicalReferences[0]?.assetId || "",
      replacementReferenceIds: [],
      referenceIds: manifest.filter((entry) => entry.role !== "canonical_product_identity").map((entry) => entry.assetId)
    },
    lockedElements: [...plan.productIdentityIr.mustPreserve],
    allowedChanges: ["creative scene, lighting, camera, composition, and layout only"],
    ...versionBundle,
    createdBy: actor.id
  }, actor);
  return { ...result, job: generationJobForRead(result.job) };
}

module.exports = {
  IDENTITY_PLANNING_LEASE_MS,
  analyzePromptOptimization,
  confirmPlan,
  createPromptOptimization,
  generatePlanItems,
  getPromptOptimization,
  reviewPromptOptimization,
  getIdentityPlanningLeaseMs,
  resetIdentityPlanningClock,
  setIdentityPlanningClock,
  updateIdentityCreativeDirection,
  savePlanItemPrompt,
  startItemGeneration: dispatchItemGeneration,
  compileIdentityPlanItems,
  compileLegacyPlanItems,
  planIdentityCreativeSuite,
  startIdentityItemGeneration,
  startLegacyItemGeneration
};
