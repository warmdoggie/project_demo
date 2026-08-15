const fixtures = require("../fixtures/prompt-golden-set.json");
const mockVisualAnalyzer = require("../agents/mockPromptVisualAnalyzer");
const mockPromptAgent = require("../agents/mockTemuPromptAgent");
const { validateCreativeIr } = require("../agents/creativeIrValidator");
const { validateProductVisualIr, validateStyleIr } = require("../agents/visualIrValidator");
const { buildFactRegistry } = require("../services/promptFactRegistry");
const { approvedCopyMap, approvedCopyMeaningMap } = require("../services/promptClaimRegistry");
const { compilePromptItem } = require("../services/promptCompiler");
const { buildAssetManifest } = require("../services/promptExecutionPackage");
const { resolvePromptStrategy } = require("../services/promptStrategyRegistry");
const { getSlotSkill } = require("../services/temuSlotSkills");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function count(source, value) {
  return source.split(value).length - 1;
}

async function compileFixture(fixture) {
  const productAsset = { id: fixture.facts.sourceAssetIds[0], role: "product_identity" };
  const styleAsset = { id: `asset_style_${fixture.id}`, role: "style_reference" };
  const [productResult, styleResult] = await Promise.all([
    mockVisualAnalyzer.analyzeProduct({ assets: [productAsset] }),
    mockVisualAnalyzer.analyzeStyle({ assets: [styleAsset] })
  ]);
  const productVisualIr = validateProductVisualIr(productResult.data, [productAsset]);
  const styleIr = validateStyleIr(styleResult.data, [styleAsset]);
  const registry = buildFactRegistry(fixture.facts);
  const claimRegistry = fixture.claimRegistry.map((claim) => claim.status === "approved" && !claim.copyCandidates
    ? {
      ...claim,
      copyCandidates: Object.entries(fixture.approvedCopy).map(([copyId, text]) => ({ copyId, text, status: "approved" }))
    }
    : claim);
  const approvedCopy = approvedCopyMap(claimRegistry);
  const approvedCopyMeanings = approvedCopyMeaningMap(claimRegistry);
  const skill = getSlotSkill(fixture.slotId);
  const strategy = resolvePromptStrategy({
    platform: "TEMU",
    slotId: fixture.slotId,
    category: fixture.category,
    generationProvider: "apimart-gemini"
  });
  const assetManifestInput = [
    { assetId: productAsset.id, role: "product_identity", order: 0 },
    { assetId: styleAsset.id, role: "style_reference", order: 1 }
  ];
  let creativeIr = null;
  if (skill.executorType !== "deterministic") {
    const planned = await mockPromptAgent.planSlots({
      facts: fixture.facts,
      factRegistry: registry,
      slots: [{ id: fixture.slotId, title: fixture.id, description: fixture.id }],
      standardAssets: [productAsset],
      styleReferenceAssets: [styleAsset],
      platform: "TEMU",
      category: fixture.category,
      generationProvider: "apimart-gemini",
      productVisualIr,
      styleIr,
      claimRegistry,
      approvedCopy
    });
    creativeIr = validateCreativeIr(planned.items, [{ id: fixture.slotId }], registry, {
      approvedCopy,
      claimRegistry,
      assetManifest: buildAssetManifest(assetManifestInput),
      strategies: { [fixture.slotId]: strategy }
    })[0];
  }
  const input = {
    facts: fixture.facts,
    registry,
    skill,
    constraints: {
      platform: "TEMU",
      category: fixture.category,
      generationProvider: "apimart-gemini",
      visualStyle: fixture.visualStyle,
      approvedCopy,
      approvedCopyMeanings,
      claimRegistry,
      productVisualIr,
      styleIr
    },
    creativeIr,
    assets: assetManifestInput
  };
  return { first: compilePromptItem(input), second: compilePromptItem(input), approvedCopyMeanings };
}

async function main() {
  expect(Array.isArray(fixtures) && fixtures.length === 6, "Golden Set must contain exactly six Phase 1 fixtures");
  let requiredFactChecks = 0;
  let requiredFactPasses = 0;
  let forbiddenChecks = 0;
  let unauthorizedClaims = 0;
  let deterministicMatches = 0;

  for (const fixture of fixtures) {
    const { first, second, approvedCopyMeanings } = await compileFixture(fixture);
    for (const fact of fixture.requiredFacts) {
      requiredFactChecks += 1;
      if (count(first.renderedPromptText, fact) === 1) requiredFactPasses += 1;
      else throw new Error(`${fixture.id}: required fact must appear exactly once: ${fact}`);
    }
    for (const forbidden of fixture.forbiddenText) {
      forbiddenChecks += 1;
      if (first.renderedPromptText.includes(forbidden)) unauthorizedClaims += 1;
    }
    if (fixture.expectedApprovedCopy) {
      expect(first.englishAdCopy === fixture.expectedApprovedCopy, `${fixture.id}: approved copy must remain separate from the Chinese review prompt`);
      expect(!first.renderedPromptText.includes(fixture.expectedApprovedCopy), `${fixture.id}: approved copy must not leak into the Chinese review prompt`);
      expect(first.englishAdCopyChineseMeaning === approvedCopyMeanings.copy_dewy, `${fixture.id}: approved copy must retain its review meaning`);
    }
    expect(first.assetManifest.map((asset) => asset.role).join(",") === fixture.expectedAssetRoles.join(","), `${fixture.id}: asset roles must remain distinct and ordered`);
    expect(/^[a-f0-9]{64}$/.test(first.inputFingerprint), `${fixture.id}: fingerprint must be SHA-256`);
    if (JSON.stringify(first) === JSON.stringify(second)) deterministicMatches += 1;
    else throw new Error(`${fixture.id}: deterministic recompilation changed bytes`);
  }

  expect(unauthorizedClaims === 0, "Golden Set contains unauthorized claim text");
  const checks = {
    factCoverage: requiredFactPasses / requiredFactChecks,
    unauthorizedClaimRate: forbiddenChecks ? unauthorizedClaims / forbiddenChecks : 0,
    deterministicRecompileRate: deterministicMatches / fixtures.length
  };
  console.log(JSON.stringify({ ok: true, fixtures: fixtures.length, checks }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
