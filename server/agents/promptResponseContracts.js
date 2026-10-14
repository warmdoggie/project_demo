const PRODUCT_VISUAL_EXAMPLE = Object.freeze({
  productCount: 1,
  geometry: { containerShape: "观察到的容器形状", capShape: "观察到的瓶盖形状或无瓶盖", proportions: "观察到的比例" },
  materials: ["观察到的材质"],
  colors: [{ role: "主色", value: "观察到的原始颜色", confidence: 0.8 }],
  identityAnchors: [{
    type: "logo",
    value: "observed identity text",
    assetId: "supplied product asset id",
    evidenceRegion: [0.1, 0.1, 0.9, 0.9],
    confidence: 0.8
  }],
  uncertainties: []
});

const PRODUCT_IDENTITY_ANALYSIS_EXAMPLE = Object.freeze({
  productVisualIr: PRODUCT_VISUAL_EXAMPLE,
  visualAnalysis: {
    productCount: 1,
    referenceAssets: [{ assetId: "supplied product asset id", role: "canonical_product_identity", view: "front", confidence: 0.98 }],
    components: [{
      componentId: "product_body", type: "body", name: "观察到的产品主体", parentComponentId: null,
      geometry: "观察到的几何形态", material: "观察到的材质", color: "观察到的颜色",
      evidence: [{ assetId: "supplied product asset id", region: [0.1, 0.1, 0.9, 0.9], confidence: 0.98 }]
    }],
    relations: [],
    textAnchors: [{
      anchorId: "package_text", type: "package_text", textClassification: "package_identity_text", text: "观察到的包装文字",
      evidence: [{ assetId: "supplied product asset id", region: [0.2, 0.4, 0.8, 0.6], confidence: 0.98 }]
    }],
    logoAnchors: [{
      anchorId: "product_logo", type: "logo", textClassification: "brand_name", value: "观察到的 Logo",
      evidence: [{ assetId: "supplied product asset id", region: [0.2, 0.2, 0.8, 0.4], confidence: 0.98 }]
    }],
    colorRegions: [{
      anchorId: "identity_color", value: "观察到的身份颜色",
      evidence: [{ assetId: "supplied product asset id", region: [0.1, 0.1, 0.9, 0.9], confidence: 0.98 }]
    }],
    materialRegions: [{
      anchorId: "identity_material", value: "观察到的身份材质",
      evidence: [{ assetId: "supplied product asset id", region: [0.1, 0.1, 0.9, 0.9], confidence: 0.98 }]
    }],
    visualObservations: [{ observationId: "visible_geometry", type: "geometry", value: "直接可见的几何观察", confidence: 0.98 }],
    uncertainties: [],
    blockingIssues: []
  }
});

