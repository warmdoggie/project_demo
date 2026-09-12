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

// Style values are free descriptive text, never tokens from a closed list, and the example is written
// in English because the values go straight into the image prompt.
//
// **The example is deliberately about a different product for a different brief** — a ceramic coffee mug
// for a specialty roaster, not a beauty product. A filled example is required (an all-blank one teaches
// the model to answer nothing), but a same-category filled example gets copied wholesale: the live run
// once returned all twelve fields at 100% overlap with the example, which is where an unasked-for acrylic
// surface and a pair of makeup brushes came from. `exampleGuard` now rejects reuse as a repairable error.
const SUITE_STYLE_CONTRACT_EXAMPLE = Object.freeze({
  userStyleBrief: "用户原话，逐字保留，不要改写或翻译",
  palette: {
    roles: {
      primary: "kiln-fired clay, close to #B8624A, matte and slightly uneven where the glaze thinned over the rim",
      secondary: "unbleached linen, close to #E4DACB, the colour of the napkin the mug sits on",
      neutral: "cool slate, close to #6E7476, the shadow side of the table it stands on",
      accent: "baked espresso, close to #4A2E22, used only in the small type and the rule beneath it"
    },
    brightness: "mid-key overall — the table holds the midtones so the clay reads warm against it rather than glowing on a white page"
  },
  lighting: {
    keyLight: "one window high and to the right, unmodified, so the glaze carries a long soft gradient rather than a hotspot",
    fillLight: "a white card low on the shadow side, just enough to keep the unglazed foot from going to black",
    shadowStyle: "a single directional shadow falling left across the table grain, with a soft edge that stays readable",
    contrast: "medium contrast, midtones doing the work, no clipped highlight on the glaze"
  },
  materialRendering: [
    "the glaze reads as satin rather than glassy, with fine crazing visible where the light rakes across it",
    "the unglazed foot ring shows raw grogged clay, matte and slightly abrasive against the polished table"
  ],
  typography: {
    voice: "a condensed grotesque for the roast name, with a small letterspaced line beneath it",
    scaleRatio: "the roast name clearly dominant, the tasting note small enough to stay a caption",
    alignment: "flush left with the mug's left edge, so type and object share one optical line"
  },
  graphicLanguage: "one short rule in the accent colour under the roast name, and a small circular stamp at the lower right — nothing else drawn",
  backgroundFamily: {
    description: "all warm neutral surfaces under the same window light; they differ only in surface grain and how far the shadow travels",
    members: [
      "an oiled walnut table with the shadow falling a short distance to the left",
      "a bare concrete counter that keeps the shadow tight and cool",
      "a linen runner over wood, softening the shadow edge and warming the midtones",
      "a dark steel worktop that lets the shadow disappear and the mug carry the frame"
    ]
  },
  density: "the mug, the roast name and the stamp share the frame, with the left third deliberately quiet for the shadow",
  mood: ["grounded", "crafted"],
  negatives: ["no steam or poured liquid", "no hands", "no second vessel in frame"]
});

// Six plans in one response, because the point is that the six differ from each other and a per-slot
// call cannot see what the others chose. `variations` nominates candidates for the axes a slot is
// measured to vary on; `expressions` is free text — English, because it goes into the image prompt.
//
// Same rule as the style example: **this belongs to a different product and an unrelated brief.** Its
// props, its support surface and its layout wording are not suggestions. A live run once copied these
// props verbatim, which is why every usage-scene image arrived with makeup brushes in it.
const SLOT_CREATIVE_PLANS_EXAMPLE = Object.freeze({
  plans: [
    {
      slotId: "hero",
      rationale: "The mug carries the frame alone so the glaze and the roast name land in one look",
      variations: [{ fieldId: "D03.F022", candidates: ["centered", "diagonal"] }],
      expressions: {
        layoutGrammar: "the mug sits low and right of centre, and the roast name hangs from the upper-left corner on a shared optical margin with a short rule beneath it",
        productPlacement: "the mug occupies the lower-right third, roughly a third of the frame height, the surface reading as the largest single object",
        productBase: "no riser — the mug rests directly on the table and its own shadow does the grounding",
        props: [],
        graphicTreatment: "one short rule in the accent colour under the name, plus a small circular stamp at the lower right"
      }
    },
    {
      slotId: "usage_scene",
      rationale: "Show the mug mid-morning, so the viewer places it on their own table",
      variations: [{ fieldId: "D03.F018", candidates: ["left", "bottom"] }],
      expressions: {
        layoutGrammar: "the tabletop fills the frame; the upper right falls away into a defocused kitchen, with the roast name on a clear part of the surface",
        productPlacement: "the mug anchors the lower-left foreground at about a quarter of the frame width, sharp against the defocused room behind it",
        productBase: "the mug stands on a folded linen napkin that softens the contact shadow",
        props: ["a scatter of whole coffee beans", "a small brass spoon resting on the napkin edge"],
        graphicTreatment: "no drawn graphics — depth of field and the fall of window light separate the layers"
      }
    }
  ]
});

// The words that appear inside each image. Same rule as the other examples: it belongs to a different
// product on an unrelated brief (a coffee mug), so any reuse is visibly wrong content.
const SLOT_COPY_EXAMPLE = Object.freeze({
  slots: [
    {
      slotId: "hero",
      headline: "Ethiopia Guji, Washed",
      supporting: ["Roasted in small batches every Tuesday"],
      badge: "250G",
      labels: []
    },
    {
      slotId: "core_selling_point",
      headline: "Notes of Apricot and Cocoa",
      supporting: ["Natural process, dried on raised beds for 18 days"],
      badge: "",
      labels: []
    }
  ]
});

const CONTRACTS = Object.freeze({
  suite_style_contract: Object.freeze({ version: "suite_style_contract.v2", envelopeKey: "suiteStyleContract", example: SUITE_STYLE_CONTRACT_EXAMPLE }),
  slot_copy: Object.freeze({ version: "slot_copy.v1", envelopeKey: "slotCopy", example: SLOT_COPY_EXAMPLE }),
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
