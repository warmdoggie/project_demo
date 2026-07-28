const { createHttpError } = require("../utils/errors");

const PRODUCT_RETOUCH_POLICY_VERSION = "product-retouch-policy-v1";
const PRODUCT_RETOUCH_TASK_TYPES = Object.freeze([
  "white_background_single",
  "preserve_background_single",
  "white_background_batch",
  "commercial_retouch_general"
]);

const COMMON_PRODUCT_IDENTITY_LOCKS = Object.freeze([
  "shape",
  "structure",
  "proportions",
  "color",
  "material",
  "logo",
  "packaging_text",
  "sku"
]);
const NEGATIVE_TEXT_BY_CODE = Object.freeze({
  product_deformation: "不得造成产品变形、结构错位或比例失真",
  composition_drift: "未经允许不得改变产品位置、角度、尺寸占比或留白关系",
  color_shift: "不得造成产品颜色、色号或色温偏移",
  material_drift: "不得改变真实材质属性与表面层次",
  unregistered_detail: "不得新增未经确认的结构、纹理、配件或细节",
  plastic_ai_texture: "不得出现塑料化、蜡感或明显 AI 涂抹质感",
  remaining_surface_defect: "不得残留灰尘、指纹、污渍、划痕或膏体残留",
  harsh_reflection: "不得出现刺眼高光、异常反射或死白区域",
  dirty_background: "不得保留背景脏点、杂影或边缘噪点",
  extra_product: "不得添加额外商品主体",
  extra_person_or_hand: "未经明确要求不得添加人物、手部或肢体",
  watermark_or_border: "不得添加水印、边框、角标或外部贴纸",
  additional_product: "不得添加额外商品主体",
  unregistered_accessory: "不得添加未登记的配件或赠品",
  altered_packaging: "不得改变包装结构、材质或标签位置",
  unregistered_claim: "不得新增、暗示或夸大未经批准的功效与承诺",
  incorrect_logo: "不得改写、变形或替换品牌 Logo",
  incorrect_packaging_text: "不得改写、翻译、增删或拼错包装文字",
  altered_logo: "不得改写、变形或替换产品自带 Logo",
  altered_packaging_text: "不得改写、翻译、增删或拼错产品包装文字",
  incorrect_sku: "不得改变、混淆或虚构产品 SKU"
});
const PRODUCT_RETOUCH_NEGATIVE_CODES = Object.freeze([
  "product_deformation",
  "composition_drift",
  "color_shift",
  "material_drift",
  "incorrect_logo",
  "incorrect_packaging_text",
  "unregistered_detail",
  "plastic_ai_texture",
  "remaining_surface_defect",
  "harsh_reflection",
  "dirty_background",
  "extra_product",
  "extra_person_or_hand",
  "watermark_or_border"
]);
const COMPOSITION_LOCKS = Object.freeze(["position", "angle", "scale", "negative_space"]);
const RECOMPOSABLE_LOCKS = Object.freeze(["position", "angle", "scale"]);
const IDENTITY_ASSET_ROLE = "product_identity";
const ORDINARY_MATERIAL_MODIFIERS = Object.freeze([
  "抑制镜面化",
  "抑制塑料化",
  "避免过度磨皮",
  "避免不真实高光"
]);

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  }
  return value;
}

