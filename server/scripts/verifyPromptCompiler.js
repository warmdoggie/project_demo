const { buildFactRegistry } = require("../services/promptFactRegistry");
const { getSlotSkill, TEMU_SKILL_CATALOG_VERSION } = require("../services/temuSlotSkills");
const { SLOT_CATALOG } = require("../services/temuSlotCatalog");
const { compilePromptItem } = require("../services/promptCompiler");
const {
  fingerprintPromptInput,
  PROMPT_COMPILER_VERSION,
  PROMPT_VERSION_BUNDLE
} = require("../services/promptExecutionPackage");
const {
  COMMON_PRODUCT_IDENTITY_LOCKS,
  NEGATIVE_TEXT_BY_CODE,
  PRODUCT_RETOUCH_TASK_TYPES
} = require("../services/productRetouchPolicy");
const { resolvePromptStrategy } = require("../services/promptStrategyRegistry");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function creativeIr() {
  return {
    slotId: "hero",
    objective: "突出商品主体",
    creativeDirection: "clean premium beauty",
    composition: { layoutType: "single_focus", productAnchor: "center", productScalePercent: 62, productRotationDegrees: 0, productCount: 1, negativeSpaceZone: "top_left", depthLayers: ["foreground_product", "background_graphics"] },
    camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
    lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
    background: { type: "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
    copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] },
    strategyId: "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
    productPresentation: { grouping: "compact", occlusion: "none", contactSurface: "acrylic pedestal" },
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["soft curved highlight"] },
    referenceControl: { productIdentityAssetIds: ["asset_standard_001"], styleAssetIds: ["asset_style_002"] },
    props: [{ type: "surface", name: "soft acrylic pedestal", position: "bottom_center" }]
  };
}

const productVisualFixture = {
  productCount: 1,
  geometry: { containerShape: "wave bottle", capShape: "cylinder", proportions: "tall compact" },
  materials: ["clear glass"],
  colors: [{ role: "liquid", value: "rose pink", confidence: 0.92 }],
  identityAnchors: [], uncertainties: []
};

