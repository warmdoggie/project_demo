const { analyzeProduct, analyzeStyle } = require("../agents/mockPromptVisualAnalyzer");
const { validateProductVisualIr, validateStyleIr } = require("../agents/visualIrValidator");
const { contractInstruction, getPromptContract, unwrapContractEnvelope } = require("../agents/promptResponseContracts");
const { buildProductIdentityIr, validateProductIdentityIr } = require("../services/productIdentityIr");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectValidationError(action, message) {
  try {
    action();
  } catch (error) {
    expect(error?.code === "VALIDATION_ERROR", `${message}: expected VALIDATION_ERROR, received ${error?.code}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

const assets = [{ id: "asset_product" }, { id: "asset_style" }];
const identityAssets = [
  { id: "asset_front", view: "front", confidence: 0.99 },
  { id: "asset_detail", view: "detail", confidence: 0.94 }
];
const identityFacts = {
  productName: "Velvet Lip Gloss",
  brand: "FRAME",
  claims: ["High shine finish"],
  sourceAssetIds: identityAssets.map((asset) => asset.id)
};
const evidence = (assetId, region, confidence = 0.96) => [{ assetId, region, confidence }];
const visualAnalysis = {
  referenceAssets: identityAssets.map((asset, index) => ({
    assetId: asset.id,
    role: index === 0 ? "canonical_product_identity" : "product_identity_detail",
    view: asset.view,
    confidence: asset.confidence
  })),
  components: [
    { componentId: "product_body", type: "body", name: "瓶身", parentComponentId: null, geometry: "细长瓶身", material: "玻璃", color: "透明", evidence: evidence("asset_front", [0.25, 0.22, 0.75, 0.92]) },
    { componentId: "cap", type: "closure", name: "瓶盖", parentComponentId: "product_body", geometry: "圆柱形", material: "塑料", color: "黑色", evidence: evidence("asset_front", [0.31, 0.04, 0.69, 0.25]) },
    { componentId: "neck_band", type: "structural_part", name: "棕色颈环", parentComponentId: "product_body", geometry: "窄环形", material: "塑料", color: "棕色", evidence: evidence("asset_detail", [0.2, 0.3, 0.8, 0.4]) },
    { componentId: "hidden_pump", type: "hidden_part", name: "不可见泵体", parentComponentId: "cap", geometry: "未知", material: "未知", color: "未知", occluded: true, evidence: evidence("asset_detail", [0.3, 0.1, 0.7, 0.3], 0.42) }
  ],
  relations: [{ type: "between", subject: "neck_band", objects: ["cap", "product_body"] }],
  textAnchors: [
    { anchorId: "package_text_frame", type: "package_text", textClassification: "brand_name", text: "FRAME", evidence: evidence("asset_front", [0.31, 0.42, 0.66, 0.71], 0.98) },
    { anchorId: "capacity_text", type: "package_text", textClassification: "capacity_text", text: "5 ml", evidence: evidence("asset_detail", [0.4, 0.72, 0.6, 0.8], 0.95) }
  ],
  logoAnchors: [{ anchorId: "frame_logo", type: "logo", textClassification: "brand_name", value: "FRAME monogram", evidence: evidence("asset_front", [0.3, 0.32, 0.7, 0.41], 0.97) }],
  colorRegions: [{ anchorId: "neck_band_color", value: "棕色", evidence: evidence("asset_detail", [0.2, 0.3, 0.8, 0.4]) }],
  materialRegions: [{ anchorId: "bottle_glass", value: "透明玻璃", evidence: evidence("asset_front", [0.25, 0.22, 0.75, 0.92]) }],
  visualObservations: [
    { observationId: "visible_geometry", type: "geometry", value: "瓶身细长", confidence: 0.97 },
    { observationId: "claim_from_image", type: "efficacy_claim", value: "24 hour wear", confidence: 0.99 },
    { observationId: "low_confidence_finish", type: "material", value: "可能为磨砂", confidence: 0.42 },
    { observationId: "occluded_logo", type: "logo", value: "被遮挡的标志", confidence: 0.99, occluded: true }
  ],
  uncertainties: [],
  blockingIssues: []
};
const identity = buildProductIdentityIr({ facts: identityFacts, identityAssets, visualAnalysis });

const adversarialPhysicalTypeClaims = [
  "FDA approved", "fDa ApPrOvEd", "Approved by the FDA",
  "Dermatologist recommended", "Recommended by dermatologists",
  "Eliminates wrinkles", "Wrinkles are visibly eliminated"
];
for (const [index, claim] of adversarialPhysicalTypeClaims.entries()) {
  const observationId = `mislabeled_physical_claim_${index}`;
  const adversarialIdentity = buildProductIdentityIr({
    facts: identityFacts,
    identityAssets,
    visualAnalysis: {
      ...visualAnalysis,
      visualObservations: [...visualAnalysis.visualObservations, { observationId, type: "finish", description: claim, confidence: 0.96 }]
    }
  });
  expect(!adversarialIdentity.visualObservations.some((entry) => entry.observationId === observationId), `Provider-controlled finish type cannot authorize commercial semantics: ${claim}`);
  expect(adversarialIdentity.uncertainties.some((entry) => entry.observationId === observationId && entry.authorization === "none"), `Commercial semantics remain unauthorized uncertainty: ${claim}`);
  expectValidationError(() => validateProductIdentityIr({
    ...identity,
    visualObservations: [...identity.visualObservations, { observationId, type: "finish", description: claim, confidence: 0.96 }]
  }, identityAssets), `Standalone ProductIdentityIR validation rejects mislabeled commercial semantics: ${claim}`);
}

expect(identity.schemaVersion === "product-identity-ir-v2", "Product Identity IR uses the v2 schema");
expect(identity.referenceAssets.filter((entry) => entry.role === "canonical_product_identity").length === 1, "Product Identity IR has exactly one canonical asset");
expect(identity.referenceAssets[0].role === "canonical_product_identity" && identity.referenceAssets[0].order === 0, "Canonical identity asset is first");
expect(identity.components.find((entry) => entry.componentId === "neck_band").parentComponentId === "product_body", "Component parent relationships are retained");
expect(JSON.stringify(identity.relations[0]) === JSON.stringify({ type: "between", subject: "neck_band", objects: ["cap", "product_body"] }), "Component relations are retained exactly");
expect(identity.verifiedFacts.brand === "FRAME" && identity.visualObservations.some((entry) => entry.observationId === "visible_geometry"), "Verified facts remain separate from visual observations");
expect(!identity.visualObservations.some((entry) => entry.observationId === "claim_from_image"), "Image claims never become trusted visual observations");
expect(identity.uncertainties.some((entry) => entry.observationId === "claim_from_image"), "Image claims are downgraded to uncertainty");
expect(identity.uncertainties.some((entry) => entry.observationId === "low_confidence_finish"), "Low-confidence observations are downgraded to uncertainty");
expect(!identity.visualObservations.some((entry) => entry.observationId === "occluded_logo") && identity.uncertainties.some((entry) => entry.observationId === "occluded_logo"), "High-confidence occluded observations are downgraded to uncertainty");
expect(!identity.components.some((entry) => entry.componentId === "hidden_pump") && identity.uncertainties.some((entry) => entry.observationId === "hidden_pump"), "Occluded structure is not invented as identity");
expect(identity.textAnchors.every((anchor) => anchor.source === "image_text" && anchor.authorization === "visual_identity_only"), "Visible package text is explicitly restricted to visual identity use");
expect(identity.textAnchors.some((anchor) => anchor.text === "FRAME") && identity.textAnchors.some((anchor) => anchor.text === "5 ml"), "Ordinary product name and capacity text remain immutable visual identity");
expect(!Object.prototype.hasOwnProperty.call(identity.verifiedFacts, "capacity"), "Observed package capacity is not promoted into verified facts");
expectValidationError(() => validateProductIdentityIr({ ...identity, components: [{ ...identity.components[0], evidence: [] }] }, identityAssets), "Components require evidence");
expectValidationError(() => validateProductIdentityIr({ ...identity, textAnchors: [{ ...identity.textAnchors[0], evidence: evidence("asset_unknown", [0.1, 0.1, 0.2, 0.2]) }] }, identityAssets), "Anchor evidence must cite a known asset");
expectValidationError(() => validateProductIdentityIr({ ...identity, colorRegions: [{ ...identity.colorRegions[0], evidence: evidence("asset_detail", [0.8, 0.2, 0.3, 0.4]) }] }, identityAssets), "Evidence regions must be ordered normalized coordinates");
expectValidationError(() => validateProductIdentityIr({ ...identity, colorRegions: [{ ...identity.colorRegions[0], evidence: evidence("asset_detail", [0.1, 0.2, 0.3, 0.4, 0.5]) }] }, identityAssets), "Evidence regions require exactly four coordinates");
expectValidationError(() => validateProductIdentityIr({ ...identity, referenceAssets: [{ ...identity.referenceAssets[0], role: "product_identity_detail" }, identity.referenceAssets[1]] }, identityAssets), "Exactly one canonical identity asset is required");
const unsafeAnchorIdentity = buildProductIdentityIr({
  facts: identityFacts,
  identityAssets,
  visualAnalysis: {
    ...visualAnalysis,
    textAnchors: [{ anchorId: "certification_from_image", type: "certification_claim", text: "CERTIFIED", evidence: evidence("asset_front", [0.2, 0.2, 0.8, 0.4]) }]
  }
});
expect(!unsafeAnchorIdentity.textAnchors.some((entry) => entry.anchorId === "certification_from_image"), "Claim-like image anchors never become identity constraints");
expect(unsafeAnchorIdentity.uncertainties.some((entry) => entry.observationId === "certification_from_image"), "Claim-like image anchors are downgraded to uncertainty");
expectValidationError(
  () => validateProductIdentityIr({ ...identity, textAnchors: [{ anchorId: "unsafe_claim", type: "sales_claim", text: "BEST SELLER", evidence: evidence("asset_front", [0.2, 0.2, 0.8, 0.4]) }] }, identityAssets),
  "Standalone identity validation rejects claim-like anchors"
);
const untypedPromotionalText = buildProductIdentityIr({
  facts: identityFacts,
  identityAssets,
  visualAnalysis: {
    ...visualAnalysis,
    textAnchors: [...visualAnalysis.textAnchors, {
      anchorId: "untyped_promotional_text", type: "package_text", text: "24 HOUR WHITENING",
      evidence: evidence("asset_front", [0.2, 0.5, 0.8, 0.65], 0.99)
    }]
  }
});
expect(!untypedPromotionalText.textAnchors.some((anchor) => anchor.anchorId === "untyped_promotional_text"), "Untyped promotional image text is not authorized as an identity anchor");
const promotionalTextUncertainty = untypedPromotionalText.uncertainties.find((entry) => entry.observationId === "untyped_promotional_text");
expect(promotionalTextUncertainty?.source === "image_text" && promotionalTextUncertainty?.authorization === "none" && promotionalTextUncertainty?.classification === "uncertainty_only", "Untyped promotional image text is explicitly restricted to uncertainty-only use");
expect(!JSON.stringify(untypedPromotionalText.verifiedFacts).includes("24 HOUR WHITENING"), "Untyped promotional image text remains outside verified facts");
const failClosedVisibleText = buildProductIdentityIr({
  facts: identityFacts,
  identityAssets,
  visualAnalysis: {
    ...visualAnalysis,
    textAnchors: [...visualAnalysis.textAnchors, ...[
      ["buy_one_get_one", "BUY ONE GET ONE FREE"],
      ["percent_off", "50% OFF"],
      ["limited_edition", "LIMITED EDITION"]
    ].map(([anchorId, text]) => ({
      anchorId, type: "package_text", text,
      evidence: evidence("asset_front", [0.2, 0.5, 0.8, 0.65], 0.99)
    }))],
    visualObservations: [...visualAnalysis.visualObservations, {
      observationId: "unclassified_offer_observation", type: "package_decoration", value: "BUY ONE GET ONE FREE", confidence: 0.99
    }]
  }
});
for (const [anchorId, text] of [["buy_one_get_one", "BUY ONE GET ONE FREE"], ["percent_off", "50% OFF"], ["limited_edition", "LIMITED EDITION"]]) {
  expect(!failClosedVisibleText.textAnchors.some((anchor) => anchor.anchorId === anchorId), `${text} is not authorized without an explicit safe identity-text classification`);
  const uncertainty = failClosedVisibleText.uncertainties.find((entry) => entry.observationId === anchorId);
  expect(uncertainty?.source === "image_text" && uncertainty?.authorization === "none" && uncertainty?.classification === "uncertainty_only", `${text} remains unauthorized uncertainty`);
}
expect(!failClosedVisibleText.visualObservations.some((observation) => observation.observationId === "unclassified_offer_observation"), "Unclassified visible offer text cannot remain a trusted visual observation");
expect(failClosedVisibleText.uncertainties.some((entry) => entry.observationId === "unclassified_offer_observation" && entry.source === "image_text" && entry.authorization === "none"), "Unclassified visible offer observations remain unauthorized image-text uncertainty");
expect(failClosedVisibleText.textAnchors.some((anchor) => anchor.text === "FRAME") && failClosedVisibleText.textAnchors.some((anchor) => anchor.text === "5 ml"), "Explicitly classified brand and capacity text remain visual identity");
const valueOnlyVisibleText = buildProductIdentityIr({
  facts: identityFacts,
  identityAssets,
  visualAnalysis: {
    ...visualAnalysis,
    visualObservations: [...visualAnalysis.visualObservations,
      { observationId: "untyped_value_only_text", value: "LIMITED EDITION", confidence: 0.99 },
      { observationId: "classified_brand_observation", type: "package_text", textClassification: "brand_name", value: "FRAME", confidence: 0.99 }
    ]
  }
});
expect(!valueOnlyVisibleText.visualObservations.some((observation) => observation.observationId === "untyped_value_only_text"), "Untyped value-only text cannot remain a trusted visual observation");
expect(valueOnlyVisibleText.uncertainties.some((entry) => entry.observationId === "untyped_value_only_text" && entry.source === "image_text" && entry.authorization === "none"), "Untyped value-only text remains unauthorized uncertainty");
expect(valueOnlyVisibleText.visualObservations.some((observation) => observation.observationId === "classified_brand_observation" && observation.authorization === "visual_identity_only"), "Explicitly safe text-classified observations remain visual identity only");
expect(valueOnlyVisibleText.visualObservations.some((observation) => observation.observationId === "visible_geometry"), "Explicit geometry observations remain trusted non-text observations");
expectValidationError(
  () => validateProductIdentityIr({
    ...identity,
    visualObservations: [...identity.visualObservations, {
      observationId: "standalone_untyped_value_only_text", value: "LIMITED EDITION", confidence: 0.99
    }]
  }, identityAssets),
  "Standalone validation rejects untyped value-only visible text"
);
expectValidationError(
  () => validateProductIdentityIr({
    ...identity,
    textAnchors: [...identity.textAnchors, {
      anchorId: "unclassified_visible_text", type: "package_text", text: "LIMITED EDITION",
      source: "image_text", authorization: "visual_identity_only",
      evidence: evidence("asset_front", [0.2, 0.5, 0.8, 0.65], 0.99)
    }],
    mustPreserve: [...identity.mustPreserve, "unclassified_visible_text"]
  }, identityAssets),
  "Standalone validation rejects visible text without an explicit safe identity-text classification"
);
const mislabeledPromotionalText = buildProductIdentityIr({
  facts: identityFacts,
  identityAssets,
  visualAnalysis: {
    ...visualAnalysis,
    logoAnchors: [...visualAnalysis.logoAnchors, {
      anchorId: "promotional_text_as_logo", type: "logo", value: "24 HOUR WHITENING",
      evidence: evidence("asset_front", [0.2, 0.5, 0.8, 0.65], 0.99)
    }],
    visualObservations: [...visualAnalysis.visualObservations, {
      observationId: "promotional_text_as_observation", type: "package_decoration", value: "24 HOUR WHITENING", confidence: 0.99
    }]
  }
});
expect(!mislabeledPromotionalText.logoAnchors.some((anchor) => anchor.anchorId === "promotional_text_as_logo"), "Promotional image text mislabeled as a logo is not trusted as identity");
expect(!mislabeledPromotionalText.visualObservations.some((observation) => observation.observationId === "promotional_text_as_observation"), "Promotional image text mislabeled as an observation is not trusted");
for (const observationId of ["promotional_text_as_logo", "promotional_text_as_observation"]) {
  const uncertainty = mislabeledPromotionalText.uncertainties.find((entry) => entry.observationId === observationId);
  expect(uncertainty?.source === "image_text" && uncertainty?.authorization === "none" && uncertainty?.classification === "uncertainty_only", "Mislabeled promotional image text remains explicitly unauthorized uncertainty");
}
expectValidationError(
  () => validateProductIdentityIr({
    ...identity,
    logoAnchors: [...identity.logoAnchors, {
      anchorId: "trusted_promotional_logo", type: "logo", value: "24 HOUR WHITENING",
      evidence: evidence("asset_front", [0.2, 0.5, 0.8, 0.65], 0.99)
    }],
    mustPreserve: [...identity.mustPreserve, "trusted_promotional_logo"]
  }, identityAssets),
  "Standalone validation rejects promotional text mislabeled as a logo"
);
expectValidationError(
  () => validateProductIdentityIr({
    ...identity,
    visualObservations: [...identity.visualObservations, {
      observationId: "trusted_promotional_observation", type: "package_decoration", text: "24 HOUR WHITENING", confidence: 0.99
    }]
  }, identityAssets),
  "Standalone validation rejects promotional text mislabeled as a visual observation"
);
expectValidationError(
  () => validateProductIdentityIr({
    ...untypedPromotionalText,
    uncertainties: untypedPromotionalText.uncertainties.map((entry) => entry.observationId === "untyped_promotional_text"
      ? { ...entry, authorization: undefined }
      : entry)
  }, identityAssets),
  "Uncertainty-only image text requires explicit non-authorization"
);
expectValidationError(
  () => validateProductIdentityIr({
    ...identity,
    visualObservations: [...identity.visualObservations, { observationId: "occluded_observation", type: "geometry", value: "不可见", confidence: 0.99, isOccluded: true }]
  }, identityAssets),
  "Standalone validation rejects occluded trusted observations"
);
for (const field of ["type", "name", "geometry", "material", "color"]) {
  expectValidationError(
    () => validateProductIdentityIr({
      ...identity,
      components: identity.components.map((component, index) => index === 0 ? { ...component, [field]: "" } : component)
    }, identityAssets),
    `Components require meaningful ${field}`
  );
}
const rootWithoutParentField = { ...identity.components[0] };
delete rootWithoutParentField.parentComponentId;
expect(validateProductIdentityIr({ ...identity, components: [rootWithoutParentField, ...identity.components.slice(1)] }, identityAssets).components[0].componentId === "product_body", "Root components may omit parentComponentId");
expectValidationError(
  () => validateProductIdentityIr({ ...identity, textAnchors: [{ ...identity.textAnchors[0], text: "" }, ...identity.textAnchors.slice(1)] }, identityAssets),
  "Text anchors require meaningful visible content"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, mustPreserve: identity.mustPreserve.filter((id) => id !== "neck_band") }, identityAssets),
  "mustPreserve covers every immutable component and anchor"
);
expect(identityAssets.every((asset) => identity.mustPreserve.includes(asset.id)), "mustPreserve covers every immutable reference asset");
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: ["asset_front"] }, identityAssets),
  "allowedChanges cannot target an immutable reference asset"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: ["neck_band"] }, identityAssets),
  "allowedChanges cannot target an immutable identity id"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: [{ field: "geometry", value: "round" }] }, identityAssets),
  "allowedChanges cannot target an immutable identity field"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: ["components.neck_band.geometry"] }, identityAssets),
  "allowedChanges cannot hide immutable ids or fields inside a path"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: [{ target: "capacity_text", field: "position" }] }, identityAssets),
  "allowedChanges cannot target immutable anchors through generic target fields"
);
expect(
  validateProductIdentityIr({ ...identity, allowedChanges: ["background.type", "lighting.color", "scene.environment", "layout.readingOrder"] }, identityAssets).allowedChanges.length === 4,
  "allowedChanges permits creative fields outside the identity namespace"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: [{ field: "lighting.color" }] }, identityAssets),
  "allowedChanges rejects object selectors even when they name a creative path"
);
for (const [opaqueAnchorId, editablePath, label] of [
  ["anchor.with.dots", "background.anchor.with.dots", "dotted"],
  ["anchor-with-hyphen", "background.anchor-with-hyphen", "hyphenated"],
  ["550e8400-e29b-41d4-a716-446655440000", "background.550e8400-e29b-41d4-a716-446655440000", "UUID"]
]) {
  expectValidationError(
    () => validateProductIdentityIr({
      ...identity,
      colorRegions: [...identity.colorRegions, {
        anchorId: opaqueAnchorId, value: "金色",
        evidence: evidence("asset_front", [0.2, 0.2, 0.8, 0.4], 0.99)
      }],
      mustPreserve: [...identity.mustPreserve, opaqueAnchorId],
      allowedChanges: [editablePath]
    }, identityAssets),
    `allowedChanges rejects ${label} opaque identity ids without splitting the id`
  );
}
expectValidationError(
  () => validateProductIdentityIr({ ...identity, allowedChanges: ["background.type[anchor]"] }, identityAssets),
  "allowedChanges rejects bracketed selector syntax"
);
const { referenceAssets: omittedRoleDecisions, ...analysisWithoutRoleDecisions } = visualAnalysis;
expectValidationError(
  () => buildProductIdentityIr({ facts: identityFacts, identityAssets, visualAnalysis: analysisWithoutRoleDecisions }),
  "Identity construction requires explicit analyzer role decisions"
);
expectValidationError(
  () => buildProductIdentityIr({
    facts: identityFacts,
    identityAssets,
    visualAnalysis: {
      ...visualAnalysis,
      referenceAssets: visualAnalysis.referenceAssets.map((reference, index) => index === 0 ? { ...reference, confidence: undefined } : reference)
    }
  }),
  "Identity construction never synthesizes canonical confidence"
);
expectValidationError(
  () => buildProductIdentityIr({
    facts: identityFacts,
    identityAssets,
    visualAnalysis: {
      ...visualAnalysis,
      referenceAssets: visualAnalysis.referenceAssets.map((reference, index) => index === 0 ? { ...reference, view: "" } : reference)
    }
  }),
  "Identity construction never synthesizes an analyzer asset view"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, components: [...identity.components, { ...identity.components[0] }] }, identityAssets),
  "Immutable component ids are unique"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, logoAnchors: [{ ...identity.logoAnchors[0], anchorId: identity.textAnchors[0].anchorId }] }, identityAssets),
  "Immutable anchor ids are unique across anchor types"
);
expectValidationError(
  () => validateProductIdentityIr({ ...identity, logoAnchors: [{ ...identity.logoAnchors[0], anchorId: identity.components[0].componentId }] }, identityAssets),
  "Immutable ids are unique across components and anchors"
);
for (const hiddenTarget of [
  { target: { componentId: "neck_band" }, field: "lighting.color" },
  { component: "neck_band", field: "lighting.color" },
  { targetId: ["neck_band"], field: "lighting.color" },
  { field: "lighting.color", value: { targetId: ["neck_band"] } },
  { field: "lighting.color", value: { field: "geometry" } }
]) {
  expectValidationError(
    () => validateProductIdentityIr({ ...identity, allowedChanges: [hiddenTarget] }, identityAssets),
    "allowedChanges cannot hide immutable ids in nested target forms"
  );
}
const multiShadeIdentity = buildProductIdentityIr({
  facts: identityFacts,
  identityAssets,
  visualAnalysis: { ...visualAnalysis, productCount: 3 }
});
expect(multiShadeIdentity.referenceAssets.length === identityAssets.length,
  "Multiple observed color variants remain eligible for identity construction");
expectValidationError(
  () => buildProductIdentityIr({
    facts: identityFacts,
    identityAssets,
    visualAnalysis: {
      ...visualAnalysis,
      referenceAssets: identityAssets.map((asset) => ({ assetId: asset.id, role: "product_identity_detail", view: asset.view, confidence: asset.confidence }))
    }
  }),
  "Analyzer output without one resolved canonical role is blocked"
);
const clonedIdentity = validateProductIdentityIr(identity, identityAssets);
clonedIdentity.components[0].name = "mutated";
expect(identity.components[0].name !== "mutated", "Identity validation returns a deep clone");
for (const issue of ["different_products", "key_region_occluded", "asset_role_ambiguous"]) {
  expectValidationError(
    () => buildProductIdentityIr({ facts: identityFacts, identityAssets, visualAnalysis: { ...visualAnalysis, blockingIssues: [{ type: issue }] } }),
    `${issue} blocks identity construction`
  );
}
const product = {
  productCount: 1,
  geometry: { containerShape: "波浪形瓶身", capShape: "圆柱形瓶盖", proportions: "高挑紧凑" },
  materials: ["透明玻璃"],
  colors: [{ role: "液体", value: "rose pink", confidence: 0.92 }],
  identityAnchors: [{
    type: "package_text", value: "FRAME", assetId: "asset_product",
    evidenceRegion: [0.31, 0.42, 0.66, 0.71], confidence: 0.98
  }],
  uncertainties: []
};
const style = {
  sourceType: "image_reference",
  composition: { layoutFamily: "紧凑非对称主视觉", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
  lighting: { key: "左上方大面积柔光", contrast: "medium", shadow: "柔和落地阴影" },
  palette: { dominant: ["暖桃色", "奶油色"], accent: ["玫瑰粉"], relationship: "暖色相邻" },
  materials: ["半透明亚克力"],
  typography: { hierarchy: "单行标题", character: "现代无衬线" },
  graphicMotifs: ["柔和弧形高光"],
  sourceAssetIds: ["asset_style"],
  excludedIdentity: ["参考产品", "参考标志", "参考包装文字"]
};

expect(validateProductVisualIr(product, assets).identityAnchors[0].value === "FRAME", "Valid Product Visual IR passes");
expect(validateStyleIr(style, assets).sourceType === "image_reference", "Valid image Style IR passes");
for (const { field, expected, mutate } of [
  { field: "styleIr.composition.visualDensity", expected: ["low", "medium", "high"], mutate: (value) => ({ ...value, composition: { ...value.composition, visualDensity: "medium-low" } }) },
  { field: "styleIr.composition.negativeSpace", expected: ["top_left", "top_right", "top_center", "bottom_center", "bottom_left", "bottom_right", "side_panel"], mutate: (value) => ({ ...value, composition: { ...value.composition, negativeSpace: "upper_left" } }) },
  { field: "styleIr.camera.viewAngle", expected: ["front", "front_three_quarter", "side", "top_down", "low_angle", "eye_level", "multiple"], mutate: (value) => ({ ...value, camera: { ...value.camera, viewAngle: "slightly_above" } }) },
  { field: "styleIr.lighting.contrast", expected: ["low", "medium", "high"], mutate: (value) => ({ ...value, lighting: { ...value.lighting, contrast: "medium-low" } }) }
]) {
  const error = expectValidationError(() => validateStyleIr(mutate(style), assets), `${field} rejects unmapped controlled values`);
  const issue = error.details?.issues?.find((entry) => entry.field === field);
  expect(error.details?.repairable === true, `${field} enum failure is repairable`);
  expect(issue?.issueType === "enum" && issue.actual && JSON.stringify(issue.expected) === JSON.stringify(expected), `${field} returns a structured enum issue`);
}
for (const { field, actual, mutate } of [
  { field: "styleIr.composition.visualDensity", actual: " medium", mutate: (value) => ({ ...value, composition: { ...value.composition, visualDensity: " medium" } }) },
  { field: "styleIr.composition.negativeSpace", actual: "top_left ", mutate: (value) => ({ ...value, composition: { ...value.composition, negativeSpace: "top_left " } }) },
  { field: "styleIr.camera.viewAngle", actual: "\tfront_three_quarter", mutate: (value) => ({ ...value, camera: { ...value.camera, viewAngle: "\tfront_three_quarter" } }) },
  { field: "styleIr.lighting.contrast", actual: "medium\n", mutate: (value) => ({ ...value, lighting: { ...value.lighting, contrast: "medium\n" } }) }
]) {
  const error = expectValidationError(() => validateStyleIr(mutate(style), assets), `${field} rejects an allowed token wrapped in whitespace`);
  const issue = error.details?.issues?.find((entry) => entry.field === field);
  expect(error.details?.repairable === true, `${field} whitespace enum failure is repairable`);
  expect(issue?.issueType === "enum" && issue.actual === actual, `${field} enum issue preserves the raw whitespace token`);
}
const emptyControlledError = expectValidationError(
  () => validateStyleIr({ ...style, composition: { ...style.composition, visualDensity: "   " } }, assets),
  "Empty controlled token keeps text validation semantics"
);
expect(emptyControlledError.message === "styleIr.composition.visualDensity must be a non-empty string" && emptyControlledError.details?.repairable !== true, "Empty controlled token remains a text error");
const nonStringControlledError = expectValidationError(
  () => validateStyleIr({ ...style, lighting: { ...style.lighting, contrast: null } }, assets),
  "Non-string controlled token keeps text validation semantics"
);
expect(nonStringControlledError.message === "styleIr.lighting.contrast must be a non-empty string" && nonStringControlledError.details?.repairable !== true, "Non-string controlled token remains a text error");
const schemaError = expectValidationError(() => {
  const { geometry, ...missingGeometry } = product;
  validateProductVisualIr({ ...missingGeometry, shape: "round" }, assets);
}, "Product schema differences are rejected");
expect(schemaError.details.issues.some((issue) => issue.issueType === "missing" && issue.field === "productVisualIr.geometry"), "Missing schema fields are structured");
expect(schemaError.details.issues.some((issue) => issue.issueType === "unknown" && issue.field === "productVisualIr.shape"), "Unknown schema fields are structured");
expectValidationError(() => validateProductVisualIr({ ...product, colors: [{ ...product.colors[0], confidence: 1.1 }] }, assets), "Out-of-range confidence is rejected");
const multilingualProduct = validateProductVisualIr({
  ...product,
  geometry: {
    containerShape: "slim cylindrical eyeliner body",
    capShape: "tapered black cap",
    proportions: "long and compact"
  },
  materials: ["plastic and metallic finish"],
  colors: [{ role: "body color", value: "Rose Gold", confidence: 0.9 }],
  uncertainties: ["包装上可见 WATERPROOF、HIGH PIGMENT，但未作为已验证卖点"]
}, assets);
expect(multilingualProduct.uncertainties[0].includes("WATERPROOF"),
  "Product Visual IR accepts English and mixed-language observation descriptions without weakening schema validation");
const multilingualStyle = validateStyleIr({
  ...style,
  composition: { ...style.composition, layoutFamily: "clean editorial grid" },
  camera: { ...style.camera, lensCharacter: "commercial macro lens" },
  lighting: { ...style.lighting, key: "soft upper-left key light", shadow: "soft contact shadow" },
  palette: { dominant: ["soft white"], accent: ["rose pink"], relationship: "warm analogous palette" },
  materials: ["translucent acrylic"],
  typography: { hierarchy: "single-line headline", character: "modern sans serif" },
  graphicMotifs: ["Y2K chrome line"],
  excludedIdentity: ["reference product Logo and package"]
}, assets);
expect(multilingualStyle.graphicMotifs[0] === "Y2K chrome line",
  "Image-reference Style IR accepts English observation descriptions while retaining controlled-enum gates");
expect(
  validateStyleIr({
    ...style,
    sourceType: "user_text",
    sourceAssetIds: [],
    composition: { ...style.composition, layoutFamily: "clean premium beauty" }
  }, assets).composition.layoutFamily === "clean premium beauty",
  "English manual style direction is preserved"
);
expect(
  validateProductVisualIr({ ...product, colors: [{ role: "主色", value: "Rose Gold", confidence: 0.9 }] }, assets).colors[0].value === "Rose Gold",
  "Observed product color originals may remain unchanged"
);
expectValidationError(() => validateProductVisualIr({ ...product, identityAnchors: [{ ...product.identityAnchors[0], assetId: "asset_unknown" }] }, assets), "Unknown evidence asset is rejected");
const { excludedIdentity, ...missingExcludedIdentity } = style;
expectValidationError(() => validateStyleIr(missingExcludedIdentity, assets), "Missing excluded identity list is rejected");
expectValidationError(() => validateStyleIr({ ...style, identityAnchors: [] }, assets), "Style identity anchors are rejected");
expectValidationError(() => validateStyleIr({ ...style, sourceType: "user_text", sourceAssetIds: ["asset_style"] }, assets), "Text style cannot claim image evidence");
expect(validateStyleIr({ ...style, sourceType: "user_text", sourceAssetIds: [] }, assets).sourceAssetIds.length === 0, "Text Style IR passes without image evidence");
expect(getPromptContract("product_visual_ir").version === "product_visual_ir.v1", "Product contract is versioned");
expect(getPromptContract("product_identity_analysis").version === "product_identity_analysis.v1", "Identity analysis contract is versioned separately from legacy Product IR");
expect(contractInstruction("product_visual_ir").includes("identityAnchors"), "Contract instruction names exact fields");
expect(unwrapContractEnvelope("product_visual_ir", { productVisualIr: product }).productCount === 1, "Known Product IR envelope is normalized");
expect(unwrapContractEnvelope("product_visual_ir", { result: product }).result === product, "Unknown envelopes remain visible to validation");

async function main() {
  const productResult = await analyzeProduct({ assets: [{ id: "asset_product" }] });
  const styleResult = await analyzeStyle({ assets: [{ id: "asset_style" }] });
  expect(validateProductVisualIr(productResult.data, assets).productCount === 1, "Mock Product Visual IR validates");
  expect(validateStyleIr(styleResult.data, assets).sourceAssetIds[0] === "asset_style", "Mock Style IR validates");
  console.log(JSON.stringify({ ok: true, cases: 119 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
