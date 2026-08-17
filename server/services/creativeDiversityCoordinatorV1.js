const { createHttpError } = require("../utils/errors");

const CONTACT_MODES = Object.freeze(["none", "handheld", "in_use", "natural_surface", "designed_surface"]);
const PROFILES = Object.freeze([
  Object.freeze({ commercialObjective: "establish_identity", productState: "display_ready", narrativeMode: "brand_statement", shotScale: "medium_closeup", viewAngle: "front_three_quarter", compositionFamily: "iconic_asymmetry", interaction: "none", contactMode: "none", environment: "controlled_studio", light: "sculpted_key", informationDensity: "low", copyRole: "optional_or_none" }),
  Object.freeze({ commercialObjective: "explain_verified_value", productState: "feature_revealed", narrativeMode: "evidence_annotated", shotScale: "closeup", viewAngle: "side", compositionFamily: "structured_callouts", interaction: "handheld_inspection", contactMode: "handheld", environment: "technical_workspace", light: "crisp_directional", informationDensity: "high", copyRole: "verified_claim" }),
  Object.freeze({ commercialObjective: "demonstrate_use", productState: "actively_used", narrativeMode: "lived_demonstration", shotScale: "medium", viewAngle: "eye_level", compositionFamily: "human_interaction", interaction: "in_use", contactMode: "in_use", environment: "real_use_context", light: "natural_window", informationDensity: "medium", copyRole: "product_observation" }),
  Object.freeze({ commercialObjective: "reveal_craft", productState: "detail_exposed", narrativeMode: "material_study", shotScale: "macro", viewAngle: "top_down", compositionFamily: "cropped_detail", interaction: "isolated_detail", contactMode: "natural_surface", environment: "material_context", light: "grazing_light", informationDensity: "detail_dense", copyRole: "detail_label_or_none" }),
  Object.freeze({ commercialObjective: "compare_states", productState: "open_arrangement", narrativeMode: "system_overview", shotScale: "wide", viewAngle: "low_angle", compositionFamily: "distributed_system", interaction: "arranged_components", contactMode: "designed_surface", environment: "graphic_environment", light: "soft_ambient", informationDensity: "layered", copyRole: "orientation" }),
  Object.freeze({ commercialObjective: "document_specification", productState: "multi_view_mapped", narrativeMode: "dimensional_readout", shotScale: "full", viewAngle: "multiple", compositionFamily: "technical_diagram", interaction: "relational_mapping", contactMode: "none", environment: "neutral_field", light: "even_documentary", informationDensity: "specification_dense", copyRole: "verified_specification" })
]);

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function preferredProfile(slotType, fallback) {
  if (slotType === "hero") return 0;
  if (slotType === "core_selling_point") return 1;
  if (slotType === "usage_scene") return 2;
  if (slotType === "product_detail") return 3;
  if (slotType === "comparison") return 4;
  if (["dimensions", "multi_angle"].includes(slotType)) return 5;
  return fallback % PROFILES.length;
}

function coordinateSuiteDiversity({ concept, slots } = {}) {
  if (!concept || typeof concept !== "object" || !String(concept.conceptId || "").trim()) fail("A selected creative concept is required", { field: "concept" });
  if (!Array.isArray(slots) || !slots.length) fail("At least one suite slot is required", { field: "slots" });
  const reservedProfiles = new Set(slots.map((slot, index) => preferredProfile(String(slot?.slotType || slot?.id || "").trim(), index)));
  const usedProfiles = new Set();
  const seenTypes = new Set();
  return slots.map((slot, index) => {
    const slotType = String(slot?.slotType || slot?.id || "").trim();
    const slotInstanceId = String(slot?.slotInstanceId || slot?.id || "").trim();
    if (!slotType || !slotInstanceId) fail("Every diversity assignment requires slot identity", { field: `slots.${index}` });
    const preferredIndex = preferredProfile(slotType, index);
    let profileIndex = preferredIndex;
    if (seenTypes.has(slotType) || usedProfiles.has(profileIndex)) {
      profileIndex = PROFILES.findIndex((_, candidate) => !usedProfiles.has(candidate) && !reservedProfiles.has(candidate));
      if (profileIndex < 0) profileIndex = PROFILES.findIndex((_, candidate) => !usedProfiles.has(candidate));
      if (profileIndex < 0) profileIndex = (preferredIndex + index) % PROFILES.length;
    }
    seenTypes.add(slotType);
    usedProfiles.add(profileIndex);
    return {
      slotType,
      slotInstanceId,
      slotIndex: Number(slot.slotIndex || index + 1),
      conceptId: concept.conceptId,
      ...PROFILES[profileIndex]
    };
  });
}

module.exports = { CONTACT_MODES, coordinateSuiteDiversity };
