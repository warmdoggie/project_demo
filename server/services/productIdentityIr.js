const { createHttpError } = require("../utils/errors");

const SCHEMA_VERSION = "product-identity-ir-v2";
const MIN_TRUSTED_CONFIDENCE = 0.8;
const REFERENCE_ROLES = new Set(["canonical_product_identity", "product_identity_detail"]);
const ANCHOR_FIELDS = ["textAnchors", "logoAnchors", "colorRegions", "materialRegions"];
const ROOT_FIELDS = [
  "schemaVersion", "canonicalPrimaryAssetId", "referenceAssets", "components", "relations",
  ...ANCHOR_FIELDS, "verifiedFacts", "visualObservations", "mustPreserve", "allowedChanges", "uncertainties"
];
const CLAIM_TYPES = ["claim", "efficacy", "ingredient", "certification", "sales"];

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function object(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${field} must be an object`, { field });
  return value;
}

function array(value, field) {
  if (!Array.isArray(value)) fail(`${field} must be an array`, { field });
  return value;
}

function text(value, field) {
  if (typeof value !== "string" || !value.trim()) fail(`${field} must be a non-empty string`, { field });
  return value.trim();
}

function validConfidence(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function validateEvidence(item, knownAssetIds, field) {
  object(item, field);
  const assetId = text(item.assetId, `${field}.assetId`);
  if (!knownAssetIds.has(assetId)) fail(`${field}.assetId is unknown`, { field: `${field}.assetId`, assetId });
  const [x1, y1, x2, y2] = Array.isArray(item.region) ? item.region : [];
  if (!Array.isArray(item.region) || item.region.length !== 4
    || ![x1, y1, x2, y2].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) || x1 >= x2 || y1 >= y2) {
    fail(`${field}.region is invalid`, { field: `${field}.region` });
  }
  if (!validConfidence(item.confidence)) fail(`${field}.confidence is invalid`, { field: `${field}.confidence` });
}

function validateEvidenceBackedItems(items, knownAssetIds, field, idField) {
  array(items, field).forEach((item, index) => {
    const itemField = `${field}.${text(item?.[idField], `${field}.${index}.${idField}`)}`;
    const evidence = array(item.evidence, `${itemField}.evidence`);
    if (!evidence.length) fail(`${itemField}.evidence is required`, { field: `${itemField}.evidence` });
    evidence.forEach((entry, evidenceIndex) => validateEvidence(entry, knownAssetIds, `${itemField}.evidence.${evidenceIndex}`));
  });
}

function observationType(value) {
  return [value?.type, value?.category, value?.claimType].filter(Boolean).join("_").toLowerCase();
}

function isClaimObservation(value) {
  const type = observationType(value);
  return value?.isClaim === true || CLAIM_TYPES.some((claimType) => type.includes(claimType));
}

function isConflicting(value) {
  return value?.conflicting === true || value?.conflict === true || value?.status === "conflicting";
}

function isOccluded(value) {
  return value?.occluded === true || value?.visibility === "occluded" || value?.visibility === "hidden";
}

function minimumEvidenceConfidence(item) {
  const values = (item?.evidence || []).map((entry) => entry?.confidence).filter(Number.isFinite);
  return values.length ? Math.min(...values) : null;
}

function validateProductIdentityIr(value, assets = []) {
  const ir = object(value, "productIdentityIr");
  const unknownFields = Object.keys(ir).filter((field) => !ROOT_FIELDS.includes(field));
  const missingFields = ROOT_FIELDS.filter((field) => !(field in ir));
  if (unknownFields.length || missingFields.length) {
    fail("productIdentityIr has an invalid schema", {
      field: "productIdentityIr",
      unknown: unknownFields,
      missing: missingFields,
      issues: [
        ...missingFields.map((field) => ({ field: `productIdentityIr.${field}`, issueType: "missing" })),
        ...unknownFields.map((field) => ({ field: `productIdentityIr.${field}`, issueType: "unknown" }))
      ]
    });
  }
  if (ir.schemaVersion !== SCHEMA_VERSION) fail("Unsupported ProductIdentityIR schema", { field: "productIdentityIr.schemaVersion" });

  const knownAssetIds = new Set(array(assets, "assets").map((asset, index) => text(asset?.id, `assets.${index}.id`)));
  const references = array(ir.referenceAssets, "productIdentityIr.referenceAssets");
  if (!references.length) fail("At least one product identity asset is required", { field: "productIdentityIr.referenceAssets" });
  const seenReferences = new Set();
  references.forEach((reference, index) => {
    object(reference, `productIdentityIr.referenceAssets.${index}`);
    const assetId = text(reference.assetId, `productIdentityIr.referenceAssets.${index}.assetId`);
    if (!knownAssetIds.has(assetId)) fail(`productIdentityIr.referenceAssets.${index}.assetId is unknown`, { assetId });
    if (seenReferences.has(assetId)) fail("Product identity assets must be unique", { assetId });
    seenReferences.add(assetId);
    if (!REFERENCE_ROLES.has(reference.role)) fail(`productIdentityIr.referenceAssets.${index}.role is invalid`, { role: reference.role });
    if (!Number.isInteger(reference.order) || reference.order !== index) fail("Product identity asset order is invalid", { field: `productIdentityIr.referenceAssets.${index}.order` });
    text(reference.view, `productIdentityIr.referenceAssets.${index}.view`);
    if (!validConfidence(reference.confidence)) fail(`productIdentityIr.referenceAssets.${index}.confidence is invalid`, { field: `productIdentityIr.referenceAssets.${index}.confidence` });
  });
  const canonical = references.filter((reference) => reference.role === "canonical_product_identity");
  if (canonical.length !== 1) fail("Exactly one canonical product identity asset is required", { field: "productIdentityIr.referenceAssets" });
  if (canonical[0].order !== 0 || references[0] !== canonical[0]) fail("Canonical product identity asset must have order 0", { field: "productIdentityIr.referenceAssets.0" });
  if (text(ir.canonicalPrimaryAssetId, "productIdentityIr.canonicalPrimaryAssetId") !== canonical[0].assetId) {
    fail("canonicalPrimaryAssetId must identify the canonical product identity asset", { field: "productIdentityIr.canonicalPrimaryAssetId" });
  }

  validateEvidenceBackedItems(ir.components, knownAssetIds, "components", "componentId");
  for (const field of ANCHOR_FIELDS) {
    validateEvidenceBackedItems(ir[field], knownAssetIds, field, "anchorId");
    ir[field].forEach((anchor, index) => {
      if (isClaimObservation(anchor)) fail("Image-derived claims cannot become identity anchors", { field: `${field}.${index}` });
    });
  }
  const componentIds = new Set(ir.components.map((component) => component.componentId));
  ir.components.forEach((component) => {
    if (component.parentComponentId !== null && component.parentComponentId !== undefined && !componentIds.has(component.parentComponentId)) {
      fail(`components.${component.componentId}.parentComponentId is unknown`, { field: `components.${component.componentId}.parentComponentId` });
    }
  });
  array(ir.relations, "productIdentityIr.relations").forEach((relation, index) => {
    object(relation, `productIdentityIr.relations.${index}`);
    text(relation.type, `productIdentityIr.relations.${index}.type`);
    const subject = text(relation.subject, `productIdentityIr.relations.${index}.subject`);
    if (!componentIds.has(subject)) fail(`productIdentityIr.relations.${index}.subject is unknown`, { subject });
    const objects = array(relation.objects, `productIdentityIr.relations.${index}.objects`);
    if (!objects.length || objects.some((componentId) => !componentIds.has(componentId))) {
      fail(`productIdentityIr.relations.${index}.objects contains an unknown component`, { objects });
    }
  });

  object(ir.verifiedFacts, "productIdentityIr.verifiedFacts");
  array(ir.visualObservations, "productIdentityIr.visualObservations").forEach((observation, index) => {
    object(observation, `productIdentityIr.visualObservations.${index}`);
    if (isClaimObservation(observation)) fail("Visual observations cannot become product claims", { field: `productIdentityIr.visualObservations.${index}` });
    if (!validConfidence(observation.confidence) || observation.confidence < MIN_TRUSTED_CONFIDENCE || isConflicting(observation)) {
      fail("Low-confidence or conflicting visual observations must remain uncertainties", { field: `productIdentityIr.visualObservations.${index}` });
    }
  });
  array(ir.mustPreserve, "productIdentityIr.mustPreserve");
  array(ir.allowedChanges, "productIdentityIr.allowedChanges");
  array(ir.uncertainties, "productIdentityIr.uncertainties").forEach((uncertainty, index) => object(uncertainty, `productIdentityIr.uncertainties.${index}`));
  return clone(ir);
}

function normalizedUncertainty(item, fallbackId, reason) {
  if (typeof item === "string") return { observationId: fallbackId, reason, observation: item, source: "visual_analysis" };
  const observation = object(item, fallbackId);
  return {
    observationId: String(observation.observationId || observation.componentId || observation.anchorId || fallbackId),
    reason: String(observation.reason || reason),
    observation: clone(observation),
    source: "visual_analysis"
  };
}

function blockingIssues(visualAnalysis, identityAssets) {
  const issues = [...(Array.isArray(visualAnalysis.blockingIssues) ? visualAnalysis.blockingIssues : [])];
  if (visualAnalysis.productCount !== undefined && visualAnalysis.productCount !== 1) issues.push({ type: "different_products", productCount: visualAnalysis.productCount });
  if (visualAnalysis.differentProducts === true || visualAnalysis.identityConflict === true) issues.push({ type: "different_products" });
  if (visualAnalysis.keyRegionOccluded === true || visualAnalysis.criticalIdentityOccluded === true) issues.push({ type: "key_region_occluded" });
  if (visualAnalysis.assetRoleAmbiguous === true) issues.push({ type: "asset_role_ambiguous" });
  if (identityAssets.some((asset) => asset?.role === "ambiguous" || (Number.isFinite(asset?.roleConfidence) && asset.roleConfidence < MIN_TRUSTED_CONFIDENCE))) {
    issues.push({ type: "asset_role_ambiguous" });
  }
  return issues;
}

function legacyAnchors(visualAnalysis) {
  const anchors = { textAnchors: [], logoAnchors: [], colorRegions: [], materialRegions: [] };
  for (const anchor of visualAnalysis.identityAnchors || []) {
    const normalized = {
      anchorId: String(anchor.anchorId || `${anchor.type || "identity"}_${anchors.textAnchors.length + anchors.logoAnchors.length + 1}`),
      type: anchor.type,
      value: anchor.value,
      text: anchor.value,
      evidence: [{ assetId: anchor.assetId, region: anchor.evidenceRegion, confidence: anchor.confidence }]
    };
    if (String(anchor.type || "").toLowerCase().includes("logo")) anchors.logoAnchors.push(normalized);
    else anchors.textAnchors.push(normalized);
  }
  return anchors;
}

function buildProductIdentityIr({ facts = {}, identityAssets = [], visualAnalysis = {} } = {}) {
  object(facts, "facts");
  object(visualAnalysis, "visualAnalysis");
  if (!Array.isArray(identityAssets) || !identityAssets.length) fail("At least one product identity asset is required", { field: "identityAssets" });
  const assets = identityAssets.map((asset, index) => {
    object(asset, `identityAssets.${index}`);
    return { ...asset, id: text(asset.id, `identityAssets.${index}.id`) };
  });
  if (new Set(assets.map((asset) => asset.id)).size !== assets.length) fail("Product identity assets must be unique", { field: "identityAssets" });
  const analyzedReferences = Array.isArray(visualAnalysis.referenceAssets) ? visualAnalysis.referenceAssets : [];
  const analyzedById = new Map(analyzedReferences.map((reference) => [reference?.assetId, reference]));
  if (analyzedReferences.length && (analyzedReferences.length !== assets.length || assets.some((asset) => !analyzedById.has(asset.id)))) {
    fail("Visual identity asset roles must cover every supplied identity asset", { field: "visualAnalysis.referenceAssets" });
  }
  const roleSources = analyzedReferences.length ? analyzedReferences : assets;
  const explicitCanonical = roleSources.filter((asset) => asset.role === "canonical_product_identity");
  if (analyzedReferences.length && (explicitCanonical.length !== 1
    || analyzedReferences.some((reference) => !REFERENCE_ROLES.has(reference.role) || !validConfidence(reference.confidence) || reference.confidence < MIN_TRUSTED_CONFIDENCE))) {
    fail("Product identity asset roles are ambiguous", { field: "visualAnalysis.referenceAssets" });
  }
  if (explicitCanonical.length > 1) fail("Exactly one canonical product identity asset is required", { field: "identityAssets" });
  const issues = blockingIssues(visualAnalysis, assets);
  if (issues.length) fail("Product identity cannot be established from the supplied assets", { field: "visualAnalysis", issues: clone(issues) });

  const canonicalSource = explicitCanonical[0] || roleSources[0];
  const canonical = assets.find((asset) => asset.id === (canonicalSource.assetId || canonicalSource.id));
  const orderedAssets = [canonical, ...assets.filter((asset) => asset.id !== canonical.id)];
  const referenceAssets = orderedAssets.map((asset, index) => {
    const source = analyzedById.get(asset.id) || asset;
    return {
      assetId: asset.id,
      role: index === 0 ? "canonical_product_identity" : "product_identity_detail",
      order: index,
      view: String(source.view || (index === 0 ? "front" : "detail")),
      confidence: validConfidence(source.confidence) ? source.confidence : 1
    };
  });
  const uncertainties = (visualAnalysis.uncertainties || []).map((item, index) => normalizedUncertainty(item, `uncertainty_${index + 1}`, "reported_uncertainty"));

  function trustedIdentityItems(items, field) {
    return (Array.isArray(items) ? items : []).filter((item, index) => {
      const confidence = minimumEvidenceConfidence(item);
      if (confidence === null) fail(`${field}.${index}.evidence is required`, { field: `${field}.${index}.evidence` });
      if (isClaimObservation(item) || confidence < MIN_TRUSTED_CONFIDENCE || isConflicting(item) || isOccluded(item)) {
        uncertainties.push(normalizedUncertainty(item, item?.componentId || item?.anchorId || `${field}_${index + 1}`, isClaimObservation(item) ? "unverified_visual_claim" : isOccluded(item) ? "occluded" : isConflicting(item) ? "conflicting" : "low_confidence"));
        return false;
      }
      return true;
    }).map(clone);
  }

  const components = trustedIdentityItems(visualAnalysis.components, "components");
  const suppliedAnchors = Object.fromEntries(ANCHOR_FIELDS.map((field) => [field, visualAnalysis[field]]));
  const legacy = legacyAnchors(visualAnalysis);
  const anchors = Object.fromEntries(ANCHOR_FIELDS.map((field) => [field, trustedIdentityItems(suppliedAnchors[field] || legacy[field], field)]));
  const componentIds = new Set(components.map((component) => component.componentId));
  const relations = (visualAnalysis.relations || []).filter((relation, index) => {
    const supported = componentIds.has(relation?.subject) && Array.isArray(relation?.objects) && relation.objects.length && relation.objects.every((item) => componentIds.has(item));
    if (!supported) uncertainties.push(normalizedUncertainty(relation || {}, `relation_${index + 1}`, "component_relation_not_observable"));
    return supported;
  }).map(clone);
  const visualObservations = [];
  for (const [index, observation] of (visualAnalysis.visualObservations || []).entries()) {
    object(observation, `visualAnalysis.visualObservations.${index}`);
    const confidence = observation.confidence;
    const reason = isClaimObservation(observation) ? "unverified_visual_claim"
      : isConflicting(observation) ? "conflicting"
        : !validConfidence(confidence) || confidence < MIN_TRUSTED_CONFIDENCE ? "low_confidence" : null;
    if (reason) uncertainties.push(normalizedUncertainty(observation, observation.observationId || `observation_${index + 1}`, reason));
    else visualObservations.push(clone(observation));
  }

  const mustPreserve = [
    ...components.map((component) => component.componentId),
    ...ANCHOR_FIELDS.flatMap((field) => anchors[field].map((anchor) => anchor.anchorId))
  ];
  const identity = {
    schemaVersion: SCHEMA_VERSION,
    canonicalPrimaryAssetId: canonical.id,
    referenceAssets,
    components,
    relations,
    ...anchors,
    verifiedFacts: clone(facts),
    visualObservations,
    mustPreserve,
    allowedChanges: [],
    uncertainties
  };
  return validateProductIdentityIr(identity, assets);
}

module.exports = { buildProductIdentityIr, validateEvidence, validateProductIdentityIr };
