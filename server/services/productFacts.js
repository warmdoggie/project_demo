const { createHttpError } = require("../utils/errors");
const { sanitizePromptInput } = require("./promptInputSafety");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : [values]).map(text).filter(Boolean))];
}

function validation(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function normalizeSkus(value) {
  const skus = Array.isArray(value) ? value.map((sku) => ({
    id: text(sku?.id),
    label: text(sku?.label),
    color: text(sku?.color),
    specification: text(sku?.specification)
  })) : [];
  if (skus.some((sku) => !sku.id)) throw validation("Each SKU requires an id");
  if (new Set(skus.map((sku) => sku.id)).size !== skus.length) throw validation("SKU ids must be unique");
  return skus;
}

function normalizeOptionalFacts(input = {}) {
  const safeInput = sanitizePromptInput(input, { maxStringLength: 2000, maxTotalLength: 20000 });
  return {
    packageText: uniqueStrings(safeInput.packageText),
    dimensions: text(safeInput.dimensions),
    claims: uniqueStrings(safeInput.claims),
    ingredients: uniqueStrings(safeInput.ingredients),
    accessories: uniqueStrings(safeInput.accessories),
    craft: uniqueStrings(safeInput.craft),
    usageAdvice: uniqueStrings(safeInput.usageAdvice),
    afterSales: uniqueStrings(safeInput.afterSales)
  };
}

function normalizeProductFacts(input = {}) {
  const safeInput = sanitizePromptInput(input, { maxStringLength: 2000, maxTotalLength: 20000 });
  const productName = text(safeInput.productName);
  const sourceAssetIds = uniqueStrings(safeInput.sourceAssetIds);
  if (!productName || sourceAssetIds.length === 0) {
    throw validation("productName and sourceAssetIds are required");
  }
  const brand = text(safeInput.brand);
  const packageText = uniqueStrings(safeInput.packageText);
  const skus = normalizeSkus(safeInput.skus);
  return {
    productName,
    brand,
    packageText,
    skus,
    dimensions: text(safeInput.dimensions),
    claims: uniqueStrings(safeInput.claims),
    ingredients: uniqueStrings(safeInput.ingredients),
    accessories: uniqueStrings(safeInput.accessories),
    craft: uniqueStrings(safeInput.craft),
    usageAdvice: uniqueStrings(safeInput.usageAdvice),
    afterSales: uniqueStrings(safeInput.afterSales),
    specifications: uniqueStrings(safeInput.specifications),
    modelProfile: text(safeInput.modelProfile),
    lockedText: uniqueStrings([brand, ...packageText, ...skus.flatMap((sku) => [sku.id, sku.label, sku.color, sku.specification])]),
    sourceAssetIds,
    skuFacts: Array.isArray(safeInput.skuFacts)
      ? safeInput.skuFacts.map((entry) => ({
        skuId: text(entry?.skuId),
        skuCode: text(entry?.skuCode),
        label: text(entry?.label),
        color: text(entry?.color),
        specification: text(entry?.specification),
        facts: normalizeOptionalFacts(entry?.facts)
      })).filter((entry) => entry.skuId && entry.skuCode)
      : []
  };
}

module.exports = {
  normalizeProductFacts,
  normalizeOptionalFacts,
  normalizeSkus,
  uniqueStrings
};