function validationError(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function template(overrides) {
  return deepFreeze({
    taskType: "",
    language: "zh-CN",
    inputAssets: [],
    generationIntent: "product_retouch",
    productLocks: [...COMMON_PRODUCT_IDENTITY_LOCKS, ...COMPOSITION_LOCKS],
    allowedAdjustments: ["remove_minor_defects", "adjust_lighting", "color_correction"],
    retouchRequirements: ["preserve_product_identity", "preserve_registered_text"],
    cameraLighting: { preserveReference: true, allow: ["exposure", "white_balance", "shadow_cleanup"] },
    composition: { lockToReference: true, lockedFields: [...COMPOSITION_LOCKS], assetBindings: [] },
    background: { mode: "source_or_directed", rgb: null },
    qualityTargets: ["clean_edges", "natural_texture", "high_resolution"],
    negativeElements: [...PRODUCT_RETOUCH_NEGATIVE_CODES],
    imageLayout: { mode: "single_image", count: 1 },
    requiresHumanReview: false,
    reviewReasons: [],
    ...overrides
  });
}

const PRODUCT_RETOUCH_TEMPLATES = deepFreeze({
  white_background_single: template({
    taskType: "white_background_single",
    productLocks: [...COMMON_PRODUCT_IDENTITY_LOCKS, ...COMPOSITION_LOCKS],
    allowedAdjustments: ["set_pure_white_background", "remove_minor_defects", "adjust_lighting", "color_correction"],
    retouchRequirements: ["preserve_product_identity", "preserve_registered_text", "isolate_product_on_white"],
    composition: { lockToReference: true, lockedFields: [...COMPOSITION_LOCKS], assetBindings: [] },
    background: { mode: "pure_white", rgb: "255,255,255" }
  }),
  preserve_background_single: template({
    taskType: "preserve_background_single",
    allowedAdjustments: ["remove_minor_defects", "adjust_lighting", "color_correction"],
    retouchRequirements: ["preserve_product_identity", "preserve_registered_text", "preserve_source_background"],
    background: { mode: "preserve", rgb: null }
  }),
  white_background_batch: template({
    taskType: "white_background_batch",
    allowedAdjustments: ["set_pure_white_background", "remove_minor_defects", "adjust_lighting", "color_correction"],
    retouchRequirements: ["preserve_product_identity", "preserve_registered_text", "isolate_product_on_white"],
    composition: { lockToReference: true, lockedFields: [...COMPOSITION_LOCKS], assetBindings: [] },
    background: { mode: "pure_white", rgb: "255,255,255" },
    imageLayout: { mode: "batch", count: null }
  }),
  commercial_retouch_general: template({ taskType: "commercial_retouch_general" })
});

function getProductRetouchTemplate(taskType) {
  const normalizedTaskType = String(taskType || "").trim();
  const selected = PRODUCT_RETOUCH_TEMPLATES[normalizedTaskType];
  if (!selected) throw validationError("Unknown product retouch task type", { taskType });
  return selected;
}

function normalizeInputAssets(inputAssets) {
  if (!Array.isArray(inputAssets)) return [];
  return inputAssets.map((asset, index) => ({
    assetId: String(asset?.assetId || "").trim(),
    role: String(asset?.role || "").trim(),
    order: Number.isInteger(asset?.order) ? asset.order : index,
    verifiedForStructureRepair: asset?.verifiedForStructureRepair === true
  }));
}

function backgroundMode(input) {
  return String(input?.backgroundMode || input?.background?.mode || "").trim();
}

function normalizeBatchBindings(inputAssets, assetBindings, allowRecompose) {
  if (!Array.isArray(assetBindings) || !assetBindings.length) {
    throw validationError("Batch white-background tasks require assetBindings");
  }
  if (!inputAssets.length || assetBindings.length !== inputAssets.length) {
    throw validationError("Batch white-background assetBindings must match inputAssets");
  }

  const assetIds = inputAssets.map((asset) => asset.assetId);
  const bindingIds = assetBindings.map((binding) => String(binding?.assetId || "").trim());
  if (
    assetIds.some((assetId) => !assetId) ||
    bindingIds.some((assetId) => !assetId) ||
    new Set(assetIds).size !== assetIds.length ||
    new Set(bindingIds).size !== bindingIds.length ||
    bindingIds.some((assetId) => !assetIds.includes(assetId))
  ) {
    throw validationError("Batch white-background assetBindings must bind every input asset exactly once");
  }

  const lockedFields = allowRecompose ? ["negative_space"] : [...COMPOSITION_LOCKS];
  return assetBindings.map((binding) => ({
    assetId: String(binding.assetId).trim(),
    composition: clone(binding.composition || {}),
    lockedFields
  }));
}

function normalizeProductRetouchRequest(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const taskType = String(source.taskType || "").trim();
  const constraints = clone(getProductRetouchTemplate(taskType));
  const inputAssets = normalizeInputAssets(source.inputAssets);
  const requestedBackground = backgroundMode(source);
  const wantsPreservedBackground = source.preserveBackground === true || requestedBackground === "preserve";
  const wantsWhiteBackground = requestedBackground === "pure_white" || requestedBackground === "white";

  if (taskType.startsWith("white_background") && wantsPreservedBackground) {
    throw validationError("White-background tasks cannot preserve the background");
  }
  if (taskType === "preserve_background_single" && wantsWhiteBackground) {
    throw validationError("Preserve-background tasks cannot use a white background");
  }

  constraints.inputAssets = inputAssets;
  constraints.userDirection = String(source.userDirection || "").trim();
  const reviewReasons = [...constraints.reviewReasons];
  if (!inputAssets.some((asset) => asset.role === IDENTITY_ASSET_ROLE && asset.assetId)) {
    reviewReasons.push("missing_product_identity_asset");
  }

  const allowRecompose = source.allowRecompose === true;
  if (allowRecompose) {
    constraints.productLocks = constraints.productLocks.filter((lock) => !RECOMPOSABLE_LOCKS.includes(lock));
    constraints.composition.lockToReference = false;
    constraints.composition.lockedFields = ["negative_space"];
  }
  if (taskType === "white_background_batch") {
    constraints.composition.assetBindings = normalizeBatchBindings(inputAssets, source.assetBindings, allowRecompose);
    constraints.imageLayout.count = inputAssets.length;
  }

  if (source.ordinaryMaterial === true) {
    constraints.retouchRequirements.push(...ORDINARY_MATERIAL_MODIFIERS);
  }

  if (source.repairMissingStructure === true) {
    const verifiedRepairAssetIds = Array.isArray(source.verifiedRepairAssetIds)
      ? source.verifiedRepairAssetIds.map((assetId) => String(assetId).trim()).filter(Boolean)
      : [];
    if (verifiedRepairAssetIds.length) {
      const verifiedInputs = new Map(inputAssets.map((asset) => [asset.assetId, asset]));
      if (verifiedRepairAssetIds.some((assetId) => (
        verifiedInputs.get(assetId)?.role !== IDENTITY_ASSET_ROLE
        || verifiedInputs.get(assetId)?.verifiedForStructureRepair !== true
      ))) {
        throw validationError("Verified repair assets must be trusted product identity assets in inputAssets");
      }
      constraints.allowedAdjustments.push("repair_structure");
    } else {
      reviewReasons.push("unverified_structure_repair");
    }
  }

  constraints.reviewReasons = [...new Set(reviewReasons)];
  constraints.requiresHumanReview = constraints.requiresHumanReview || constraints.reviewReasons.length > 0;
  return deepFreeze(constraints);
}

module.exports = {
  COMMON_PRODUCT_IDENTITY_LOCKS,
  NEGATIVE_TEXT_BY_CODE,
  ORDINARY_MATERIAL_MODIFIERS,
  PRODUCT_RETOUCH_POLICY_VERSION,
  PRODUCT_RETOUCH_NEGATIVE_CODES,
  PRODUCT_RETOUCH_TASK_TYPES,
  getProductRetouchTemplate,
  normalizeProductRetouchRequest
};
