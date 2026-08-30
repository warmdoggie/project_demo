const { createHttpError } = require("../utils/errors");
const { getSlotSkill } = require("../services/temuSlotSkills");
const { assertArtistFacingChinese, buildAuthorizedOriginals, canonicalizeAllowedOriginalFragments, localizeRegisteredReviewTokens } = require("../services/promptReviewLocalization");
const { findCommercialCopySemantics } = require("../services/commercialCopySemantics");
const { reusesVisualIdentityText } = require("../services/visualIdentityCopyAuthorization");

const ENUMS = Object.freeze({
  shotType: ["medium_closeup", "closeup", "wide", "full", "macro", "detail", "grid"],
  viewAngle: ["front", "front_three_quarter", "side", "top_down", "low_angle", "eye_level", "multiple"],
  elevation: ["eye_level", "top_down", "low", "high"],
  lensStyle: ["commercial_product", "macro_product", "lifestyle", "portrait"],
  depthOfField: ["shallow", "medium", "deep"],
  contrast: ["low", "medium", "high"],
  backgroundType: ["studio_gradient", "studio_solid", "lifestyle", "contextual", "split", "infographic", "transparent", "white", "texture"],
  alignment: ["left", "center", "right"]
});
const REGISTERED_PROP_NAMES = Object.freeze(["soft acrylic pedestal", "acrylic pedestal", "mirror pedestal", "stone surface", "fabric surface"]);
const TOKEN_ENUMS = Object.freeze({
  depthLayer: ["foreground_product", "foreground_prop", "midground_product", "midground_prop", "background_graphics", "background_environment"],
  keyLight: ["softbox_left", "softbox_right", "soft_top", "window_left", "window_right", "frontal_soft"],
  fillLight: ["soft_front", "soft_left", "soft_right", "bounce_front", "none"],
  shadowStyle: ["soft_ground_shadow", "soft_directional_shadow", "minimal_shadow", "natural_shadow"],
  palette: ["brand_primary", "brand_secondary", "soft_white", "pure_white", "neutral_gray", "warm_neutral", "cool_neutral", "black"],
  texture: ["clean", "matte", "glossy", "paper", "stone", "fabric", "subtle_grain"],
  environment: ["studio", "tabletop", "vanity", "bathroom", "interior", "outdoor"],
  propPosition: ["bottom_center", "bottom_left", "bottom_right", "foreground_left", "foreground_right", "background_left", "background_right"],
  grouping: ["single", "paired", "compact", "series"],
  occlusion: ["none", "partial"],
  contactSurface: ["soft acrylic pedestal", "acrylic pedestal", "mirror pedestal", "stone surface", "fabric surface", "none", "handheld", "in_use", "natural_surface", "designed_surface"]
});
const CREATIVE_IR_ENUMS = Object.freeze({ ...ENUMS, ...TOKEN_ENUMS });

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function object(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${field} must be an object`, { field });
  return value;
}

function exactKeys(value, allowed, field) {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  const missing = allowed.filter((key) => !(key in value));
  if (unknown.length || missing.length) {
    const issues = [
      ...missing.map((key) => ({ field: `${field}.${key}`, issueType: "missing" })),
      ...unknown.map((key) => ({ field: `${field}.${key}`, issueType: "unknown" }))
    ];
    fail(`${field} has an invalid schema`, { field, unknown, missing, issues });
  }
}

function text(value, field, maxLength = 500, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || !value.trim()) {
    fail(`${field} must be a non-empty string`, { field, maxLength });
  }
  if (value.length > maxLength) {
    fail(`${field} must be at most ${maxLength} characters`, {
      field,
      maxLength,
      actualLength: value.length,
      repairable: true,
      issues: [{ field, issueType: "max_length", expected: maxLength, actual: value.length }]
    });
  }
  return value.trim();
}

function enumValue(value, allowed, field) {
  if (!allowed.includes(value)) {
    fail(`${field} is not allowed`, {
      field,
      value,
      allowed,
      repairable: true,
      issues: [{ field, issueType: "invalid_value", expected: allowed, actual: value }]
    });
  }
  return value;
}

function propName(value, field) {
  const normalized = text(value, field, 120);
  return assertArtistFacingChinese(
    localizeRegisteredReviewTokens(normalized, REGISTERED_PROP_NAMES),
    field,
    { minHanCharacters: 2 }
  );
}

function number(value, field, min, max, integer = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    fail(`${field} is outside the allowed range`, { field, min, max });
  }
  return value;
}

function stringList(value, field, { min = 0, max = 8 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${field} has an invalid item count`, { field, min, max });
  return value.map((item, index) => text(item, `${field}[${index}]`, 120));
}