const styleFixture = {
  sourceType: "image_reference",
  composition: { layoutFamily: "compact asymmetric hero", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
  lighting: { key: "large soft source upper left", contrast: "medium-low", shadow: "soft grounded" },
  palette: { dominant: ["warm peach", "cream"], accent: ["rose pink"], relationship: "analogous warm" },
  materials: ["translucent acrylic"], typography: { hierarchy: "single headline", character: "modern sans serif" },
  graphicMotifs: ["soft curved highlight"], sourceAssetIds: ["asset_style_002"],
  excludedIdentity: ["reference product", "reference logo", "reference package text"]
};

function fixture() {
  const facts = {
    productName: "Velvet Lip Gloss",
    brand: "FRAME",
    packageText: ["VELVET GLOSS", "03"],
    lockedText: ["FRAME", "VELVET GLOSS", "03"],
    claims: ["Natural-looking shine"],
    sourceAssetIds: ["asset_standard_001"],
    skus: [{ id: "03", label: "03 Rose", color: "rose", specification: "5 ml" }]
  };
  return {
    slotInstanceId: "suite_slot_01",
    slotIndex: 1,
    facts,
    registry: buildFactRegistry(facts),
    skill: getSlotSkill("hero"),
    constraints: {
      platform: "TEMU", category: "cosmetics", generationProvider: "apimart-gemini", visualStyle: "clean premium beauty",
      approvedCopy: {}, claimRegistry: [], productVisualIr: productVisualFixture, styleIr: styleFixture,
      userDirection: "封面要有高级感，但不要与使用场景图重复"
    },
    creativeIr: creativeIr(),
    assets: [
      { assetId: "asset_style_002", role: "style_reference", order: 1, fileName: "private-style.png" },
      { assetId: "asset_standard_001", role: "product_identity", order: 0, fileName: "private-product.png" }
    ],
    versions: { skillCatalog: TEMU_SKILL_CATALOG_VERSION, policy: "temu-policy-v1" }
  };
}

function count(source, value) {
  return source.split(value).length - 1;
}

async function main() {
  const expectedIdentityLocks = ["shape", "structure", "proportions", "color", "material", "logo", "packaging_text", "sku"];
  expect(
    Object.isFrozen(COMMON_PRODUCT_IDENTITY_LOCKS) && COMMON_PRODUCT_IDENTITY_LOCKS?.join(",") === expectedIdentityLocks.join(","),
    "Product identity locks must be exported once without composition locks"
  );
  expect(
    Object.isFrozen(NEGATIVE_TEXT_BY_CODE) && [
      "additional_product", "unregistered_accessory", "altered_packaging", "unregistered_claim", "incorrect_logo", "incorrect_packaging_text",
      "altered_logo", "altered_packaging_text", "incorrect_sku"
    ].every((code) => typeof NEGATIVE_TEXT_BY_CODE?.[code] === "string" && /[\u4e00-\u9fff]/.test(NEGATIVE_TEXT_BY_CODE[code])),
    "Shared negative codes must resolve to Chinese instructions"
  );
  const catalogIds = SLOT_CATALOG.map((slot) => slot.id);
  expect(
    catalogIds.join(",") === "hero,usage_scene,multi_angle,ambient_scene,model,core_selling_point,product_detail,comparison,dimensions,specification_table,accessories,craft,sku_series,ingredients,usage_advice,after_sales,purchase_guide",
    "TEMU slot catalog must retain its existing 17 slots"
  );
  expect(
    PRODUCT_RETOUCH_TASK_TYPES.every((taskType) => !catalogIds.includes(taskType)),
    "Product retouch task types must not enter the TEMU slot catalog"
  );

  const base = fixture();
  const first = compilePromptItem(base);
  const reordered = compilePromptItem({
    versions: { policy: "temu-policy-v1", skillCatalog: TEMU_SKILL_CATALOG_VERSION },
    assets: [...base.assets].reverse().map((item) => ({ fileName: item.fileName, order: item.order, role: item.role, assetId: item.assetId })),
    creativeIr: JSON.parse(JSON.stringify(base.creativeIr)),
    constraints: { ...base.constraints },
    skill: base.skill,
    registry: base.registry,
    facts: { ...base.facts }
  });

  expect(first.renderedPromptText === reordered.renderedPromptText, "Input object order must not change compilation");
  expect(first.renderedPromptText.indexOf("【任务与平台】") < first.renderedPromptText.indexOf("【产品事实】"), "Section order must be fixed");
  expect(first.renderedPromptText.indexOf("【产品事实】") < first.renderedPromptText.indexOf("【构图、位置关系与视觉动线】"), "Facts must precede creative direction");
  expect(count(first.renderedPromptText, "FRAME") === 1, "Locked facts must appear exactly once");
  expect(count(first.renderedPromptText, "VELVET GLOSS") === 1, "Package text must appear exactly once");
  expect(!first.renderedPromptText.includes("asset_standard_001"), "Asset IDs must never enter prompt text");
  expect(!first.renderedPromptText.includes("private-product.png"), "Asset filenames must never enter prompt text");
  expect(first.assetManifest[0].role === "product_identity" && first.assetManifest[0].order === 0, "Manifest order must be deterministic");
  expect(first.assetManifest[1].role === "style_reference", "Style references must follow product identity assets");
  expect(first.inputFingerprint === compilePromptItem(base).inputFingerprint, "Same input must have the same fingerprint");
  expect(/^[a-f0-9]{64}$/.test(first.inputFingerprint), "Fingerprint must be lowercase SHA-256");
  expect(fingerprintPromptInput({ b: 2, a: 1 }) === fingerprintPromptInput({ a: 1, b: 2 }), "Stable serialization must ignore object key order");
  expect(first.versions.compilerVersion === PROMPT_COMPILER_VERSION, "Compiler version must be included");
  expect(first.versions.skillCatalogVersion === TEMU_SKILL_CATALOG_VERSION, "Skill version must be included");
  expect(first.versions.plannerTemplateVersion && first.versions.constraintSchemaVersion && first.versions.creativeSchemaVersion, "Complete schema provenance must be included");
  expect(first.versions.providerAdapterVersion === "apimart-gemini-v1" && first.versions.policyPackVersion === "temu-us-policy-2026-07", "Execution adapter and policy versions must be exact");
  expect(PROMPT_VERSION_BUNDLE.productRetouchPolicyVersion === "product-retouch-policy-v1", "Prompt version bundle must identify the shared product retouch policy");
  expect(first.versions.productRetouchPolicyVersion === "product-retouch-policy-v1", "Execution package must carry the shared product retouch policy version");
  expect(first.negativeInstructions.some((item) => item.code === "incorrect_logo"), "Skill negative codes must compile");
  expect(first.negativeInstructions.every((item) => item.code && item.text), "Negative instructions must be structured");
  expect(first.slotInstanceId === "suite_slot_01" && first.slotIndex === 1, "Execution package must retain the slot instance identity");
  expect(first.slotType === "hero", "Execution package must retain the current slot type");
  expect(first.negativeInstructions.some((item) => item.code === "NO_SUITE_CONTACT_SHEET"), "Every slot must reject whole-suite contact sheets");
  expect(first.negativeInstructions.find((item) => item.code === "NO_SUITE_CONTACT_SHEET").text.includes("当前图位"), "Guard must be scoped to the current slot");
  expect(!first.negativeInstructions.find((item) => item.code === "NO_SUITE_CONTACT_SHEET").text.includes("禁止拼接"), "Guard must not forbid intentional multi-panel composition");
  expect(first.negativeInstructions.find((item) => item.code === "NO_SUITE_CONTACT_SHEET").text.includes("多色上脸"), "Guard must preserve intentional color comparisons");
  expect(first.renderedPromptText.includes("只完成当前图位"), "Rendered prompt must state the single-slot boundary");
  expect(first.creativePlan.slotId === "hero", "Planner Creative IR must be retained in the package");
  expect(first.renderedPromptText.includes("商品主体占画面约 62%"), "Allowed composition fields must compile deterministically");
  expect(!first.renderedPromptText.includes("Natural-looking shine"), "Unapproved claims must not be injected as advertising copy");
  for (const title of ["定位与销售目的", "产品保真要求", "主体、人物、动作与场景", "构图、位置关系与视觉动线", "镜头、景别、角度与景深", "光线、背景、配色与材质", "英文广告文案与排版", "本图专属禁止事项", "全套统一视觉规则"]) {
    expect(first.renderedPromptText.includes(`【${title}】`), `Art-facing prompt must include ${title}`);
  }
  expect(first.renderedPromptText.includes("突出商品主体"), "Planner objective must enter the art-facing brief");
  expect(first.renderedPromptText.includes("产品形状、结构、比例、颜色、材质、Logo、包装文字和 SKU 必须保持"), "Product fidelity text must render every shared identity lock");
  expect(first.renderedPromptText.includes("产品自带 Logo 和包装文字必须保留"), "Product-owned logo and packaging text must be explicitly preserved");
  expect(!/删除(?:产品自带)?\s*(?:Logo|包装文字)|(?:Logo|包装文字).*删除/.test(first.renderedPromptText), "Product fidelity text must not permit deleting product-owned logo or packaging text");
  expect(first.renderedPromptText.includes("clean premium beauty"), "Planner creative direction must enter the art-facing brief");
  expect(first.renderedPromptText.includes("封面要有高级感"), "User direction must enter the final image prompt");
  expect(!first.renderedPromptText.includes("single_focus"), "Raw layout keys must not enter the art-facing prompt");
  expect(!first.renderedPromptText.includes("front_three_quarter"), "Raw camera keys must not enter the art-facing prompt");

  const dimensionFacts = { ...base.facts, dimensions: "120 × 20 × 20 mm" };
  const deterministic = compilePromptItem({
    ...base,
    facts: dimensionFacts,
    registry: buildFactRegistry(dimensionFacts),
    skill: getSlotSkill("dimensions"),
    creativeIr: null
  });
  expect(deterministic.creativePlan === null, "Deterministic slots must compile without Creative IR");
  expect(deterministic.renderedPromptText.includes("120 × 20 × 20 mm"), "Deterministic slots must inject required facts");
  expect(deterministic.slotId === "dimensions", "Execution package must identify its slot");

  const strategy = resolvePromptStrategy({ platform: "TEMU", slotId: "hero", category: "cosmetics", generationProvider: "apimart-gemini" });
  expect(strategy.strategyId === "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1", "Specialized strategy resolves deterministically");
  const approvedIr = {
    ...creativeIr(),
    copy: { approvedCopyId: "copy_001", zone: "top_left", alignment: "left", factRefs: [], claimRefs: ["claim_001"] }
  };
  const approved = compilePromptItem({
    ...base,
    creativeIr: approvedIr,
    constraints: {
      ...base.constraints,
      approvedCopy: { copy_001: "GLASS-LIKE SHINE" },
      claimRegistry: [
        { claimId: "claim_001", value: "high shine finish", status: "approved", source: "user_verified" },
        { claimId: "claim_pending", value: "clinically proven", status: "pending", source: "user_submitted" }
      ]
    }
  });
  expect(approved.renderedPromptText.includes("GLASS-LIKE SHINE"), "Approved copy reaches the rendered prompt");
  expect(approved.renderedPromptText.includes("warm peach"), "Style palette reaches the rendered prompt");
  expect(approved.renderedPromptText.includes("产品身份参考图"), "Product identity reference is explicit");
  expect(approved.renderedPromptText.includes("风格参考"), "Style reference is explicit and separate");
  expect(approved.renderedPromptText.includes("high shine finish"), "Referenced verified claim reaches the approved selling-point section");
  expect(!approved.renderedPromptText.includes("clinically proven"), "Unapproved claims never reach the rendered prompt");
  const groupedClaims = compilePromptItem({
    ...base,
    facts: {
      ...base.facts,
      claims: [],
      skuFacts: [
        { skuId: "sku_03", skuCode: "03", label: "Rose", facts: { claims: ["Rose shine"] } },
        { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { claims: ["Coral shine"] } }
      ]
    },
    registry: buildFactRegistry({
      ...base.facts,
      claims: [],
      skuFacts: [
        { skuId: "sku_03", skuCode: "03", label: "Rose", facts: { claims: ["Rose shine"] } },
        { skuId: "sku_04", skuCode: "04", label: "Coral", facts: { claims: ["Coral shine"] } }
      ]
    }),
    skill: getSlotSkill("core_selling_point"),
    creativeIr: {
      ...creativeIr(),
      slotId: "core_selling_point",
      copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] }
    },
    constraints: {
      ...base.constraints,
      claimRegistry: [
        { claimId: "claim_rose", value: "SKU 03 | Rose · claims: Rose shine", status: "verified", source: "user_verified", copyCandidates: [] },
        { claimId: "claim_coral", value: "SKU 04 | Coral · claims: Coral shine", status: "verified", source: "user_verified", copyCandidates: [] }
      ]
    }
  });
  expect(groupedClaims.renderedPromptText.includes("SKU 03 | Rose · claims: Rose shine"), "A verified SKU claim reaches a restricted selling-point prompt with its identity");
  expect(groupedClaims.renderedPromptText.includes("SKU 04 | Coral · claims: Coral shine"), "Every verified grouped claim reaches the restricted selling-point prompt");
  const changedStyle = compilePromptItem({ ...base, constraints: { ...base.constraints, styleIr: { ...styleFixture, graphicMotifs: ["sharp diagonal highlight"] } } });
  expect(changedStyle.inputFingerprint !== first.inputFingerprint, "Style IR changes the execution fingerprint");

  console.log(JSON.stringify({ ok: true }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
