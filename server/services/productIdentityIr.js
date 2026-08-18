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
const PROMOTIONAL_TEXT = /(?:\b\d+\s*(?:hour|hours|hr|hrs)\b|\bwhiten(?:ing|s|ed)?\b|\bbest[ -]?seller\b|\bcertified\b|\bclinically proven\b|美白|祛斑|认证|销量|第一)/iu;
const SAFE_IDENTITY_TEXT_CLASSIFICATIONS = new Set([
  "brand_name", "product_name", "package_identity_text", "capacity_text", "size_text"
]);
const NON_TEXT_OBSERVATION_TYPES = new Set([
  "color", "material", "geometry", "shape", "structure", "proportion", "finish", "dimension", "component_relation"
]);
const PHYSICAL_ENGLISH_TOKENS = new Set([
  "bottle", "body", "cap", "component", "relation", "between", "above", "below", "front", "side",
  "round", "circular", "cylindrical", "rectangular", "oval", "square", "slender", "tall", "wide", "narrow",
  "glass", "plastic", "metal", "paper", "acrylic", "wood", "fabric", "rubber", "ceramic",
  "red", "orange", "yellow", "green", "blue", "purple", "pink", "brown", "black", "white", "gray", "grey", "gold", "silver",
  "glossy", "matte", "transparent", "translucent", "opaque", "reflective", "smooth", "textured", "frosted", "polished", "satin", "metallic", "clear", "pearlescent",
  "surface", "finish", "texture", "coating", "shape", "geometry", "structure", "proportion", "material", "color"
]);
const PHYSICAL_CHINESE_DESCRIPTION = /^(?:直接可见的)?(?:瓶身|瓶盖|主体|部件|轮廓|几何|形状|结构|比例|表面|饰面|质感|涂层|材质|颜色|波浪形|圆柱形|矩形|圆形|椭圆形|方形|细长|修长|宽|窄|玻璃|塑料|金属|纸|木|织物|橡胶|陶瓷|红|橙|黄|绿|蓝|紫|粉|棕|黑|白|灰|金|银|光泽|亮面|哑光|磨砂|透明|半透明|不透明|反光|光滑|纹理|磨砂|抛光|缎面|金属感|珠光|位于|之间|上方|下方|观察)+$/u;
const IMMUTABLE_FIELDS = new Set([
  "schemaVersion", "canonicalPrimaryAssetId", "referenceAssets", "components", "relations",
  ...ANCHOR_FIELDS, "componentId", "type", "name", "parentComponentId", "geometry", "proportions",
  "material", "color", "evidence", "anchorId", "text", "logo", "value", "region"
]);
const IDENTITY_NAMESPACES = new Set(["canonicalPrimaryAssetId", "referenceAssets", "components", "relations", ...ANCHOR_FIELDS]);
const CREATIVE_IDENTITY_FIELD_EXCEPTIONS = new Set(["background.type", "lighting.color", "scene.type", "layout.type"]);
const CREATIVE_CHANGE_PATH = /^(?:background|lighting|scene|layout)\.[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u;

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

function visibleTextValues(value) {
  return [value?.text, value?.value, value?.name, value?.label, value?.content, value?.copy]
    .filter((item) => typeof item === "string" && item.trim());
}

function isPromotionalImageText(value) {
  return visibleTextValues(value).some((item) => PROMOTIONAL_TEXT.test(item));
}

function hasSafeIdentityTextClassification(value) {
  return SAFE_IDENTITY_TEXT_CLASSIFICATIONS.has(String(value?.textClassification || "").trim().toLowerCase());
}

function hasExplicitNonTextObservationType(value) {
  return [value?.type, value?.category, value?.observationType]
    .some((item) => NON_TEXT_OBSERVATION_TYPES.has(String(item || "").trim().toLowerCase()));
}

function observationDescriptions(value) {
  return [value?.observation, value?.description, value?.value, value?.name, value?.label, value?.content]
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.normalize("NFKC").trim());
}

function isVisuallyVerifiablePhysicalObservation(value) {
  const type = [value?.type, value?.category, value?.observationType]
    .map((item) => String(item || "").trim().toLowerCase())
    .find((item) => NON_TEXT_OBSERVATION_TYPES.has(item));
  const descriptions = observationDescriptions(value);
  if (!type || descriptions.length !== 1) return false;
  const description = descriptions[0];
  if (/^[\p{Script=Han}\s，。、；：·-]+$/u.test(description)) {
    return PHYSICAL_CHINESE_DESCRIPTION.test(description.replace(/[\s，。、；：·-]+/gu, ""));
  }
  const tokens = description.toLowerCase().match(/[a-z]+/g) || [];
  return tokens.length > 0 && tokens.length <= 8 && tokens.every((token) => PHYSICAL_ENGLISH_TOKENS.has(token));
}