const LAYOUT_IR_FIELDS = Object.freeze([
  "layoutFamily", "readingOrder", "primaryFocus", "secondaryFocus", "readingMotion", "productCopyRelationship",
  "productZone", "headlineZone", "supportingCopyZone", "calloutZones", "visualBalance", "typographyCharacter",
  "headlineScale", "copyDensity", "alignmentLogic", "overlapPolicy", "safeRegions", "rationale"
]);

function nullableText(value, field, maxLength = 500) {
  return value === null ? null : text(value, field, maxLength);
}

function validateLayoutIr(value) {
  const layout = object(value, "layoutIr");
  exactKeys(layout, LAYOUT_IR_FIELDS, "layoutIr");
  const result = {
    layoutFamily: text(layout.layoutFamily, "layoutIr.layoutFamily", 120),
    readingOrder: stringList(layout.readingOrder, "layoutIr.readingOrder", { min: 1, max: 12 }),
    primaryFocus: text(layout.primaryFocus, "layoutIr.primaryFocus", 200),
    secondaryFocus: nullableText(layout.secondaryFocus, "layoutIr.secondaryFocus", 200),
    readingMotion: text(layout.readingMotion, "layoutIr.readingMotion", 300),
    productCopyRelationship: text(layout.productCopyRelationship, "layoutIr.productCopyRelationship", 500),
    productZone: text(layout.productZone, "layoutIr.productZone", 120),
    headlineZone: nullableText(layout.headlineZone, "layoutIr.headlineZone", 120),
    supportingCopyZone: nullableText(layout.supportingCopyZone, "layoutIr.supportingCopyZone", 120),
    calloutZones: stringList(layout.calloutZones, "layoutIr.calloutZones", { max: 12 }),
    visualBalance: text(layout.visualBalance, "layoutIr.visualBalance", 120),
    typographyCharacter: text(layout.typographyCharacter, "layoutIr.typographyCharacter", 200),
    headlineScale: enumValue(layout.headlineScale, ["none", "small", "medium", "large", "dominant"], "layoutIr.headlineScale"),
    copyDensity: enumValue(layout.copyDensity, ["none", "low", "medium", "high"], "layoutIr.copyDensity"),
    alignmentLogic: text(layout.alignmentLogic, "layoutIr.alignmentLogic", 300),
    overlapPolicy: text(layout.overlapPolicy, "layoutIr.overlapPolicy", 300),
    safeRegions: stringList(layout.safeRegions, "layoutIr.safeRegions", { min: 1, max: 12 }),
    rationale: text(layout.rationale, "layoutIr.rationale", 800)
  };
  if (result.copyDensity === "none" && (result.headlineZone !== null || result.supportingCopyZone !== null || result.calloutZones.length)) {
    fail("Copy-free Layout IR cannot reserve copy zones", { field: "layoutIr.copyDensity" });
  }
  return JSON.parse(JSON.stringify(result));
}

function identityOnlyText(productIdentity) {
  return ["textAnchors", "logoAnchors", "visualObservations"]
    .flatMap((field) => Array.isArray(productIdentity?.[field]) ? productIdentity[field] : [])
    .filter((item) => item?.authorization === "visual_identity_only")
    .flatMap((item) => [item.text, item.value, item.name, item.label, item.content, item.copy])
    .map((item) => String(item || "").trim())
    .filter(Boolean);
}

function verifiedFactMap(value) {
  const result = new Map();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (item.status && !["verified", "approved"].includes(item.status)) continue;
      const id = String(item.factId || item.claimId || item.id || "").trim();
      const factValue = item.value ?? item.text ?? item.copy ?? item.claim;
      if (id && ["string", "number"].includes(typeof factValue)) result.set(id, String(factValue).trim());
    }
    return result;
  }
  if (!value || typeof value !== "object") return result;
  for (const [key, factValue] of Object.entries(value)) {
    if (["string", "number"].includes(typeof factValue)) result.set(key, String(factValue).trim());
    else if (Array.isArray(factValue)) {
      for (const [id, nestedValue] of verifiedFactMap(factValue)) result.set(id, nestedValue);
    }
  }
  return result;
}