const STYLE_EXAMPLE = Object.freeze({
  sourceType: "image_reference",
  composition: { layoutFamily: "观察到的构图", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
  lighting: { key: "左上方柔光", contrast: "medium", shadow: "柔和落地阴影" },
  palette: { dominant: ["观察到的主色"], accent: [], relationship: "观察到的色彩关系" },
  materials: ["观察到的材质"],
  typography: { hierarchy: "单行标题", character: "现代无衬线" },
  graphicMotifs: ["观察到的图形元素"],
  sourceAssetIds: ["supplied style asset id"],
  excludedIdentity: ["参考产品", "参考标志", "参考包装文字"]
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
    objective: "简短创意意图",
    creativeDirection: "简短视觉方向",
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

// These suite defaults are shape-only. A shared fallback can be sent by callers that do not supply a
// local schema, so it must never carry a finished art direction, product, prop or copy to imitate.
const SUITE_STYLE_CONTRACT_EXAMPLE = Object.freeze({
  userStyleBrief: "<user brief, verbatim>",
  creativeIntent: {
    thesis: "<free English statement of the named creative intent that must survive into the suite>",
    recognitionGoal: "<free English recognition goal based on visible art direction, not only colour or mood>"
  },
  palette: {
    roles: {
      primary: "<free English primary-colour description>",
      secondary: "<free English secondary-colour description>",
      neutral: "<free English neutral-colour description>",
      accent: "<free English accent-colour description>"
    },
    brightness: "<free English brightness description>"
  },
  lighting: {
    keyLight: "<free English key-light description>",
    fillLight: "<free English fill-light description>",
    shadowStyle: "<free English shadow description>",
    contrast: "<free English contrast description>"
  },
  materialRendering: ["<free English material-rendering description>"],
  typography: {
    voice: "<free English type-voice description>",
    scaleRatio: "<free English hierarchy description>",
    alignment: "<free English alignment description>"
  },
  graphicLanguage: "<free English graphic-language description>",
  backgroundFamily: {
    description: "<one shared English background-family description>",
    members: ["<member one>", "<member two>", "<member three>"]
  },
  density: "<free English density description>",
  mood: ["<mood word>", "<mood word>"],
  negatives: ["<optional style effect to avoid>"]
});

// A plan's expressions are free English descriptions. The entries below demonstrate fields only;
// the supplied slot briefs decide every visual method.
const SLOT_CREATIVE_PLANS_EXAMPLE = Object.freeze({
  plans: [
    {
      slotId: "<supplied slot id>",
      rationale: "<why this composition serves this slot>",
      variations: [],
      expressions: {
        layoutGrammar: "<free English composition description>",
        productPlacement: "<free English product-placement description>",
        productBase: "<free English grounding description>",
        props: [],
        graphicTreatment: "<free English graphic-treatment description>",
        themeExpression: "<free English description of how this frame expresses the user's named theme>"
      }
    }
  ]
});

// Copy defaults demonstrate the response shape only; no product claim or finished wording belongs here.
const SLOT_COPY_EXAMPLE = Object.freeze({
  slots: [
    {
      slotId: "<supplied slot id>",
      headline: "<slot-specific approved headline>",
      supporting: ["<optional approved supporting line>"],
      sellingPoints: [{ approvedClaim: "<exact approvedClaims item>", icon: "<simple matching line icon>", title: "<bold short summary>", explanation: "<brief lighter-weight explanation>" }],
      badge: "<optional approved badge>",
      labels: []
    }
  ]
});

const CONTRACTS = Object.freeze({
  suite_style_contract: Object.freeze({ version: "suite_style_contract.v2", envelopeKey: "suiteStyleContract", example: SUITE_STYLE_CONTRACT_EXAMPLE }),
  slot_copy: Object.freeze({ version: "slot_copy.v2", envelopeKey: "slotCopy", example: SLOT_COPY_EXAMPLE }),
  slot_creative_plans: Object.freeze({ version: "slot_creative_plans.v1", envelopeKey: "slotCreativePlans", example: SLOT_CREATIVE_PLANS_EXAMPLE }),
  product_visual_ir: Object.freeze({ version: "product_visual_ir.v1", envelopeKey: "productVisualIr", example: PRODUCT_VISUAL_EXAMPLE }),
  product_identity_analysis: Object.freeze({ version: "product_identity_analysis.v1", envelopeKey: "productIdentityAnalysis", example: PRODUCT_IDENTITY_ANALYSIS_EXAMPLE }),
  style_ir: Object.freeze({ version: "style_ir.v1", envelopeKey: "styleIr", example: STYLE_EXAMPLE }),
  visual_research_observation: Object.freeze({ version: "visual_research_observation.v1", envelopeKey: "visualResearchObservation", example: VISUAL_RESEARCH_OBSERVATION_EXAMPLE }),
  copy_suggestions: Object.freeze({ version: "copy_suggestions.v1", envelopeKey: "copySuggestions", example: COPY_EXAMPLE }),
  creative_ir: Object.freeze({ version: "creative_ir.v2", envelopeKey: "creativeIr", example: CREATIVE_EXAMPLE }),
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