function isVisibleTextCandidate(value, field) {
  if (!visibleTextValues(value).length) return false;
  if (field === "textAnchors" || field === "logoAnchors") return true;
  if (field !== "visualObservations") return false;
  if (hasSafeIdentityTextClassification(value)) return true;
  return !hasExplicitNonTextObservationType(value);
}

function isConflicting(value) {
  return value?.conflicting === true || value?.conflict === true || value?.status === "conflicting";
}

function isOccluded(value) {
  return value?.occluded === true || value?.isOccluded === true || value?.visibility === "occluded" || value?.visibility === "hidden";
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
  const componentIdList = ir.components.map((component) => component.componentId);
  if (new Set(componentIdList).size !== componentIdList.length) fail("Component ids must be unique", { field: "productIdentityIr.components" });
  const anchorIdList = [];
  for (const field of ANCHOR_FIELDS) {
    validateEvidenceBackedItems(ir[field], knownAssetIds, field, "anchorId");
    ir[field].forEach((anchor, index) => {
      anchorIdList.push(anchor.anchorId);
      if (isClaimObservation(anchor)) fail("Image-derived claims cannot become identity anchors", { field: `${field}.${index}` });
      if (isPromotionalImageText(anchor)) fail("Promotional image text cannot become an authorized identity anchor", { field: `${field}.${index}` });
      if (isVisibleTextCandidate(anchor, field) && !hasSafeIdentityTextClassification(anchor)) {
        fail("Visible image text requires an explicit safe identity-text classification", { field: `${field}.${index}.textClassification` });
      }
      if (isVisibleTextCandidate(anchor, field)
        && (anchor.source !== "image_text" || anchor.authorization !== "visual_identity_only")) {
        fail("Image text anchors are authorized for visual identity only", { field: `${field}.${index}` });
      }
      if (field === "textAnchors") {
        text(anchor.text, `${field}.${index}.text`);
      } else if (field === "logoAnchors") {
        text(anchor.value || anchor.name, `${field}.${index}.value`);
      } else if (field === "colorRegions") {
        text(anchor.value || anchor.color, `${field}.${index}.value`);
      } else if (field === "materialRegions") {
        text(anchor.value || anchor.material, `${field}.${index}.value`);
      }
    });
  }
  if (new Set(anchorIdList).size !== anchorIdList.length) fail("Anchor ids must be unique", { field: "productIdentityIr" });
  if (new Set([...componentIdList, ...anchorIdList]).size !== componentIdList.length + anchorIdList.length) {
    fail("Component and anchor ids must be globally unique", { field: "productIdentityIr" });
  }
  const componentIds = new Set(componentIdList);
  ir.components.forEach((component) => {
    for (const field of ["type", "name", "geometry", "material", "color"]) text(component[field], `components.${component.componentId}.${field}`);
    if (component.parentComponentId !== null && component.parentComponentId !== undefined) {
      text(component.parentComponentId, `components.${component.componentId}.parentComponentId`);
    }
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
    if (isPromotionalImageText(observation)) fail("Promotional image text must remain uncertainty", { field: `productIdentityIr.visualObservations.${index}` });
    const visibleText = isVisibleTextCandidate(observation, "visualObservations");
    if (!visibleText && !isVisuallyVerifiablePhysicalObservation(observation)) {
      fail("Visual observations require bounded, visually verifiable physical semantics", { field: `productIdentityIr.visualObservations.${index}` });
    }
    if (isVisibleTextCandidate(observation, "visualObservations") && !hasSafeIdentityTextClassification(observation)) {
      fail("Visible image text requires an explicit safe identity-text classification", { field: `productIdentityIr.visualObservations.${index}.textClassification` });
    }
    if (isVisibleTextCandidate(observation, "visualObservations")
      && (observation.source !== "image_text" || observation.authorization !== "visual_identity_only")) {
      fail("Visible image text observations are authorized for visual identity only", { field: `productIdentityIr.visualObservations.${index}` });
    }
    if (!visibleText && (observation.source !== "visual_analysis"
      || observation.authorization !== "visual_observation_only" || observation.classification !== "physical_observation")) {
      fail("Physical observations remain observation-only and cannot authorize advertising copy", { field: `productIdentityIr.visualObservations.${index}` });
    }
    if (!validConfidence(observation.confidence) || observation.confidence < MIN_TRUSTED_CONFIDENCE || isConflicting(observation) || isOccluded(observation)) {
      fail("Low-confidence, conflicting, or occluded visual observations must remain uncertainties", { field: `productIdentityIr.visualObservations.${index}` });
    }
  });
  const mustPreserve = array(ir.mustPreserve, "productIdentityIr.mustPreserve").map((id, index) => text(id, `productIdentityIr.mustPreserve.${index}`));
  const immutableIds = new Set([
    ...references.map((reference) => reference.assetId),
    ...componentIds,
    ...ANCHOR_FIELDS.flatMap((field) => ir[field].map((anchor) => anchor.anchorId))
  ]);
  const missingPreservation = [...immutableIds].filter((id) => !mustPreserve.includes(id));
  if (missingPreservation.length) fail("mustPreserve must include every immutable identity id", { field: "productIdentityIr.mustPreserve", missingPreservation });
  array(ir.allowedChanges, "productIdentityIr.allowedChanges").forEach((change, index) => {
    const field = `productIdentityIr.allowedChanges.${index}`;
    if (typeof change !== "string") fail(`${field} must be a string creative path`, { field });
    const path = text(change, field);
    const segments = path.split(".");
    if (path.includes("[") || path.includes("]") || !CREATIVE_CHANGE_PATH.test(path)) {
      fail(`${field} must target an allowed creative namespace`, { field });
    }
    const boundaryPath = `.${path}.`;
    const opaqueIdentityTarget = [...immutableIds].some((id) => boundaryPath.includes(`.${id}.`));
    const identityNamespaceTarget = segments.some((segment) => IDENTITY_NAMESPACES.has(segment));
    const identityFieldTarget = segments.slice(1).some((segment) => IMMUTABLE_FIELDS.has(segment)
      && !CREATIVE_IDENTITY_FIELD_EXCEPTIONS.has(`${segments[0]}.${segment}`));
    if (opaqueIdentityTarget || identityNamespaceTarget || identityFieldTarget) {
      fail(`${field} targets immutable identity`, { field });
    }
  });
  array(ir.uncertainties, "productIdentityIr.uncertainties").forEach((uncertainty, index) => {
    const field = `productIdentityIr.uncertainties.${index}`;
    object(uncertainty, field);
    text(uncertainty.observationId, `${field}.observationId`);
    text(uncertainty.reason, `${field}.reason`);
    if (!new Set(["visual_analysis", "image_text"]).has(uncertainty.source)
      || uncertainty.authorization !== "none" || uncertainty.classification !== "uncertainty_only") {
      fail(`${field} must remain explicitly unauthorized uncertainty`, { field });
    }
  });
  return clone(ir);
}

