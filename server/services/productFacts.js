const { createHttpError } = require("../utils/errors");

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

function normalizeProductFacts(input = {}) {
  const productName = text(input.productName);
  const sourceAssetIds = uniqueStrings(input.sourceAssetIds);
  if (!productName || sourceAssetIds.length === 0) {
    throw validation("productName and sourceAssetIds are required");
  }
  const brand = text(input.brand);
  const packageText = uniqueStrings(input.packageText);
  const skus = normalizeSkus(input.skus);
  return {
    productName,
    brand,
    packageText,
    skus,
    dimensions: text(input.dimensions),
    claims: uniqueStrings(input.claims),
    ingredients: uniqueStrings(input.ingredients),
    accessories: uniqueStrings(input.accessories),
    craft: uniqueStrings(input.craft),
    usageAdvice: uniqueStrings(input.usageAdvice),
    afterSales: uniqueStrings(input.afterSales),
    specifications: uniqueStrings(input.specifications),
    modelProfile: text(input.modelProfile),
    lockedText: uniqueStrings([brand, ...packageText, ...skus.flatMap((sku) => [sku.id, sku.label, sku.color, sku.specification])]),
    sourceAssetIds
  };
}

module.exports = {
  normalizeProductFacts,
  normalizeSkus,
  uniqueStrings
};
