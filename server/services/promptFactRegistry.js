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

  const skuFactLabels = {
    dimensions: "dimensions",
    packageText: "package",
    claims: "claims",
    ingredients: "ingredients",
    accessories: "accessories",
    craft: "craft",
    usageAdvice: "usage",
    afterSales: "after-sales"
  };
  const skuFacts = Array.isArray(facts.skuFacts) ? facts.skuFacts : [];
  const explicitEmptyFields = new Set(Object.keys(skuFactLabels).filter((field) => {
    const values = skuFacts.map((sku) => {
      const value = sku?.facts?.[field];
      return Array.isArray(value)
        ? value.map(normalizedText).filter(Boolean).join("; ")
        : normalizedText(value);
    });
    return values.some(Boolean) && values.some((value) => !value);
  }));
  for (const [skuIndex, sku] of skuFacts.entries()) {
    const identity = [sku.skuCode, sku.label].map(normalizedText).filter(Boolean).join(" | ") || normalizedText(sku.skuId);
    for (const [fieldIndex, [field, label]] of Object.entries(skuFactLabels).entries()) {
      const rawValue = sku?.facts?.[field];
      let rendered = Array.isArray(rawValue)
        ? rawValue.map(normalizedText).filter(Boolean).join("; ")
        : normalizedText(rawValue);
      if (!rendered && explicitEmptyFields.has(field)) rendered = "explicitly empty";
      if (!rendered) continue;
      entries.push(fact(
        `sku_fact_${String(skuIndex + 1).padStart(3, "0")}_${String(fieldIndex + 1).padStart(3, "0")}`,
        "sku_specific_fact",
        `SKU ${identity} · ${label}: ${rendered}`,
        field === "claims" ? "reference_only" : "exact"
      ));
    }
  }

  const compact = entries.filter(Boolean);
  return deepFreeze({
    facts: compact,
    byId: Object.fromEntries(compact.map((item) => [item.factId, item]))
  });
}

function validateFactRegistry(registry) {
  if (!registry || typeof registry !== "object" || Array.isArray(registry) || !Array.isArray(registry.facts) || !registry.byId || typeof registry.byId !== "object" || Array.isArray(registry.byId)) {
    throw new Error("Fact registry must contain canonical facts and byId metadata");
  }
  const ids = new Set();
  registry.facts.forEach((entry) => {
    const required = ["factId", "type", "value", "lockLevel", "source"];
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || required.some((key) => typeof entry[key] !== "string" || !entry[key].trim()) || ids.has(entry.factId)
      || !["exact", "reference_only"].includes(entry.lockLevel) || entry.source !== "manual_verified") {
      throw new Error("Fact registry contains invalid authoritative metadata");
    }
    ids.add(entry.factId);
    if (!Object.prototype.hasOwnProperty.call(registry.byId, entry.factId) || !isDeepStrictEqual(registry.byId[entry.factId], entry)) {
      throw new Error("Fact registry byId metadata must match facts");
    }
  });
  if (Object.keys(registry.byId).length !== ids.size || Object.keys(registry.byId).some((factId) => !ids.has(factId))) {
    throw new Error("Fact registry byId metadata must be bijective");
  }
  return true;
}

module.exports = {
  buildFactRegistry,
  validateFactRegistry
};
const { isDeepStrictEqual } = require("node:util");
const { deepFreeze } = require("../visualOntology/artifactSchema");
