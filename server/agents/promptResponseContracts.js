const PRODUCT_VISUAL_EXAMPLE = Object.freeze({
  productCount: 1,
  geometry: { containerShape: "observed shape", capShape: "observed cap or none", proportions: "observed proportions" },
  materials: [],
  colors: [{ role: "primary", value: "observed color", confidence: 0.8 }],
  identityAnchors: [{
    type: "logo",
    value: "observed identity text",
    assetId: "supplied product asset id",
    evidenceRegion: [0.1, 0.1, 0.9, 0.9],
    confidence: 0.8
  }],
  uncertainties: []
});

const STYLE_EXAMPLE = Object.freeze({
  sourceType: "image_reference",
  composition: { layoutFamily: "observed layout", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
  lighting: { key: "soft upper left", contrast: "medium", shadow: "soft grounded" },
  palette: { dominant: ["observed dominant color"], accent: [], relationship: "observed relationship" },
  materials: [],
  typography: { hierarchy: "single headline", character: "modern sans serif" },
  graphicMotifs: [],
  sourceAssetIds: ["supplied style asset id"],
  excludedIdentity: ["reference product", "reference logo", "reference package text"]
});

const VISUAL_RESEARCH_OBSERVATION_EXAMPLE = Object.freeze({
  schemaVersion: "visual-research-observation-v1",
  sampleId: "supplied sample id",
  ontologyVersion: "supplied ontology version",
  openDescription: "direct visual observation",
  values: [{ fieldId: "supplied field id", state: "unknown", value: null, confidence: 0, evidenceRegions: [] }],
  anomalies: [],
  modelMeta: {
    provider: "provider id",
    requestedModel: "requested model",
    resolvedModel: "resolved model",
    latencyMs: 0,
    usage: { totalTokens: 0 }
  }
});

const COPY_EXAMPLE = Object.freeze({
  items: [{ claimId: "supplied claim id", copyId: "stable candidate id", text: "SHORT ENGLISH COPY" }]
});

const CREATIVE_EXAMPLE = Object.freeze({
  items: [{
    slotId: "requested slot id",
    slotType: "requested slot type",
    slotInstanceId: "requested slot instance id",
    slotIndex: 1,
    objective: "short intent",
    creativeDirection: "short visual direction",
    strategyId: "resolved strategy id",
    composition: { layoutType: "centered", productAnchor: "center", productScalePercent: 60, productRotationDegrees: 0, productCount: 1, negativeSpaceZone: "top_left", depthLayers: ["foreground_product", "background_graphics"] },
    camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
    lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
    background: { type: "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
    productPresentation: { grouping: "single", occlusion: "none", contactSurface: "acrylic pedestal" },
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: [] },
    referenceControl: { productIdentityAssetIds: ["supplied product asset id"], styleAssetIds: [] },
    copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] },
    props: [{ type: "surface", name: "acrylic pedestal", position: "bottom_center" }]
  }]
});

const CONTRACTS = Object.freeze({
  product_visual_ir: Object.freeze({ version: "product_visual_ir.v1", envelopeKey: "productVisualIr", example: PRODUCT_VISUAL_EXAMPLE }),
  style_ir: Object.freeze({ version: "style_ir.v1", envelopeKey: "styleIr", example: STYLE_EXAMPLE }),
  visual_research_observation: Object.freeze({ version: "visual_research_observation.v1", envelopeKey: "visualResearchObservation", example: VISUAL_RESEARCH_OBSERVATION_EXAMPLE }),
  copy_suggestions: Object.freeze({ version: "copy_suggestions.v1", envelopeKey: "copySuggestions", example: COPY_EXAMPLE }),
  creative_ir: Object.freeze({ version: "creative_ir.v1", envelopeKey: "creativeIr", example: CREATIVE_EXAMPLE }),
  visual_annotation_v2: Object.freeze({ version: "visual_annotation.v2", envelopeKey: "visualAnnotation", example: { values: [] } })
});

function getPromptContract(name) {
  const contract = CONTRACTS[name];
  if (!contract) throw new Error(`Unknown prompt response contract: ${name}`);
  return contract;
}

function contractInstruction(name, example) {
  const contract = getPromptContract(name);
  return [
    `Output contract: ${contract.version}.`,
    "Return one JSON value only, without Markdown or commentary.",
    "Return exactly the demonstrated keys at every level; do not rename, omit, or add keys.",
    `JSON example: ${JSON.stringify(example || contract.example)}`
  ].join(" ");
}

function unwrapContractEnvelope(name, value) {
  const { envelopeKey } = getPromptContract(name);
  if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && value[envelopeKey] && typeof value[envelopeKey] === "object") {
    return value[envelopeKey];
  }
  return value;
}

module.exports = { CONTRACTS, contractInstruction, getPromptContract, unwrapContractEnvelope };
