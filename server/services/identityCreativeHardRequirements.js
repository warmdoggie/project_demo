const { createHttpError } = require("../utils/errors");
const { buildForbiddenPhraseIr } = require("./identityCreativeForbidPolicy");

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function conflict(message, values) {
  throw createHttpError(409, "UNRESOLVABLE_CONSTRAINT", `UNRESOLVABLE_CONSTRAINT: ${message}`, {
    conflicts: [{ field: "userRequirements", values }]
  });
}

function parseDirection(value) {
  const source = String(value || "").normalize("NFKC").trim();
  const normalized = source.toLowerCase();
  const views = [];
  if (/(?:top[\s-]?down|overhead|俯拍|顶视)/u.test(normalized)) views.push({ cameraView: "top_down", elevation: "top_down" });
  if (/(?:low[\s-]?angle|仰拍|低机位)/u.test(normalized)) views.push({ cameraView: "low_angle", elevation: "low" });
  if (/(?:front[\s-]?(?:three[\s-]?quarter|3\/4)|三分之四)/u.test(normalized)) views.push({ cameraView: "front_three_quarter", elevation: "eye_level" });
  if (/(?:side\s+view|profile\s+view|侧面|侧视)/u.test(normalized)) views.push({ cameraView: "side", elevation: "eye_level" });
  if (/(?:multiple\s+views?|multi[\s-]?angle|多视角)/u.test(normalized)) views.push({ cameraView: "multiple", elevation: "eye_level" });
  if (/(?:front\s+view|正面|正视)/u.test(normalized) && !views.some((item) => item.cameraView === "front_three_quarter")) views.push({ cameraView: "front", elevation: "eye_level" });
  if (views.length > 1) conflict("natural-language direction contains incompatible camera requirements", views.map((item) => item.cameraView));
  const result = views[0] ? { ...views[0] } : {};
  if (/(?:eye[\s-]?level|平视)/u.test(normalized)) {
    if (result.elevation && result.elevation !== "eye_level") conflict("natural-language direction contains incompatible elevations", [result.elevation, "eye_level"]);
    result.elevation = "eye_level";
    if (!result.cameraView) result.cameraView = "eye_level";
  }
  if (/(?:no|without)\s+(?:a\s+)?(?:pedestal|plinth|stand)|(?:不要|无|禁止).{0,4}(?:底座|展台)/u.test(normalized)) {
    result.forbidden = ["pedestal"];
  }
  if (/(?:single\s+product|one\s+product|单个产品|单品)/u.test(normalized)) {
    result.productCount = 1;
    result.grouping = "single";
  }
  if (/(?:paired|two\s+products?|双瓶|两个产品)/u.test(normalized)) {
    if (result.productCount && result.productCount !== 2) conflict("natural-language direction contains incompatible product counts", [result.productCount, 2]);
    result.productCount = 2;
    result.grouping = "paired";
  }
  return result;
}

const PRESERVE_TARGETS = Object.freeze([
  ["product_identity", /^(?:product(?: identity)?|entire product|identity|产品身份|产品本体|商品本体)$/iu],
  ["logo", /^(?:logo|brand mark|标志|徽标)$/iu],
  ["packaging_text", /^(?:packag(?:e|ing) text|text|包装文字|包装文本|包装文案)$/iu],
  ["color", /^(?:colou?r|colou?rs|颜色|色彩)$/iu],
  ["material", /^(?:material|materials|材质|材料)$/iu],
  ["structure", /^(?:structure|shape|geometry|结构|形状|几何)$/iu]
]);

function parsePreserve(values) {
  if (!Array.isArray(values)) return [];
  return unique(values.flatMap((value) => {
    const source = String(value || "").normalize("NFKC").trim();
    if (!source) return [];
    const target = PRESERVE_TARGETS.find(([, pattern]) => pattern.test(source))?.[0];
    if (!target) conflict("preserve target is ambiguous or unsupported", [source]);
    return [target];
  }));
}

function structureIdentityCreativeHardRequirements({ planDirection, slotDirection, preserve = [], forbid = [] } = {}) {
  const plan = parseDirection(planDirection);
  const slot = parseDirection(slotDirection);
  const preserveIdentity = parsePreserve(preserve);
  if (preserveIdentity.length) plan.preserveIdentity = preserveIdentity;
  let forbidden;
  try {
    const explicitForbidden = buildForbiddenPhraseIr(Array.isArray(forbid) ? forbid : []);
    const planForbidden = buildForbiddenPhraseIr(plan.forbidden || []);
    const slotForbidden = buildForbiddenPhraseIr(slot.forbidden || []);
    const mergedForbidden = [...explicitForbidden, ...planForbidden, ...slotForbidden];
    forbidden = buildForbiddenPhraseIr([
      ...new Map(mergedForbidden.map((item) => [item.phrase, item])).values()
    ]);
    if (plan.forbidden) plan.forbidden = planForbidden;
    if (slot.forbidden) slot.forbidden = slotForbidden;
  } catch (error) {
    conflict("forbid must contain bounded safe object/property noun phrases", [error.details?.value || error.message]);
  }
  const merged = {
    ...plan,
    ...slot,
    forbidden
  };
  if (!merged.forbidden.length) delete merged.forbidden;
  return { plan, slot, merged };
}

module.exports = { structureIdentityCreativeHardRequirements };
