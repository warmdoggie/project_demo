const { selectApplicableFields } = require("./annotationSchema");

/**
 * Which ontology fields may become *locked* slot-template content.
 *
 * Template extraction computes per-field consistency across a slot's sample images and locks the
 * consistent ones. That statistic is blind: a brand name, a product shape or a palette value would
 * look perfectly consistent if the samples happen to share it, and locking it would then force every
 * future suite onto that brand, product or colour — while those are exactly the inputs each suite
 * must supply itself.
 *
 * So the split is by *kind of value*, not by domain convenience:
 *
 * - Structural / craft values may be locked — they describe how a slot is composed and shot.
 * - Look / style values may never be locked — they are the current suite's look, and they belong to
 *   the L1 style contract, which is derived from the user's own requirements for this suite.
 *
 * Precedence when layers disagree is L0 facts > L1 this-suite style > L2 slot statistics > L3 AI
 * proposals. The positive domain gate below is deliberate: a newly added ontology field stays out of
 * templates until someone decides it belongs there.
 */

/** Domains whose fields describe composition and craft rather than look. */
const TEMPLATE_DOMAINS = Object.freeze(["D03", "D04", "D05", "D06", "D08", "D09"]);

/**
 * Fields inside those domains that still describe *look* and therefore belong to L1, not to a
 * template. Listed explicitly so the exclusion is reviewable rather than implied.
 */
const SUITE_OWNED_FIELD_IDS = Object.freeze([
  "D06.F044", // 光线软硬 — 套图质感，由 L1 风格契约给出
  "D06.F045", // 明暗反差
  "D06.F046", // 补光程度
  "D07.F051", // 主导色 — 具体色值由 L1 色板给出
  "D07.F052", // 辅助色与强调色
  "D07.F053", // 色温
  "D07.F054", // 明度结构
  "D07.F055", // 饱和度
  "D07.F056", // 色彩对比
  "D07.F057", // 配色关系
  "D08.F059", // 背景颜色 — 具体色值由 L1 色板给出（背景家族仍可锁）
  "D12.F089", // 视觉风格族 — 当次用户需求决定
  "D12.F090", // 品牌语气
  "D12.F091", // 情绪氛围
  "D12.F092", // 时代与趋势感
  "D12.F093", // 价格感知
  "D12.F094" // 新奇度
]);

/**
 * Generation mappings that must never be locked into a template: `identity_lock` fields are
 * per-suite input (brand, product, packaging text) and `evaluation_rule` fields exist to grade
 * output rather than to describe a shot.
 */
const NON_TEMPLATE_GENERATION_MAPPINGS = Object.freeze(["identity_lock", "evaluation_rule"]);

function isTemplateEligibleField(field) {
  if (!field || !TEMPLATE_DOMAINS.includes(field.domainId)) return false;
  if (SUITE_OWNED_FIELD_IDS.includes(field.fieldId)) return false;
  return !NON_TEMPLATE_GENERATION_MAPPINGS.includes(field.generationMapping);
}

function selectTemplateFields(context) {
  return selectApplicableFields(context).filter(isTemplateEligibleField);
}

/**
 * Fields that must never be locked because each suite supplies them. Everything outside the
 * template allowlist is suite-owned by definition, so this is the complement of the allowlist.
 */
function selectSuiteOwnedFields(context) {
  return selectApplicableFields(context).filter((field) => !isTemplateEligibleField(field));
}

module.exports = {
  NON_TEMPLATE_GENERATION_MAPPINGS,
  SUITE_OWNED_FIELD_IDS,
  TEMPLATE_DOMAINS,
  isTemplateEligibleField,
  selectSuiteOwnedFields,
  selectTemplateFields
};