function validateIdentityCreativeItem(value, context = {}) {
  const item = object(value, "identityCreativeItem");
  exactKeys(item, ["slotType", "slotInstanceId", "slotIndex", "conceptId", "diversityAssignment", "layoutIr", "copy"], "identityCreativeItem");
  const copy = object(item.copy, "identityCreativeItem.copy");
  exactKeys(copy, ["source", "text", "factRef"], "identityCreativeItem.copy");
  const source = enumValue(copy.source, ["verified_claim", "product_observation", "none"], "identityCreativeItem.copy.source");
  const copyText = nullableText(copy.text, "identityCreativeItem.copy.text", 300);
  const factRef = nullableText(copy.factRef, "identityCreativeItem.copy.factRef", 120);
  if (copyText !== null && reusesVisualIdentityText(copyText, identityOnlyText(context.productIdentity))) {
    fail("Visual-identity-only text cannot be used as ad copy", { field: "identityCreativeItem.copy.text" });
  }
  if (source === "none" && (copyText !== null || factRef !== null)) {
    fail("Copy source none requires null text and factRef", { field: "identityCreativeItem.copy" });
  }
  if (source !== "none" && copyText === null) fail("Copy text is required when a copy source is selected", { field: "identityCreativeItem.copy.text" });
  if (source === "verified_claim") {
    if (factRef === null || verifiedFactMap(context.verifiedFacts).get(factRef) !== copyText) {
      fail("Verified claim copy must exactly match a supplied verified fact", { field: "identityCreativeItem.copy" });
    }
  }
  if (source === "product_observation") {
    fail("Visual observations cannot authorize advertising copy; use an exact verified factRef", { field: "identityCreativeItem.copy" });
  }
  const commercialCopyFindings = findCommercialCopySemantics(item.layoutIr, "identityCreativeItem.layoutIr");
  if (commercialCopyFindings.length) {
    fail("Layout IR contains advertising-copy semantics outside the authorized copy field", {
      field: commercialCopyFindings[0].path,
      findings: commercialCopyFindings
    });
  }
  const diversityAssignment = object(item.diversityAssignment, "identityCreativeItem.diversityAssignment");
  if (Object.hasOwn(diversityAssignment, "contactMode")) {
    enumValue(diversityAssignment.contactMode, ["none", "handheld", "in_use", "natural_surface", "designed_surface"], "identityCreativeItem.diversityAssignment.contactMode");
  }
  return JSON.parse(JSON.stringify({
    slotType: text(item.slotType, "identityCreativeItem.slotType", 100),
    slotInstanceId: text(item.slotInstanceId, "identityCreativeItem.slotInstanceId", 120),
    slotIndex: number(item.slotIndex, "identityCreativeItem.slotIndex", 1, 1000, true),
    conceptId: text(item.conceptId, "identityCreativeItem.conceptId", 120),
    diversityAssignment,
    layoutIr: validateLayoutIr(item.layoutIr),
    copy: { source, text: copyText, factRef }
  }));
}

function normalizeCreativeIrFactReferences(items, factRegistry) {
  const registry = factRegistry?.byId || {};
  return (Array.isArray(items) ? items : []).map((item) => {
    const refs = item?.copy?.factRefs;
    if (!Array.isArray(refs)) return item;
    return {
      ...item,
      copy: {
        ...item.copy,
        factRefs: refs.map((factId) => {
          if (registry[factId]) return factId;
          const candidate = typeof factId === "string" && factId.startsWith("fact_")
            ? factId.slice("fact_".length)
            : "";
          return candidate && registry[candidate] ? candidate : factId;
        })
      }
    };
  });
}

function creativeLanguageContext(factRegistry, context = {}, slotInstanceId, approvedCopyId) {
  const exactFacts = (factRegistry?.facts || []).filter((fact) => fact.lockLevel === "exact");
  const types = new Set(exactFacts.map((fact) => fact.type));
  const visualIdentityTypes = new Set(["logo", "brand_name", "product_name", "package_identity_text", "capacity_text", "size_text"]);
  const visualIdentityOriginals = (context.productVisualIr?.identityAnchors || [])
    .filter((anchor) => visualIdentityTypes.has(String(anchor?.type || "").trim().toLowerCase())
      && Number(anchor?.confidence) >= 0.8)
    .map((anchor) => anchor.value);
  return {
    allowedOriginals: buildAuthorizedOriginals({
      factOriginals: exactFacts.map((fact) => fact.value),
      approvedCopyOriginals: approvedCopyId ? context.approvedCopy?.[approvedCopyId] : null,
      visualOriginals: visualIdentityOriginals
    }),
    originalSources: context.originalSourcesBySlot?.[slotInstanceId] || [],
    canonicalOriginals: buildAuthorizedOriginals({
      factOriginals: exactFacts.map((fact) => fact.value),
      visualOriginals: visualIdentityOriginals
    }),
    allowedIdentifiers: [
      ...([...types].some((type) => type === "brand" || type === "package_text") ? ["Logo"] : []),
      ...([...types].some((type) => type === "registered_sku" || type.startsWith("sku_")) ? ["SKU"] : []),
      ...(context.platform === "TEMU" ? ["TEMU"] : [])
    ]
  };
}

