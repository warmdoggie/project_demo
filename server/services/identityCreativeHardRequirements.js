const { createHttpError } = require("../utils/errors");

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

function structureIdentityCreativeHardRequirements({ planDirection, slotDirection, preserve = [], forbid = [] } = {}) {
  const plan = parseDirection(planDirection);
  const slot = parseDirection(slotDirection);
  const merged = {
    ...plan,
    ...slot,
    preserve: unique([...(Array.isArray(preserve) ? preserve : [])].map((item) => String(item || "").trim())),
    forbidden: unique([
      ...(Array.isArray(forbid) ? forbid : []),
      ...(plan.forbidden || []),
      ...(slot.forbidden || [])
    ].map((item) => String(item || "").trim()))
  };
  if (!merged.preserve.length) delete merged.preserve;
  if (!merged.forbidden.length) delete merged.forbidden;
  return { plan, slot, merged };
}

module.exports = { structureIdentityCreativeHardRequirements };
