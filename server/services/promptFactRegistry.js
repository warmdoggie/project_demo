const { isDeepStrictEqual } = require("node:util");
const { createHttpError } = require("../utils/errors");
const { deepFreeze } = require("../visualOntology/artifactSchema");

const FACT_ID_BY_TYPE = Object.freeze({
  product_name: /^product_name$/,
  brand: /^brand_name$/,
  package_text: /^package_text_\d{3}$/,
  selling_point: /^claim_\d{3}$/,
  ingredient: /^ingredient_\d{3}$/,
  accessory: /^accessory_\d{3}$/,
  craft: /^craft_\d{3}$/,
  usage_advice: /^usage_advice_\d{3}$/,
  after_sales: /^after_sales_\d{3}$/,
  specification: /^specification_\d{3}$/,
  dimensions: /^dimension_text$/,
  model_profile: /^model_profile$/,
  registered_sku: /^sku_\d{3}_id$/,
  sku_label: /^sku_\d{3}_label$/,
  sku_color: /^sku_\d{3}_color$/,
  sku_specification: /^sku_\d{3}_specification$/,
  sku_specific_fact: /^sku_fact_\d{3}_\d{3}$/
});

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
        field === "claims" ? "reference_only" : "exact",
        field === "claims" ? { approvedCopy: [] } : {}
      ));
    }
  }

  const evidenceRefs = [...new Set((Array.isArray(facts.sourceAssetIds) ? facts.sourceAssetIds : [])
    .map(normalizedText).filter(Boolean))].sort();
  const compact = entries.filter(Boolean).map((item) => ({ ...item, evidenceRefs }));
  return validateFactRegistry({ facts: compact, byId: Object.fromEntries(compact.map((item) => [item.factId, item])) });
}

function validateFactRegistry(registry) {
  if (!registry || typeof registry !== "object" || Array.isArray(registry) || Object.keys(registry).length !== 2
    || !Object.prototype.hasOwnProperty.call(registry, "facts") || !Object.prototype.hasOwnProperty.call(registry, "byId")
    || !Array.isArray(registry.facts) || !registry.byId || typeof registry.byId !== "object" || Array.isArray(registry.byId)) {
    throw createHttpError(400, "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", "Fact registry must contain only canonical facts and byId metadata");
  }
  const ids = new Set();
  const canonicalFacts = registry.facts.map((entry) => {
    const required = ["factId", "type", "value", "lockLevel", "source", "evidenceRefs"];
    const keys = entry && typeof entry === "object" && !Array.isArray(entry) ? Object.keys(entry) : [];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || required.some((key) => !Object.prototype.hasOwnProperty.call(entry, key))
      || keys.some((key) => !required.includes(key) && key !== "approvedCopy")
      || ["factId", "type", "value", "lockLevel", "source"].some((key) => typeof entry[key] !== "string" || !entry[key].trim())
      || ids.has(entry.factId) || !FACT_ID_BY_TYPE[entry.type]?.test(entry.factId)
      || !["exact", "reference_only"].includes(entry.lockLevel) || entry.source !== "manual_verified"
      || !Array.isArray(entry.evidenceRefs) || entry.evidenceRefs.some((ref) => typeof ref !== "string" || !ref.trim())
      || new Set(entry.evidenceRefs).size !== entry.evidenceRefs.length
      || entry.evidenceRefs.some((ref, index) => index > 0 && entry.evidenceRefs[index - 1] >= ref)
      || (entry.lockLevel === "reference_only" && (!Array.isArray(entry.approvedCopy) || entry.approvedCopy.some((value) => typeof value !== "string")))
      || (entry.lockLevel !== "reference_only" && Object.prototype.hasOwnProperty.call(entry, "approvedCopy"))) {
      throw createHttpError(400, "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", "Fact registry contains invalid canonical identity, type, source, or evidence metadata");
    }
    ids.add(entry.factId);
    if (!Object.prototype.hasOwnProperty.call(registry.byId, entry.factId) || !isDeepStrictEqual(registry.byId[entry.factId], entry)) {
      throw createHttpError(400, "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", "Fact registry byId metadata must match facts");
    }
    return {
      factId: entry.factId,
      type: entry.type,
      value: entry.value,
      lockLevel: entry.lockLevel,
      source: entry.source,
      evidenceRefs: [...entry.evidenceRefs],
      ...(Object.prototype.hasOwnProperty.call(entry, "approvedCopy") ? { approvedCopy: [...entry.approvedCopy] } : {})
    };
  });
  if (Object.keys(registry.byId).length !== ids.size || Object.keys(registry.byId).some((factId) => !ids.has(factId))) {
    throw createHttpError(400, "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", "Fact registry byId metadata must be bijective");
  }
  const canonical = { facts: canonicalFacts, byId: Object.fromEntries(canonicalFacts.map((entry) => [entry.factId, entry])) };
  return deepFreeze(canonical);
}

module.exports = {
  buildFactRegistry,
  validateFactRegistry
};
