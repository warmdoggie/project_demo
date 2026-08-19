const { createHttpError } = require("../utils/errors");
const { assertGeneratedChinese } = require("../services/promptReviewLocalization");
const { validateProductIdentityIr } = require("../services/productIdentityIr");

const STYLE_IR_ENUMS = Object.freeze({
  visualDensity: Object.freeze(["low", "medium", "high"]),
  negativeSpace: Object.freeze(["top_left", "top_right", "top_center", "bottom_center", "bottom_left", "bottom_right", "side_panel"]),
  viewAngle: Object.freeze(["front", "front_three_quarter", "side", "top_down", "low_angle", "eye_level", "multiple"]),
  contrast: Object.freeze(["low", "medium", "high"])
});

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

function text(value, field, maxLength = 300) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    fail(`${field} must be a non-empty string`, { field, maxLength });
  }
  return value.trim();
}

function controlledEnum(value, allowed, field) {
  text(value, field);
  if (!allowed.includes(value)) {
    fail(`${field} is not allowed`, {
      field,
      repairable: true,
      issues: [{ field, issueType: "enum", expected: [...allowed], actual: value }]
    });
  }
}

function textList(value, field, { min = 0, max = 20 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    fail(`${field} has an invalid item count`, { field, min, max });
  }
  return value.map((item, index) => text(item, `${field}[${index}]`));
}

function confidence(value, field) {
  if (!Number.isFinite(value) || value < 0 || value > 1) fail(`${field} must be between 0 and 1`, { field });
  return value;
}

function region(value, field) {
  if (!Array.isArray(value) || value.length !== 4 || value.some((item) => !Number.isFinite(item) || item < 0 || item > 1)) {
    fail(`${field} must contain four normalized coordinates`, { field });
  }
  if (value[0] >= value[2] || value[1] >= value[3]) fail(`${field} must use left, top, right, bottom order`, { field });
  return value;
}

function assetIdSet(assets) {
  if (!Array.isArray(assets)) fail("assets must be an array", { field: "assets" });
  return new Set(assets.map((asset, index) => text(asset?.id, `assets[${index}].id`, 120)));
}

function assetIds(value, assets, field, limits = {}) {
  const ids = textList(value, field, limits);
  const known = assetIdSet(assets);
  const unknownAssetIds = ids.filter((id) => !known.has(id));
  if (unknownAssetIds.length) fail(`${field} contains unknown asset ids`, { field, unknownAssetIds });
  return ids;
}

function validateProductVisualIr(value, assets = []) {
  const ir = object(value, "productVisualIr");
  exactKeys(ir, ["productCount", "geometry", "materials", "colors", "identityAnchors", "uncertainties"], "productVisualIr");
  if (!Number.isInteger(ir.productCount) || ir.productCount < 1 || ir.productCount > 20) {
    fail("productVisualIr.productCount must be an integer between 1 and 20", { field: "productVisualIr.productCount" });
  }

  const geometry = object(ir.geometry, "productVisualIr.geometry");
  exactKeys(geometry, ["containerShape", "capShape", "proportions"], "productVisualIr.geometry");
  for (const key of ["containerShape", "capShape", "proportions"]) {
    assertGeneratedChinese(text(geometry[key], `productVisualIr.geometry.${key}`), `productVisualIr.geometry.${key}`);
  }
  textList(ir.materials, "productVisualIr.materials", { max: 20 })
    .forEach((material, index) => assertGeneratedChinese(material, `productVisualIr.materials[${index}]`));
  textList(ir.uncertainties, "productVisualIr.uncertainties", { max: 20 })
    .forEach((uncertainty, index) => assertGeneratedChinese(uncertainty, `productVisualIr.uncertainties[${index}]`));

  if (!Array.isArray(ir.colors) || ir.colors.length > 20) fail("productVisualIr.colors has an invalid item count", { field: "productVisualIr.colors" });
  ir.colors.forEach((entry, index) => {
    object(entry, `productVisualIr.colors[${index}]`);
    exactKeys(entry, ["role", "value", "confidence"], `productVisualIr.colors[${index}]`);
    assertGeneratedChinese(text(entry.role, `productVisualIr.colors[${index}].role`), `productVisualIr.colors[${index}].role`);
    text(entry.value, `productVisualIr.colors[${index}].value`);
    confidence(entry.confidence, `productVisualIr.colors[${index}].confidence`);
  });

  if (!Array.isArray(ir.identityAnchors) || ir.identityAnchors.length > 30) {
    fail("productVisualIr.identityAnchors has an invalid item count", { field: "productVisualIr.identityAnchors" });
  }
  const knownAssets = assetIdSet(assets);
  ir.identityAnchors.forEach((anchor, index) => {
    const field = `productVisualIr.identityAnchors[${index}]`;
    object(anchor, field);
    exactKeys(anchor, ["type", "value", "assetId", "evidenceRegion", "confidence"], field);
    text(anchor.type, `${field}.type`);
    text(anchor.value, `${field}.value`);
    const id = text(anchor.assetId, `${field}.assetId`, 120);
    if (!knownAssets.has(id)) fail(`${field}.assetId is unknown`, { field: `${field}.assetId`, assetId: id });
    region(anchor.evidenceRegion, `${field}.evidenceRegion`);
    confidence(anchor.confidence, `${field}.confidence`);
  });
  return JSON.parse(JSON.stringify(ir));
}

