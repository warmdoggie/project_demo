const { buildFactRegistry } = require("../../services/promptFactRegistry");
const { getSlotSkill } = require("../../services/temuSlotSkills");
const { compileVisualConstraintPack } = require("../../visualOntology/constraintCompiler");
const { getPattern } = require("../../visualOntology/patternCatalog");

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function visualConstraintInput() {
  return {
    factRegistry: {
      facts: [
        { factId: "product_name", type: "product_name", value: "NOVA Lip Gloss", sourceRole: "product_identity", sourceRef: "product_name" },
        { factId: "brand_name", type: "brand", value: "NOVA", sourceRole: "product_brand", sourceRef: "brand_name" },
        { factId: "package_text_001", type: "package_text", value: "NOVA", sourceRole: "product_copy", sourceRef: "package_text_001" },
        { factId: "color_001", type: "color", value: "silver", sourceRole: "product_identity", sourceRef: "color_001", fieldId: "D03.F019" },
        { factId: "sku_001", type: "registered_sku", value: "03 Rose", sourceRole: "product_sku", sourceRef: "sku_001" }
      ]
    },
    fabeEntries: [{
      claimId: "fabe_001", feature: "Silicone applicator", advantage: "precise lip edge", benefit: "controlled application",
      evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary", status: "approved", source: "user_verified"
    }],
    observations: [{ observationId: "obs_001", fieldId: "D03.F019", operator: "equals", value: "silver", confidence: 0.92, sourceRef: "observation:obs_001", affects: "identity" }],
    pattern: getPattern("cosmetics.hero.product_effect.v0"),
    slotId: "hero"
  };
}

function promptInput() {
  const facts = {
    productName: "NOVA Lip Gloss",
    brand: "NOVA",
    packageText: ["NOVA", "03 ROSE"],
    lockedText: ["NOVA", "03 ROSE"],
    claims: [],
    sourceAssetIds: ["asset_product_001"],
    skus: [{ id: "03", label: "03 Rose", color: "silver", specification: "5 ml" }]
  };
  return {
    slotInstanceId: "visual_constraint_slot_01",
    slotIndex: 1,
    facts,
    registry: buildFactRegistry(facts),
    skill: getSlotSkill("hero"),
    constraints: {
      platform: "TEMU",
      category: "cosmetics",
      generationProvider: "apimart-gemini",
      visualStyle: "clean premium beauty",
      approvedCopy: {},
      claimRegistry: [],
      productVisualIr: {
        productCount: 1,
        geometry: { containerShape: "glass tube", capShape: "cylinder", proportions: "tall compact" },
        materials: ["clear glass"],
        colors: [{ role: "liquid", value: "silver", confidence: 0.92 }],
        identityAnchors: [],
        uncertainties: []
      },
      styleIr: {
        sourceType: "image_reference",
        composition: { layoutFamily: "compact asymmetric hero", visualDensity: "low", negativeSpace: "top_left" },
        camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
        lighting: { key: "large soft source upper left", contrast: "medium-low", shadow: "soft grounded" },
        palette: { dominant: ["warm peach", "cream"], accent: ["silver"], relationship: "analogous warm" },
        materials: ["translucent acrylic"],
        typography: { hierarchy: "single headline", character: "modern sans serif" },
        graphicMotifs: ["soft curved highlight"],
        sourceAssetIds: ["asset_style_001"],
        excludedIdentity: ["reference product", "reference logo", "reference package text"]
      },
      userDirection: "Keep the product identity exact"
    },
    creativeIr: {
      slotId: "hero",
      objective: "Present the NOVA product clearly",
      creativeDirection: "clean premium beauty",
      composition: { layoutType: "single_focus", productAnchor: "center", productScalePercent: 62, productRotationDegrees: 0, productCount: 1, negativeSpaceZone: "top_left", depthLayers: ["foreground_product", "background_graphics"] },
      camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
      lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
      background: { type: "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
      copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] },
      strategyId: "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
      productPresentation: { grouping: "compact", occlusion: "none", contactSurface: "acrylic pedestal" },
      artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["soft curved highlight"] },
      referenceControl: { productIdentityAssetIds: ["asset_product_001"], styleAssetIds: ["asset_style_001"] },
      props: [{ type: "surface", name: "soft acrylic pedestal", position: "bottom_center" }]
    },
    assets: [
      { assetId: "asset_product_001", role: "product_identity", order: 0 },
      { assetId: "asset_style_001", role: "style_reference", order: 1 }
    ],
    versions: { skillCatalog: "temu-skill-catalog-v1", policy: "temu-policy-v1" }
  };
}

function createPromptVisualConstraintInputs() {
  const baselineInput = promptInput();
  const optimizedInput = promptInput();
  optimizedInput.constraints.visualConstraintPack = compileVisualConstraintPack(visualConstraintInput());
  return { baselineInput: copy(baselineInput), optimizedInput: copy(optimizedInput) };
}

module.exports = { createPromptVisualConstraintInputs };
