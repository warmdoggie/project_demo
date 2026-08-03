const { buildFactRegistry } = require("../../services/promptFactRegistry");
const { getSlotSkill } = require("../../services/temuSlotSkills");
const { compileVisualConstraintPack } = require("../../visualOntology/constraintCompiler");
const crypto = require("node:crypto");
const { approveFabeEntries, createFabeRegistry } = require("../../visualOntology/fabeRegistry");
const { selectApplicableFields } = require("../../visualOntology/annotationSchema");
const { createNoPatternControl, createPatternControl } = require("../../visualOntology/patternCatalog");
const { createPreparedManifestArtifact } = require("../../visualOntology/sampleManifest");

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function buildRealManifestInput() {
  const categories = ["cosmetics", "home", "electronics", "apparel"];
  const samples = Array.from({ length: 30 }, (_, index) => {
    const listingIndex = index % 12;
    const sampleId = `real_sample_${String(index + 1).padStart(3, "0")}`;
    return {
      sampleId,
      listingId: `real_listing_${String(listingIndex + 1).padStart(3, "0")}`,
      productFamilyId: `real_family_${String(listingIndex + 1).padStart(3, "0")}`,
      normalizedCategory: categories[listingIndex % categories.length],
      sourceType: "internal_research",
      sourceUrlOrInternalSource: `internal://visual-pilot/${sampleId}.png`,
      assetRef: `local://visual-pilot/${sampleId}.png`,
      slot: "hero",
      evidenceLevel: "curated_reference",
      sha256: crypto.createHash("sha256").update(`sha:${sampleId}`).digest("hex"),
      perceptualHash: crypto.createHash("sha256").update(`phash:${sampleId}`).digest("hex").slice(0, 16),
      capturedAt: "2026-08-01T00:00:00.000Z",
      width: 1200,
      height: 1200,
      reviewStatus: "approved",
      rightsStatus: "approved_internal_research",
      rightsReviewedBy: "fixture_reviewer",
      rightsReviewedAt: "2026-08-02T00:00:00.000Z"
    };
  });
  const manifest = {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion: "fixture-dataset-v1",
    platform: "TEMU",
    provenanceRecords: [{ refId: "reference_ppt_slide_12", source: "internal://reviewed_cosmetics_patterns.pptx#slide=12", rightsStatus: "approved_internal_research", reviewStatus: "approved", reviewedBy: "fixture_reviewer", reviewedAt: "2026-08-02T00:00:00.000Z" }],
    samples
  };
  const splitAssignments = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`real_listing_${String(index + 1).padStart(3, "0")}`, ["discovery", "validation", "golden"][index % 3]]));
  return { manifest, splitAssignments };
}

function buildPreparedManifest() {
  const { manifest, splitAssignments } = buildRealManifestInput();
  return createPreparedManifestArtifact(manifest, splitAssignments);
}

function visualConstraintInput({ category = "cosmetics", pattern = true } = {}) {
  const facts = { productName: "NOVA Lip Gloss", brand: "NOVA", packageText: ["NOVA"], skus: [{ id: "03", label: "03 Rose", color: "silver", specification: "5 ml" }] };
  const factRegistry = buildFactRegistry(facts);
  const fabeEntries = approveFabeEntries(createFabeRegistry([{
    claimId: "fabe_001", feature: "Silicone applicator", advantage: "precise lip edge", benefit: "controlled application",
    evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary"
  }]), { approvedClaimIds: ["fabe_001"], reviewId: "fixture_review", reviewer: "fixture_reviewer", reviewedAt: "2026-08-03T00:00:00.000Z" });
  const annotationContext = { category, slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
  const annotationRecord = {
    sampleId: "real_sample_001",
    ontologyVersion: "visual-ontology-v0.1",
    values: selectApplicableFields(annotationContext).map((field) => field.fieldId === "D03.F019"
      ? { fieldId: field.fieldId, state: "observed", value: 0.68, confidence: 0.92, evidenceRegions: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.5 }], note: "" }
      : { fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" })
  };
  return {
    factRegistry,
    fabeEntries,
    annotationRecord,
    annotationContext,
    patternControl: pattern ? createPatternControl("cosmetics.hero.product_effect.v0") : createNoPatternControl({ category, slotId: "hero", provenanceRef: `pilot:no-pattern:${category}:hero`, knownBiases: [`no-approved-${category}-pattern`] }),
    category,
    slotId: "hero",
    preparedManifest: buildPreparedManifest()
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

module.exports = { buildPreparedManifest, buildRealManifestInput, createPromptVisualConstraintInputs, promptInput, visualConstraintInput };
