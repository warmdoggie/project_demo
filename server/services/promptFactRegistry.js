function normalizedText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function fact(factId, type, value, lockLevel = "exact", extra = {}) {
  const normalized = normalizedText(value);
  if (!normalized) return null;
  return {
    factId,
    type,
    value: normalized,
    lockLevel,
    source: "manual_verified",
    ...extra
  };
}

function listFacts(prefix, type, values, lockLevel = "exact") {
  return (Array.isArray(values) ? values : []).map((value, index) => fact(
    `${prefix}_${String(index + 1).padStart(3, "0")}`,
    type,
    value,
    lockLevel,
    lockLevel === "reference_only" ? { approvedCopy: [] } : {}
  )).filter(Boolean);
}

function buildFactRegistry(facts = {}) {
  const entries = [
    fact("product_name", "product_name", facts.productName),
    fact("brand_name", "brand", facts.brand),
    ...listFacts("package_text", "package_text", facts.packageText),
    ...listFacts("claim", "selling_point", facts.claims, "reference_only"),
    ...listFacts("ingredient", "ingredient", facts.ingredients),
    ...listFacts("accessory", "accessory", facts.accessories),
    ...listFacts("craft", "craft", facts.craft),
    ...listFacts("usage_advice", "usage_advice", facts.usageAdvice),
    ...listFacts("after_sales", "after_sales", facts.afterSales),
    ...listFacts("specification", "specification", facts.specifications),
    fact("dimension_text", "dimensions", facts.dimensions),
    fact("model_profile", "model_profile", facts.modelProfile)
  ].filter(Boolean);

  for (const [index, sku] of (facts.skus || []).entries()) {
    const suffix = String(index + 1).padStart(3, "0");
    entries.push(
      fact(`sku_${suffix}_id`, "registered_sku", sku.id),
      fact(`sku_${suffix}_label`, "sku_label", sku.label),
      fact(`sku_${suffix}_color`, "sku_color", sku.color),
      fact(`sku_${suffix}_specification`, "sku_specification", sku.specification)
    );
  }

  const compact = entries.filter(Boolean);
  return {
    facts: compact,
    byId: Object.fromEntries(compact.map((item) => [item.factId, item]))
  };
}

module.exports = {
  buildFactRegistry
};