function normalizedUncertainty(item, fallbackId, reason, source) {
  if (typeof item === "string") return { observationId: fallbackId, reason, observation: item, source: "visual_analysis", authorization: "none", classification: "uncertainty_only" };
  const observation = object(item, fallbackId);
  return {
    observationId: String(observation.observationId || observation.componentId || observation.anchorId || fallbackId),
    reason: String(observation.reason || reason),
    observation: clone(observation),
    source: source || (typeof observation.text === "string" || isPromotionalImageText(observation) ? "image_text" : "visual_analysis"),
    authorization: "none",
    classification: "uncertainty_only"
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
    const legacyType = String(anchor.type || "").trim().toLowerCase();
    const normalized = {
      anchorId: String(anchor.anchorId || `${anchor.type || "identity"}_${anchors.textAnchors.length + anchors.logoAnchors.length + 1}`),
      type: anchor.type,
      ...(SAFE_IDENTITY_TEXT_CLASSIFICATIONS.has(legacyType) ? { textClassification: legacyType } : {}),
      value: anchor.value,
      text: anchor.value,
      evidence: [{ assetId: anchor.assetId, region: anchor.evidenceRegion, confidence: anchor.confidence }]
    };
    if (legacyType.includes("logo")) anchors.logoAnchors.push(normalized);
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
  if (!analyzedReferences.length) fail("Visual identity analysis must resolve every asset role", { field: "visualAnalysis.referenceAssets" });
  const analyzedById = new Map(analyzedReferences.map((reference) => [reference?.assetId, reference]));
  if (analyzedReferences.length !== assets.length || assets.some((asset) => !analyzedById.has(asset.id))) {
    fail("Visual identity asset roles must cover every supplied identity asset", { field: "visualAnalysis.referenceAssets" });
  }
  const explicitCanonical = analyzedReferences.filter((asset) => asset.role === "canonical_product_identity");
  if (explicitCanonical.length !== 1
    || analyzedReferences.some((reference) => !REFERENCE_ROLES.has(reference.role)
      || typeof reference.view !== "string" || !reference.view.trim()
      || !validConfidence(reference.confidence) || reference.confidence < MIN_TRUSTED_CONFIDENCE)) {
    fail("Product identity asset roles are ambiguous", { field: "visualAnalysis.referenceAssets" });
  }
  const issues = blockingIssues(visualAnalysis, assets);
  if (issues.length) fail("Product identity cannot be established from the supplied assets", { field: "visualAnalysis", issues: clone(issues) });

  const canonicalSource = explicitCanonical[0];
  const canonical = assets.find((asset) => asset.id === (canonicalSource.assetId || canonicalSource.id));
  const orderedAssets = [canonical, ...assets.filter((asset) => asset.id !== canonical.id)];
  const referenceAssets = orderedAssets.map((asset, index) => {
    const source = analyzedById.get(asset.id);
    return {
      assetId: asset.id,
      role: index === 0 ? "canonical_product_identity" : "product_identity_detail",
      order: index,
      view: source.view.trim(),
      confidence: source.confidence
    };
  });
  const uncertainties = (visualAnalysis.uncertainties || []).map((item, index) => normalizedUncertainty(item, `uncertainty_${index + 1}`, "reported_uncertainty"));

  function trustedIdentityItems(items, field) {
    return (Array.isArray(items) ? items : []).filter((item, index) => {
      const confidence = minimumEvidenceConfidence(item);
      if (confidence === null) fail(`${field}.${index}.evidence is required`, { field: `${field}.${index}.evidence` });
      const visibleText = isVisibleTextCandidate(item, field);
      const unverifiedClaim = isClaimObservation(item)
        || (ANCHOR_FIELDS.includes(field) && isPromotionalImageText(item))
        || (visibleText && !hasSafeIdentityTextClassification(item));
      if (unverifiedClaim || confidence < MIN_TRUSTED_CONFIDENCE || isConflicting(item) || isOccluded(item)) {
        uncertainties.push(normalizedUncertainty(
          item,
          item?.componentId || item?.anchorId || `${field}_${index + 1}`,
          unverifiedClaim ? "unverified_visual_claim" : isOccluded(item) ? "occluded" : isConflicting(item) ? "conflicting" : "low_confidence",
          visibleText ? "image_text" : undefined
        ));
        return false;
      }
      return true;
    }).map((item) => isVisibleTextCandidate(item, field)
      ? { ...clone(item), source: "image_text", authorization: "visual_identity_only" }
      : clone(item));
  }

  const components = trustedIdentityItems(visualAnalysis.components, "components");
  const suppliedAnchors = Object.fromEntries(ANCHOR_FIELDS.map((field) => [field, visualAnalysis[field]]));
  const legacy = legacyAnchors(visualAnalysis);
  const anchors = Object.fromEntries(ANCHOR_FIELDS.map((field) => {
    const supplied = Array.isArray(suppliedAnchors[field]) && suppliedAnchors[field].length ? suppliedAnchors[field] : legacy[field];
    return [field, trustedIdentityItems(supplied, field)];
  }));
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
    const visibleText = isVisibleTextCandidate(observation, "visualObservations");
    const physicalObservation = isVisuallyVerifiablePhysicalObservation(observation);
    const reason = isClaimObservation(observation) || isPromotionalImageText(observation) || (!visibleText && !physicalObservation)
      || (visibleText && !hasSafeIdentityTextClassification(observation)) ? "unverified_visual_claim"
      : isConflicting(observation) ? "conflicting"
        : isOccluded(observation) ? "occluded"
        : !validConfidence(confidence) || confidence < MIN_TRUSTED_CONFIDENCE ? "low_confidence" : null;
    if (reason) uncertainties.push(normalizedUncertainty(observation, observation.observationId || `observation_${index + 1}`, reason, visibleText ? "image_text" : undefined));
    else visualObservations.push(visibleText
      ? { ...clone(observation), source: "image_text", authorization: "visual_identity_only" }
      : { ...clone(observation), source: "visual_analysis", authorization: "visual_observation_only", classification: "physical_observation" });
  }

  const mustPreserve = [
    ...referenceAssets.map((reference) => reference.assetId),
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
