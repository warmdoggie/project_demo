const { buildFactRegistry } = require("../services/promptFactRegistry");
const { getSlotSkill, TEMU_SKILL_CATALOG_VERSION } = require("../services/temuSlotSkills");
const { compilePromptItem } = require("../services/promptCompiler");
const { fingerprintPromptInput, PROMPT_COMPILER_VERSION } = require("../services/promptExecutionPackage");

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
    copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [] },
    props: [{ type: "surface", name: "soft acrylic pedestal", position: "bottom_center" }]
  };
}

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
    facts,
    registry: buildFactRegistry(facts),
    skill: getSlotSkill("hero"),
    constraints: { platform: "TEMU", visualStyle: "clean premium beauty", approvedCopy: {} },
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
  const base = fixture();
  const first = compilePromptItem(base);
  const reordered = compilePromptItem({
    versions: { policy: "temu-policy-v1", skillCatalog: TEMU_SKILL_CATALOG_VERSION },
    assets: [...base.assets].reverse().map((item) => ({ fileName: item.fileName, order: item.order, role: item.role, assetId: item.assetId })),
    creativeIr: JSON.parse(JSON.stringify(base.creativeIr)),
    constraints: { approvedCopy: {}, visualStyle: "clean premium beauty", platform: "TEMU" },
    skill: base.skill,
    registry: base.registry,
    facts: { ...base.facts }
  });

  expect(first.renderedPromptText === reordered.renderedPromptText, "Input object order must not change compilation");
  expect(first.renderedPromptText.indexOf("【任务与平台】") < first.renderedPromptText.indexOf("【产品事实】"), "Section order must be fixed");
  expect(first.renderedPromptText.indexOf("【产品事实】") < first.renderedPromptText.indexOf("【构图与镜头】"), "Facts must precede creative direction");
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
  expect(first.negativeInstructions.some((item) => item.code === "incorrect_logo"), "Skill negative codes must compile");
  expect(first.negativeInstructions.every((item) => item.code && item.text), "Negative instructions must be structured");
  expect(first.creativePlan.slotId === "hero", "Planner Creative IR must be retained in the package");
  expect(first.renderedPromptText.includes("商品主体占画面约 62%"), "Allowed composition fields must compile deterministically");
  expect(!first.renderedPromptText.includes("Natural-looking shine"), "Unapproved claims must not be injected as advertising copy");
  expect(!first.renderedPromptText.includes("突出商品主体"), "Planner free-text objective must not enter the final image prompt");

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

  console.log(JSON.stringify({ ok: true, cases: 22 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