function validateCreativeItem(item, slot, factRegistry, context = {}) {
  object(item, "item");
  const slotType = String(slot.slotType || slot.id || "");
  const slotInstanceId = String(slot.slotInstanceId || slot.id || "");
  const instanceAware = Boolean(slot.slotInstanceId);
  const identityKeys = instanceAware ? ["slotType", "slotInstanceId", "slotIndex"] : [];
  exactKeys(item, ["slotId", ...identityKeys, "objective", "creativeDirection", "strategyId", "composition", "camera", "lighting", "background", "productPresentation", "artDirection", "referenceControl", "copy", "props"], "item");
  if (item.slotId !== slotType || (instanceAware && item.slotType !== slotType)) {
    fail("Creative IR slot type does not match the request", { expected: slotType, received: item.slotType || item.slotId });
  }
  if (instanceAware && (item.slotInstanceId !== slotInstanceId || item.slotIndex !== slot.slotIndex)) {
    fail("Creative IR slot order or instance identity does not match the request", {
      expected: { slotInstanceId, slotIndex: slot.slotIndex },
      received: { slotInstanceId: item.slotInstanceId, slotIndex: item.slotIndex }
    });
  }
  const skill = getSlotSkill(slotType);
  const composition = object(item.composition, `${slot.id}.composition`);
  const camera = object(item.camera, `${slot.id}.camera`);
  const lighting = object(item.lighting, `${slot.id}.lighting`);
  const background = object(item.background, `${slot.id}.background`);
  const productPresentation = object(item.productPresentation, `${slot.id}.productPresentation`);
  const artDirection = object(item.artDirection, `${slot.id}.artDirection`);
  const referenceControl = object(item.referenceControl, `${slot.id}.referenceControl`);
  const copy = object(item.copy, `${slot.id}.copy`);
  exactKeys(composition, ["layoutType", "productAnchor", "productScalePercent", "productRotationDegrees", "productCount", "negativeSpaceZone", "depthLayers"], `${slot.id}.composition`);
  exactKeys(camera, ["shotType", "viewAngle", "elevation", "lensStyle", "depthOfField"], `${slot.id}.camera`);
  exactKeys(lighting, ["keyLight", "fillLight", "contrast", "shadowStyle"], `${slot.id}.lighting`);
  exactKeys(background, ["type", "palette", "texture", "environment"], `${slot.id}.background`);
  exactKeys(productPresentation, ["grouping", "occlusion", "contactSurface"], `${slot.id}.productPresentation`);
  exactKeys(artDirection, ["visualDensity", "styleStrength", "graphicMotifs"], `${slot.id}.artDirection`);
  exactKeys(referenceControl, ["productIdentityAssetIds", "styleAssetIds"], `${slot.id}.referenceControl`);
  exactKeys(copy, ["approvedCopyId", "zone", "alignment", "factRefs", "claimRefs"], `${slot.id}.copy`);

  const languageContext = creativeLanguageContext(factRegistry, context, slotInstanceId, copy.approvedCopyId);
  const artistFacingEnumTokens = [
    ...Object.values(CREATIVE_IR_ENUMS).flat(),
    ...skill.compositionRules.allowedLayoutTypes,
    ...skill.compositionRules.allowedProductAnchors,
    ...skill.copyRules.safeZones,
    ...skill.propRules.allowedTypes
  ];
  const canonicalContext = { ...languageContext, allowedOriginals: languageContext.canonicalOriginals };
  const objective = canonicalizeAllowedOriginalFragments(localizeRegisteredReviewTokens(
    text(item.objective, `${slot.id}.objective`), artistFacingEnumTokens
  ), canonicalContext);
  const creativeDirection = canonicalizeAllowedOriginalFragments(localizeRegisteredReviewTokens(
    text(item.creativeDirection, `${slot.id}.creativeDirection`), artistFacingEnumTokens
  ), canonicalContext);
  assertArtistFacingChinese(objective, `${slotInstanceId}.objective`);
  assertArtistFacingChinese(creativeDirection, `${slotInstanceId}.creativeDirection`);
  const strategyId = text(item.strategyId, `${slot.id}.strategyId`, 200);
  const expectedStrategy = context.strategies?.[slotInstanceId] || context.strategies?.[slotType] || context.strategy;
  if (expectedStrategy?.strategyId && strategyId !== expectedStrategy.strategyId) {
    fail("Creative IR strategy does not match the resolved strategy", { expected: expectedStrategy.strategyId, received: strategyId });
  }
  enumValue(composition.layoutType, skill.compositionRules.allowedLayoutTypes, `${slot.id}.composition.layoutType`);
  enumValue(composition.productAnchor, skill.compositionRules.allowedProductAnchors, `${slot.id}.composition.productAnchor`);
  number(composition.productScalePercent, `${slot.id}.composition.productScalePercent`, skill.compositionRules.productScaleRange.min, skill.compositionRules.productScaleRange.max, true);
  number(composition.productRotationDegrees, `${slot.id}.composition.productRotationDegrees`, -180, 180);
  number(composition.productCount, `${slot.id}.composition.productCount`, skill.compositionRules.productCount.min, skill.compositionRules.productCount.max, true);
  enumValue(composition.negativeSpaceZone, skill.copyRules.safeZones, `${slot.id}.composition.negativeSpaceZone`);
  const depthLayers = stringList(composition.depthLayers, `${slot.id}.composition.depthLayers`, { min: 1, max: 5 });
  depthLayers.forEach((value, index) => enumValue(value, TOKEN_ENUMS.depthLayer, `${slot.id}.composition.depthLayers[${index}]`));

  for (const field of ["shotType", "viewAngle", "elevation", "lensStyle", "depthOfField"]) {
    enumValue(camera[field], ENUMS[field], `${slot.id}.camera.${field}`);
  }
  enumValue(lighting.keyLight, TOKEN_ENUMS.keyLight, `${slot.id}.lighting.keyLight`);
  enumValue(lighting.fillLight, TOKEN_ENUMS.fillLight, `${slot.id}.lighting.fillLight`);
  enumValue(lighting.contrast, ENUMS.contrast, `${slot.id}.lighting.contrast`);
  enumValue(lighting.shadowStyle, TOKEN_ENUMS.shadowStyle, `${slot.id}.lighting.shadowStyle`);

  enumValue(background.type, ENUMS.backgroundType, `${slot.id}.background.type`);
  const palette = stringList(background.palette, `${slot.id}.background.palette`, { min: 1, max: 5 });
  palette.forEach((value, index) => enumValue(value, TOKEN_ENUMS.palette, `${slot.id}.background.palette[${index}]`));
  enumValue(background.texture, TOKEN_ENUMS.texture, `${slot.id}.background.texture`);
  if (background.environment !== null) enumValue(background.environment, TOKEN_ENUMS.environment, `${slot.id}.background.environment`);

  for (const field of ["grouping", "occlusion", "contactSurface"]) {
    enumValue(productPresentation[field], TOKEN_ENUMS[field], `${slot.id}.productPresentation.${field}`);
  }
  enumValue(artDirection.visualDensity, ["low", "medium", "high"], `${slot.id}.artDirection.visualDensity`);
  enumValue(artDirection.styleStrength, ["low", "medium", "high"], `${slot.id}.artDirection.styleStrength`);
  const graphicMotifs = stringList(artDirection.graphicMotifs, `${slot.id}.artDirection.graphicMotifs`, { max: 12 })
    .map((motif) => canonicalizeAllowedOriginalFragments(
      localizeRegisteredReviewTokens(motif, artistFacingEnumTokens), canonicalContext
    ));
  graphicMotifs.forEach((motif, index) => assertArtistFacingChinese(
    motif,
    `${slotInstanceId}.artDirection.graphicMotifs[${index}]`,
    { minHanCharacters: 2 }
  ));

  const productIdentityAssetIds = stringList(referenceControl.productIdentityAssetIds, `${slot.id}.referenceControl.productIdentityAssetIds`, { min: 1, max: 12 });
  const styleAssetIds = stringList(referenceControl.styleAssetIds, `${slot.id}.referenceControl.styleAssetIds`, { max: 12 });
  const assetRoles = Object.fromEntries((context.assetManifest || []).map((asset) => [asset.assetId || asset.id, asset.role]));
  if (Object.keys(assetRoles).length) {
    const invalidProductAssets = productIdentityAssetIds.filter((assetId) => assetRoles[assetId] !== "product_identity");
    const invalidStyleAssets = styleAssetIds.filter((assetId) => assetRoles[assetId] !== "style_reference");
    if (invalidProductAssets.length || invalidStyleAssets.length) {
      fail("Creative IR references assets with unknown or incorrect roles", { invalidProductAssets, invalidStyleAssets });
    }
  }

  if (copy.approvedCopyId !== null) {
    const copyId = text(copy.approvedCopyId, `${slot.id}.copy.approvedCopyId`, 100);
    if (context.approvedCopy && !context.approvedCopy[copyId]) fail("Creative IR references unapproved copy", { copyId });
  }
  enumValue(copy.zone, skill.copyRules.safeZones, `${slot.id}.copy.zone`);
  enumValue(copy.alignment, ENUMS.alignment, `${slot.id}.copy.alignment`);
  const factRefs = stringList(copy.factRefs, `${slot.id}.copy.factRefs`, { max: 12 });
  const registry = factRegistry?.byId || {};
  const unknownFactRefs = factRefs.filter((factId) => !registry[factId]);
  if (unknownFactRefs.length) fail("Creative IR references unknown product facts", { slotId: slot.id, unknownFactRefs });
  if (skill.copyRules.requireFactRefs && !factRefs.length) {
    const field = `${slot.slotInstanceId || slot.id}.copy.factRefs`;
    fail("This slot requires traceable fact references", {
      slotId: slot.id,
      requiredFactTypes: skill.requiredFactTypes,
      issues: [{
        field,
        issueType: "missing_required_fact",
        expected: JSON.stringify(skill.requiredFactTypes),
        actual: "[]"
      }]
    });
  }
  const claimRefs = stringList(copy.claimRefs, `${slot.id}.copy.claimRefs`, { max: 12 });
  const claimRegistry = Object.fromEntries((context.claimRegistry || []).map((claim) => [claim.claimId, claim]));
  if (claimRefs.length) {
    const invalidClaimRefs = claimRefs.filter((claimId) => !claimRegistry[claimId] || !["verified", "approved"].includes(claimRegistry[claimId].status));
    if (invalidClaimRefs.length) fail("Creative IR references unknown or unverified claims", {
      repairable: true,
      invalidClaimRefs,
      issues: invalidClaimRefs.map((claimId) => ({
        field: `${slot.slotInstanceId || slot.id}.copy.claimRefs`,
        issueType: "claim_reference",
        expected: "an exact verified or approved claim ID",
        actual: claimId
      }))
    });
  }

  if (!Array.isArray(item.props) || item.props.length > skill.propRules.maxCount) {
    fail("Creative IR contains too many props", { slotId: slot.id, maxCount: skill.propRules.maxCount });
  }
  const props = item.props.map((prop, index) => {
    object(prop, `${slot.id}.props[${index}]`);
    exactKeys(prop, ["type", "name", "position"], `${slot.id}.props[${index}]`);
    enumValue(prop.type, skill.propRules.allowedTypes, `${slot.id}.props[${index}].type`);
    const name = propName(prop.name, `${slotInstanceId}.props[${index}].name`);
    enumValue(prop.position, TOKEN_ENUMS.propPosition, `${slot.id}.props[${index}].position`);
    return { ...JSON.parse(JSON.stringify(prop)), name };
  });
  return {
    ...JSON.parse(JSON.stringify(item)),
    objective,
    creativeDirection,
    artDirection: { ...JSON.parse(JSON.stringify(item.artDirection)), graphicMotifs },
    props
  };
}

function validateCreativeIr(items, slots, factRegistry, context = {}) {
  if (!Array.isArray(items) || items.length !== slots.length) {
    fail("Creative IR must contain exactly one item per requested slot", { expected: slots.length, received: Array.isArray(items) ? items.length : null });
  }
  return items.map((item, index) => validateCreativeItem(item, slots[index], factRegistry, context));
}

module.exports = { CREATIVE_IR_ENUMS, normalizeCreativeIrFactReferences, validateCreativeIr, validateIdentityCreativeItem, validateLayoutIr };
