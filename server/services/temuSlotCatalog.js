const { createHttpError } = require("../utils/errors");

const SLOT_CATALOG = Object.freeze([
  { id: "hero", group: "main", title: "首屏主视觉", description: "吸引眼球的首屏大图，展示产品整体形象" },
  { id: "usage_scene", group: "main", title: "使用场景图", description: "展示产品真实使用场景" },
  { id: "multi_angle", group: "main", title: "多角度图", description: "全方位展示产品外观细节" },
  { id: "ambient_scene", group: "main", title: "场景氛围图", description: "营造产品使用的氛围感" },
  { id: "model", group: "main", title: "模特图", description: "真人模特佩戴或使用产品的实拍展示", requiresModelProfile: true, requiredFacts: ["modelProfile"] },
  { id: "core_selling_point", group: "detail", title: "核心卖点图", description: "突出产品核心优势", restrictedClaim: true, requiredFacts: ["claims"] },
  { id: "product_detail", group: "detail", title: "商品细节图", description: "展示产品细节与质感" },
  { id: "comparison", group: "detail", title: "对比图", description: "展示使用前后效果对比", restrictedClaim: true, requiredFacts: ["claims"] },
  { id: "dimensions", group: "detail", title: "尺寸规格图", description: "展示产品尺寸规格对比", requiredFacts: ["dimensions"] },
  { id: "specification_table", group: "detail", title: "详细规格参数表", description: "清晰展示产品核心参数信息", requiredFacts: ["dimensions"] },
  { id: "accessories", group: "detail", title: "配件/赠品图", description: "明确购买权益全部物品", requiredFacts: ["accessories"] },
  { id: "craft", group: "detail", title: "工艺制作图", description: "展示产品制作工艺流程", requiredFacts: ["craft"] },
  { id: "sku_series", group: "detail", title: "系列展示图", description: "展示多款式/多 SKU 全系列产品", requiredFacts: ["skus"] },
  { id: "ingredients", group: "detail", title: "商品成分图", description: "展示产品成分或材质", requiredFacts: ["ingredients"] },
  { id: "usage_advice", group: "detail", title: "使用建议图", description: "展示正确使用方法与注意事项", requiredFacts: ["usageAdvice"] },
  { id: "after_sales", group: "detail", title: "售后保障图", description: "展示品牌售后承诺内容", requiredFacts: ["afterSales"] },
  { id: "purchase_guide", group: "detail", title: "购买引导图", description: "引导用户下单购买" }
]);

function validation(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function requiredFactValues(slot, facts = {}) {
  const values = (slot.requiredFacts || []).flatMap((field) => {
    const value = facts[field];
    if (!Array.isArray(value)) return value ? [value] : [];
    return value.flatMap((item) => (
      item && typeof item === "object" ? Object.values(item) : [item]
    ));
  });
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function hasValue(value) {
  return Array.isArray(value) ? value.length > 0 : Boolean(String(value || "").trim());
}

function invalidGroupedFactSkuIds(facts, field) {
  const skuFacts = Array.isArray(facts?.skuFacts) ? facts.skuFacts : [];
  const selectedSkuIds = [...new Set((Array.isArray(facts?.skus) ? facts.skus : [])
    .map((sku) => String(sku?.id || "").trim())
    .filter(Boolean))];
  const selectedSkuSet = new Set(selectedSkuIds);
  const groupedBySkuCode = new Map();
  for (const entry of skuFacts) {
    const skuCode = String(entry?.skuCode || "").trim();
    if (!groupedBySkuCode.has(skuCode)) groupedBySkuCode.set(skuCode, []);
    groupedBySkuCode.get(skuCode).push(entry);
  }
  if (selectedSkuIds.length) {
    const invalidSkuIds = selectedSkuIds.filter((skuId) => {
      const groups = groupedBySkuCode.get(skuId) || [];
      return groups.length !== 1 || !hasValue(groups[0]?.facts?.[field]);
    });
    const unexpectedSkuIds = skuFacts
      .filter((entry) => !selectedSkuSet.has(String(entry?.skuCode || "").trim()))
      .map((entry, index) => String(entry?.skuCode || entry?.skuId || entry?.label || index + 1).trim());
    return [...new Set([...invalidSkuIds, ...unexpectedSkuIds])];
  }
  return [...groupedBySkuCode.entries()]
    .filter(([, groups]) => groups.length !== 1 || !hasValue(groups[0]?.facts?.[field]))
    .map(([skuCode, groups], index) => String(skuCode || groups[0]?.skuId || groups[0]?.label || index + 1).trim());
}

function hasRequiredFact(facts, field) {
  if (hasValue(facts?.[field])) return true;
  const skuFacts = Array.isArray(facts?.skuFacts) ? facts.skuFacts : [];
  return skuFacts.length > 0 && invalidGroupedFactSkuIds(facts, field).length === 0;
}

function validateSelectedSlots(slotIds, facts = {}) {
  if (!Array.isArray(slotIds) || slotIds.length === 0) throw validation("At least one slot is required");
  if (new Set(slotIds).size !== slotIds.length) throw validation("Slot ids must be unique");
  const slots = slotIds.map((id) => SLOT_CATALOG.find((slot) => slot.id === id));
  const unknownIds = slotIds.filter((id, index) => !slots[index]);
  if (unknownIds.length) throw validation("Unknown slot id", { unknownIds });
  for (const slot of slots) {
    if (slot.requiresModelProfile && !facts.modelProfile) throw validation(`${slot.id} requires modelProfile`);
    for (const field of slot.requiredFacts || []) {
      if (!hasRequiredFact(facts, field)) {
        const missingSkuIds = invalidGroupedFactSkuIds(facts, field);
        const suffix = missingSkuIds.length ? ` for SKU ${missingSkuIds.join(", ")}` : "";
        throw validation(`${slot.id} requires ${field}${suffix}`, { field, missingSkuIds });
      }
    }
  }
  return slots;
}

function validatePromptPreflight(input = {}) {
  const slots = validateSelectedSlots(input.slotIds, input.facts);
  const standardAssets = Array.isArray(input.standardAssets) ? input.standardAssets.filter(Boolean) : [];
  const expectedAssetCount = Array.isArray(input.facts?.sourceAssetIds) ? input.facts.sourceAssetIds.length : 0;
  if (!standardAssets.length || standardAssets.length !== expectedAssetCount) {
    throw createHttpError(400, "ASSET_REQUIRED", "Prompt planning requires a standard product asset");
  }
  if (input.providerReadiness?.status === "MISCONFIGURED") {
    throw createHttpError(
      503,
      "PROMPT_AGENT_CONFIGURATION_ERROR",
      "Prompt optimization provider is not configured",
      { missing: input.providerReadiness.missing || [] }
    );
  }
  return slots;
}

module.exports = {
  SLOT_CATALOG,
  invalidGroupedFactSkuIds,
  requiredFactValues,
  validatePromptPreflight,
  validateSelectedSlots
};
