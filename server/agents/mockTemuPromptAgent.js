const { getSlotSkill } = require("../services/temuSlotSkills");

function firstFactRef(registry, skill) {
  return (registry?.facts || []).find((fact) => skill.requiredFactTypes.includes(fact.type))?.factId || "product_name";
}

function creativeItem(slot, registry) {
  const skill = getSlotSkill(slot.id);
  const scale = Math.round((skill.compositionRules.productScaleRange.min + skill.compositionRules.productScaleRange.max) / 2);
  return {
    slotId: slot.id,
    objective: slot.description || `Plan ${slot.id}`,
    creativeDirection: `clean commercial ${slot.id}`,
    composition: {
      layoutType: skill.compositionRules.allowedLayoutTypes[0],
      productAnchor: skill.compositionRules.allowedProductAnchors[0],
      productScalePercent: scale,
      productRotationDegrees: 0,
      productCount: skill.compositionRules.productCount.min,
      negativeSpaceZone: skill.copyRules.safeZones[0],
      depthLayers: ["foreground_product", "background_graphics"]
    },
    camera: { shotType: "medium_closeup", viewAngle: slot.id === "multi_angle" ? "multiple" : "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
    lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
    background: { type: slot.id === "multi_angle" ? "studio_solid" : "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
    copy: {
      approvedCopyId: null,
      zone: skill.copyRules.safeZones[0],
      alignment: "left",
      factRefs: skill.copyRules.requireFactRefs ? [firstFactRef(registry, skill)] : []
    },
    props: []
  };
}

async function planSlots({ slots, factRegistry }) {
  return {
    items: slots.map((slot) => creativeItem(slot, factRegistry)),
    meta: {
      provider: "mock",
      requestedModel: "mock",
      resolvedModel: "mock",
      providerLatencyMs: 0,
      usage: { available: false, promptTokens: null, completionTokens: null, totalTokens: null },
      finishReason: "stop"
    }
  };
}

module.exports = { planSlots };
