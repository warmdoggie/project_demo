const { getSlotSkill } = require("../services/temuSlotSkills");
const { resolvePromptStrategy } = require("../services/promptStrategyRegistry");

function firstFactRef(registry, skill) {
  return (registry?.facts || []).find((fact) => skill.requiredFactTypes.includes(fact.type))?.factId || "product_name";
}

function creativeItem(slot, registry, context = {}) {
  const slotType = slot.slotType || slot.id;
  const slotInstanceId = slot.slotInstanceId || slot.id;
  const slotIndex = Number(slot.slotIndex || 1);
  const skill = getSlotSkill(slotType);
  const scale = Math.round((skill.compositionRules.productScaleRange.min + skill.compositionRules.productScaleRange.max) / 2);
  const strategy = resolvePromptStrategy({
    platform: context.platform || "TEMU",
    slotId: slotType,
    category: context.category || "general",
    generationProvider: context.generationProvider || "apimart-gemini"
  });
  const approvedClaim = (context.claimRegistry || []).find((claim) => ["verified", "approved"].includes(claim.status));
  const approvedCopyId = Object.keys(context.approvedCopy || {})[0] || null;
  const useApprovedSellingPoint = slotType === "core_selling_point" && approvedClaim && approvedCopyId;
  return {
    slotId: slotType,
    ...(slot.slotInstanceId ? { slotType, slotInstanceId, slotIndex } : {}),
    objective: slot.description || `Plan ${slotInstanceId}`,
    creativeDirection: `clean commercial ${slotType} variation ${slotIndex}`,
    strategyId: strategy.strategyId,
    composition: {
      layoutType: skill.compositionRules.allowedLayoutTypes[0],
      productAnchor: skill.compositionRules.allowedProductAnchors[0],
      productScalePercent: scale,
      productRotationDegrees: 0,
      productCount: skill.compositionRules.productCount.min,
      negativeSpaceZone: skill.copyRules.safeZones[0],
      depthLayers: ["foreground_product", "background_graphics"]
    },
    camera: { shotType: "medium_closeup", viewAngle: slotType === "multi_angle" ? "multiple" : "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
    lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
    background: { type: slotType === "multi_angle" ? "studio_solid" : "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
    productPresentation: { grouping: "single", occlusion: "none", contactSurface: "acrylic pedestal" },
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: [] },
    referenceControl: {
      productIdentityAssetIds: (context.standardAssets || []).map((asset) => asset.id),
      styleAssetIds: (context.styleReferenceAssets || []).map((asset) => asset.id)
    },
    copy: {
      approvedCopyId: useApprovedSellingPoint ? approvedCopyId : null,
      zone: skill.copyRules.safeZones[0],
      alignment: "left",
      factRefs: skill.copyRules.requireFactRefs ? [firstFactRef(registry, skill)] : [],
      claimRefs: useApprovedSellingPoint ? [approvedClaim.claimId] : []
    },
    props: []
  };
}

async function planSlots(input) {
  return {
    items: input.slots.map((slot) => creativeItem(slot, input.factRegistry, input)),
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