function validateStyleIr(value, assets = []) {
  const ir = object(value, "styleIr");
  exactKeys(ir, ["sourceType", "composition", "camera", "lighting", "palette", "materials", "typography", "graphicMotifs", "sourceAssetIds", "excludedIdentity"], "styleIr");
  if (!["image_reference", "user_text"].includes(ir.sourceType)) fail("styleIr.sourceType is not allowed", { field: "styleIr.sourceType" });

  const composition = object(ir.composition, "styleIr.composition");
  const camera = object(ir.camera, "styleIr.camera");
  const lighting = object(ir.lighting, "styleIr.lighting");
  const palette = object(ir.palette, "styleIr.palette");
  const typography = object(ir.typography, "styleIr.typography");
  const styleDescription = (value, field) => {
    const normalized = text(value, field);
    return ir.sourceType === "image_reference" ? assertGeneratedChinese(normalized, field) : normalized;
  };
  exactKeys(composition, ["layoutFamily", "visualDensity", "negativeSpace"], "styleIr.composition");
  exactKeys(camera, ["viewAngle", "lensCharacter"], "styleIr.camera");
  exactKeys(lighting, ["key", "contrast", "shadow"], "styleIr.lighting");
  exactKeys(palette, ["dominant", "accent", "relationship"], "styleIr.palette");
  exactKeys(typography, ["hierarchy", "character"], "styleIr.typography");
  styleDescription(composition.layoutFamily, "styleIr.composition.layoutFamily");
  controlledEnum(composition.visualDensity, STYLE_IR_ENUMS.visualDensity, "styleIr.composition.visualDensity");
  controlledEnum(composition.negativeSpace, STYLE_IR_ENUMS.negativeSpace, "styleIr.composition.negativeSpace");
  controlledEnum(camera.viewAngle, STYLE_IR_ENUMS.viewAngle, "styleIr.camera.viewAngle");
  styleDescription(camera.lensCharacter, "styleIr.camera.lensCharacter");
  styleDescription(lighting.key, "styleIr.lighting.key");
  controlledEnum(lighting.contrast, STYLE_IR_ENUMS.contrast, "styleIr.lighting.contrast");
  styleDescription(lighting.shadow, "styleIr.lighting.shadow");
  textList(palette.dominant, "styleIr.palette.dominant", { min: 1, max: 12 })
    .forEach((color, index) => styleDescription(color, `styleIr.palette.dominant[${index}]`));
  textList(palette.accent, "styleIr.palette.accent", { max: 12 })
    .forEach((color, index) => styleDescription(color, `styleIr.palette.accent[${index}]`));
  styleDescription(palette.relationship, "styleIr.palette.relationship");
  textList(ir.materials, "styleIr.materials", { max: 20 })
    .forEach((material, index) => styleDescription(material, `styleIr.materials[${index}]`));
  styleDescription(typography.hierarchy, "styleIr.typography.hierarchy");
  styleDescription(typography.character, "styleIr.typography.character");
  textList(ir.graphicMotifs, "styleIr.graphicMotifs", { max: 20 })
    .forEach((motif, index) => styleDescription(motif, `styleIr.graphicMotifs[${index}]`));
  const excludedIdentity = textList(ir.excludedIdentity, "styleIr.excludedIdentity", { min: 1, max: 20 });
  if (!excludedIdentity.length) fail("styleIr.excludedIdentity must not be empty", { field: "styleIr.excludedIdentity" });
  excludedIdentity.forEach((identity, index) => styleDescription(identity, `styleIr.excludedIdentity[${index}]`));
  const sourceAssetIds = assetIds(ir.sourceAssetIds, assets, "styleIr.sourceAssetIds", { max: 20 });
  if (ir.sourceType === "image_reference" && !sourceAssetIds.length) {
    fail("Image Style IR requires source assets", { field: "styleIr.sourceAssetIds" });
  }
  if (ir.sourceType === "user_text" && sourceAssetIds.length) {
    fail("Text Style IR cannot claim image evidence", { field: "styleIr.sourceAssetIds" });
  }
  return JSON.parse(JSON.stringify(ir));
}

module.exports = { validateProductIdentityIr, validateProductVisualIr, validateStyleIr };
