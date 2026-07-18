const { createHttpError } = require("../utils/errors");
const { getSlotSkill } = require("../services/temuSlotSkills");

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

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function object(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${field} must be an object`, { field });
  return value;
}

function text(value, field, maxLength = 500, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    fail(`${field} must be a non-empty string`, { field, maxLength });
  }
  return value.trim();
}

function enumValue(value, allowed, field) {
  if (!allowed.includes(value)) fail(`${field} is not allowed`, { field, value, allowed });
  return value;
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

function validateCreativeItem(item, slot, factRegistry) {
  object(item, "item");
  if (item.slotId !== slot.id) fail("Creative IR slot order or identity does not match the request", { expected: slot.id, received: item.slotId });
  const skill = getSlotSkill(slot.id);
  const composition = object(item.composition, `${slot.id}.composition`);
  const camera = object(item.camera, `${slot.id}.camera`);
  const lighting = object(item.lighting, `${slot.id}.lighting`);
  const background = object(item.background, `${slot.id}.background`);
  const copy = object(item.copy, `${slot.id}.copy`);

  text(item.objective, `${slot.id}.objective`);
  text(item.creativeDirection, `${slot.id}.creativeDirection`);
  enumValue(composition.layoutType, skill.compositionRules.allowedLayoutTypes, `${slot.id}.composition.layoutType`);
  enumValue(composition.productAnchor, skill.compositionRules.allowedProductAnchors, `${slot.id}.composition.productAnchor`);
  number(composition.productScalePercent, `${slot.id}.composition.productScalePercent`, skill.compositionRules.productScaleRange.min, skill.compositionRules.productScaleRange.max, true);
  number(composition.productRotationDegrees, `${slot.id}.composition.productRotationDegrees`, -180, 180);
  number(composition.productCount, `${slot.id}.composition.productCount`, skill.compositionRules.productCount.min, skill.compositionRules.productCount.max, true);
  enumValue(composition.negativeSpaceZone, skill.copyRules.safeZones, `${slot.id}.composition.negativeSpaceZone`);
  stringList(composition.depthLayers, `${slot.id}.composition.depthLayers`, { min: 1, max: 5 });

  for (const field of ["shotType", "viewAngle", "elevation", "lensStyle", "depthOfField"]) {
    enumValue(camera[field], ENUMS[field], `${slot.id}.camera.${field}`);
  }
  text(lighting.keyLight, `${slot.id}.lighting.keyLight`, 100);
  text(lighting.fillLight, `${slot.id}.lighting.fillLight`, 100);
  enumValue(lighting.contrast, ENUMS.contrast, `${slot.id}.lighting.contrast`);
  text(lighting.shadowStyle, `${slot.id}.lighting.shadowStyle`, 100);

  enumValue(background.type, ENUMS.backgroundType, `${slot.id}.background.type`);
  stringList(background.palette, `${slot.id}.background.palette`, { min: 1, max: 5 });
  text(background.texture, `${slot.id}.background.texture`, 100);
  if (background.environment !== null) text(background.environment, `${slot.id}.background.environment`, 160);

  if (copy.approvedCopyId !== null) text(copy.approvedCopyId, `${slot.id}.copy.approvedCopyId`, 100);
  enumValue(copy.zone, skill.copyRules.safeZones, `${slot.id}.copy.zone`);
  enumValue(copy.alignment, ENUMS.alignment, `${slot.id}.copy.alignment`);
  const factRefs = stringList(copy.factRefs, `${slot.id}.copy.factRefs`, { max: 12 });
  const registry = factRegistry?.byId || {};
  const unknownFactRefs = factRefs.filter((factId) => !registry[factId]);
  if (unknownFactRefs.length) fail("Creative IR references unknown product facts", { slotId: slot.id, unknownFactRefs });
  if (skill.copyRules.requireFactRefs && !factRefs.length) fail("This slot requires traceable fact references", { slotId: slot.id });

  if (!Array.isArray(item.props) || item.props.length > skill.propRules.maxCount) {
    fail("Creative IR contains too many props", { slotId: slot.id, maxCount: skill.propRules.maxCount });
  }
  for (const [index, prop] of item.props.entries()) {
    object(prop, `${slot.id}.props[${index}]`);
    enumValue(prop.type, skill.propRules.allowedTypes, `${slot.id}.props[${index}].type`);
    text(prop.name, `${slot.id}.props[${index}].name`, 100);
    text(prop.position, `${slot.id}.props[${index}].position`, 100);
  }
  return item;
}

function validateCreativeIr(items, slots, factRegistry) {
  if (!Array.isArray(items) || items.length !== slots.length) {
    fail("Creative IR must contain exactly one item per requested slot", { expected: slots.length, received: Array.isArray(items) ? items.length : null });
  }
  return items.map((item, index) => validateCreativeItem(item, slots[index], factRegistry));
}

module.exports = { validateCreativeIr };
