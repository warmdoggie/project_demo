const { createHttpError } = require("../utils/errors");

const TEMU_SKILL_CATALOG_VERSION = "temu-skill-catalog-v1";
const SUITE_CONSISTENCY_AXES = Object.freeze(["brandPalette", "materialRendering", "productIdentity", "typographyStyle"]);
const COMMON_NEGATIVES = Object.freeze([
  "additional_product",
  "unregistered_accessory",
  "altered_packaging",
  "unregistered_claim",
  "incorrect_logo",
  "incorrect_packaging_text"
]);

const SLOT_SPECS = {
  hero: { executorType: "planner", facts: ["product_name"], layouts: ["single_focus"], anchors: ["center", "center_right"], scale: [55, 72], count: [1, 1], zones: ["top_left", "top_center"], props: 2 },
  usage_scene: { executorType: "planner", facts: ["product_name"], layouts: ["human_interaction", "contextual_use"], anchors: ["center", "center_left", "center_right"], scale: [28, 55], count: [1, 2], zones: ["top_left", "top_right"], props: 3 },
  multi_angle: { executorType: "hybrid", facts: ["product_name"], layouts: ["angle_grid", "radial_angles"], anchors: ["center", "distributed"], scale: [18, 42], count: [2, 4], zones: ["top_center", "bottom_center"], props: 0 },
  ambient_scene: { executorType: "planner", facts: ["product_name"], layouts: ["atmospheric_focus", "layered_still_life"], anchors: ["center", "center_left", "center_right"], scale: [35, 62], count: [1, 2], zones: ["top_left", "top_right"], props: 3 },
  model: { executorType: "planner", facts: ["model_profile"], layouts: ["model_interaction", "beauty_closeup"], anchors: ["center", "lower_center"], scale: [20, 48], count: [1, 1], zones: ["top_left", "top_right"], props: 1 },
  core_selling_point: { executorType: "planner", facts: ["selling_point"], layouts: ["benefit_callout", "single_focus"], anchors: ["center_left", "center_right"], scale: [38, 65], count: [1, 1], zones: ["top_left", "top_right", "side_panel"], props: 2, factRefs: true },
  product_detail: { executorType: "planner", facts: ["product_name"], layouts: ["macro_detail", "detail_inset"], anchors: ["center", "center_left"], scale: [50, 85], count: [1, 1], zones: ["top_right", "bottom_right"], props: 1 },
  comparison: { executorType: "hybrid", facts: ["selling_point"], layouts: ["split_comparison", "paired_comparison"], anchors: ["distributed"], scale: [28, 48], count: [2, 2], zones: ["top_center", "bottom_center"], props: 0, factRefs: true },
  dimensions: { executorType: "deterministic", facts: ["dimensions"], layouts: ["dimension_diagram"], anchors: ["center"], scale: [45, 68], count: [1, 1], zones: ["side_panel", "bottom_center"], props: 0 },
  specification_table: { executorType: "deterministic", facts: ["dimensions"], layouts: ["specification_panel"], anchors: ["center_left", "center_right"], scale: [30, 52], count: [1, 1], zones: ["side_panel"], props: 0 },
  accessories: { executorType: "deterministic", facts: ["accessory"], layouts: ["included_items_grid"], anchors: ["distributed"], scale: [18, 48], count: [1, 6], zones: ["top_center", "bottom_center"], props: 0 },
  craft: { executorType: "hybrid", facts: ["craft"], layouts: ["process_steps", "craft_detail"], anchors: ["distributed", "center"], scale: [24, 55], count: [1, 4], zones: ["top_center", "bottom_center"], props: 1, factRefs: true },
  sku_series: { executorType: "deterministic", facts: ["registered_sku"], layouts: ["sku_lineup", "sku_grid"], anchors: ["distributed"], scale: [15, 38], count: [2, 12], zones: ["top_center", "bottom_center"], props: 0 },
  ingredients: { executorType: "deterministic", facts: ["ingredient"], layouts: ["ingredient_callouts"], anchors: ["center", "center_right"], scale: [30, 58], count: [1, 1], zones: ["side_panel", "top_left"], props: 2, factRefs: true },
  usage_advice: { executorType: "deterministic", facts: ["usage_advice"], layouts: ["instruction_steps"], anchors: ["center_left", "center_right"], scale: [24, 48], count: [1, 1], zones: ["side_panel", "bottom_center"], props: 1, factRefs: true },
  after_sales: { executorType: "deterministic", facts: ["after_sales"], layouts: ["service_badges"], anchors: ["center", "center_left"], scale: [30, 55], count: [1, 1], zones: ["side_panel", "bottom_center"], props: 0, factRefs: true },
  purchase_guide: { executorType: "hybrid", facts: ["product_name"], layouts: ["purchase_steps", "choice_guide"], anchors: ["center_left", "center_right"], scale: [28, 52], count: [1, 3], zones: ["top_center", "side_panel"], props: 1 }
};

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

function buildSkill(slotId, spec) {
  return deepFreeze({
    slotId,
    sceneType: slotId,
    executorType: spec.executorType,
    requiredFactTypes: spec.facts,
    requiredAssetRoles: ["product_identity"],
    compositionRules: {
      allowedLayoutTypes: spec.layouts,
      allowedProductAnchors: spec.anchors,
      productScaleRange: { min: spec.scale[0], max: spec.scale[1] },
      productCount: { min: spec.count[0], max: spec.count[1] }
    },
    copyRules: {
      allowed: true,
      safeZones: spec.zones,
      maxWords: 8,
      requireFactRefs: Boolean(spec.factRefs)
    },
    propRules: {
      allowedTypes: ["decorative", "surface", "contextual"],
      forbidProductLikeProps: true,
      maxCount: spec.props
    },
    variationAxes: ["composition.layoutType", "camera.viewAngle", "background.type"],
    suiteConsistencyAxes: [...SUITE_CONSISTENCY_AXES],
    negativeElements: [...COMMON_NEGATIVES]
  });
}

const SKILLS = deepFreeze(Object.fromEntries(
  Object.entries(SLOT_SPECS).map(([slotId, spec]) => [slotId, buildSkill(slotId, spec)])
));

function getSlotSkill(slotId) {
  const skill = SKILLS[String(slotId || "").trim()];
  if (!skill) throw createHttpError(400, "VALIDATION_ERROR", "Unknown slot skill", { slotId });
  return skill;
}

function requestsCompleteHeroLineup(userDirection) {
  const direction = String(userDirection || "").normalize("NFKC");
  return /(?:all\s+(?:products?|skus?|shades?|colou?r(?:ways?)?)|(?:展示|呈现|陈列)(?:全部|所有)(?:产品|商品|色号)|(?:全部|所有)(?:产品|商品|色号)(?:都|全部)?(?:展示|呈现|陈列))/iu.test(direction);
}

function getContextualSlotSkill(slotId, productVisualIr, userDirection = "") {
  const skill = getSlotSkill(slotId);
  const productCount = productVisualIr?.productCount;
  if (skill.slotId !== "hero" || !Number.isInteger(productCount) || productCount < 1 || productCount > 20
    || productCount === skill.compositionRules.productCount.min) return skill;
  const minimumCount = requestsCompleteHeroLineup(userDirection) ? productCount : 1;
  return deepFreeze({
    ...skill,
    compositionRules: {
      ...skill.compositionRules,
      productCount: { min: minimumCount, max: productCount }
    }
  });
}

module.exports = {
  COMMON_NEGATIVES,
  TEMU_SKILL_CATALOG_VERSION,
  getContextualSlotSkill,
  getSlotSkill
};
