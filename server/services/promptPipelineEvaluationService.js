const crypto = require("node:crypto");
const fs = require("node:fs");
const { buildFactRegistry } = require("./promptFactRegistry");
const { getSlotSkill } = require("./temuSlotSkills");
const { getPromptPipeline } = require("./promptPipelineRegistry");
const { compileGptImageRequest } = require("../providers/gptImageRequestCompiler");
const { compileNanoBananaRequest } = require("../providers/nanoBananaRequestCompiler");
const { validateFinalGenerationRequest } = require("./finalGenerationRequestQualityGate");
const { stableValue } = require("./promptExecutionPackage");

const FIXED_FALLBACK_COPY = Object.freeze([
  "discover the details", "designed for everyday use", "see every angle", "made to stand out",
  "see the full look", "explore the product", "take a closer look", "compare product details",
  "product dimensions", "product specifications", "what's included", "crafted with care",
  "explore the collection", "product ingredients", "how to use", "customer support", "choose the right option"
]);

function fail(message) { throw new Error(message); }
function text(value) { return typeof value === "string" ? value.trim() : ""; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function stableHash(value) { return sha256(JSON.stringify(stableValue(value))); }
function rate(numerator, denominator) { return denominator ? numerator / denominator : null; }

function containsUnsafeFixtureData(value) {
  if (typeof value === "string") return /https?:\/\/|data:image|;base64,|(?:^|[\\/])Users[\\/]/i.test(value);
  if (Array.isArray(value)) return value.some(containsUnsafeFixtureData);
  return value && typeof value === "object" ? Object.values(value).some(containsUnsafeFixtureData) : false;
}

function validateEvaluationBatch(batch, dataset) {
  if (!text(batch?.id) || !Array.isArray(batch.fixtureIds) || !batch.fixtureIds.length) fail("A fixed batch and fixtures are required");
  const fixtureIds = new Set(dataset.fixtures.map((fixture) => fixture.caseId));
  if (batch.fixtureIds.some((id) => !fixtureIds.has(id))) fail("Batch references a non-fixed fixture");
  if (!Array.isArray(batch.arms) || batch.arms.length < 2) fail("A/B batch requires at least two arms");
  const seen = new Set();
  for (const arm of batch.arms) {
    if (Object.keys(arm || {}).sort().join(",") !== "model,pipelineVersion") fail("Evaluation arms may vary only pipelineVersion and model");
    if (!["legacy_v5", "identity_creative_v1"].includes(arm.pipelineVersion) || !text(arm.model)) fail("Evaluation arm is invalid");
    const key = `${arm.pipelineVersion}:${arm.model}`;
    if (seen.has(key)) fail("Evaluation arms must be unique");
    seen.add(key);
  }
  return batch;
}

function validateEvaluationSet(dataset) {
  if (!text(dataset?.datasetVersion) || !text(dataset?.rubricVersion)) fail("Evaluation set versions are required");
  if (!dataset.executableTemplates?.legacyPackage || !dataset.executableTemplates?.identityCreative) fail("Executable compiler templates are required");
  if (!Array.isArray(dataset.fixtures) || !dataset.fixtures.length || !Array.isArray(dataset.batches) || !dataset.batches.length) {
    fail("Evaluation fixtures and fixed batches are required");
  }
  if (containsUnsafeFixtureData(dataset)) fail("Evaluation fixtures must contain synthetic inputs and mock-local references only");
  const ids = new Set();
  for (const fixture of dataset.fixtures) {
    if (!text(fixture.caseId) || ids.has(fixture.caseId)) fail("Evaluation fixture IDs must be unique");
    ids.add(fixture.caseId);
    if (!text(fixture.syntheticDescriptor) || !Array.isArray(fixture.traits) || !fixture.traits.length) fail("Fixture descriptor and traits are required");
    if (!Array.isArray(fixture.slotSnapshot) || !fixture.slotSnapshot.length) fail("Every fixture freezes slotSnapshot");
    if (!text(fixture.aspectRatio) || !text(fixture.resolution) || fixture.rubricVersion !== dataset.rubricVersion) fail("Fixture render contract is not frozen");
    if (!fixture.factSnapshot || stableHash(fixture.factSnapshot) !== fixture.factSnapshotHash) fail("factSnapshotHash does not match the frozen facts");
    if (!Array.isArray(fixture.assets) || !fixture.assets.length || !Array.isArray(fixture.assetSnapshotHashes)) fail("Frozen assets are required");
    const hashes = fixture.assets.map((asset) => sha256(text(asset.content)));
    if (hashes.some((hash, index) => hash !== assetSha(fixture.assets[index]))
      || JSON.stringify(hashes) !== JSON.stringify(fixture.assetSnapshotHashes)) fail("assetSnapshotHashes do not match frozen synthetic content");
    if (!fixture.productIdentityIr || !fixture.copy || !fixture.copy.factRef) fail("Executable identity and copy inputs are required");
  }
  dataset.batches.forEach((batch) => validateEvaluationBatch(batch, dataset));
  return dataset;
}

function assetSha(asset) { return text(asset.sha256); }
function loadEvaluationSet(fixturePath) { return validateEvaluationSet(JSON.parse(fs.readFileSync(fixturePath, "utf8"))); }
function fallbackCopy(value) { const normalized = text(value).toLowerCase(); return FIXED_FALLBACK_COPY.some((phrase) => normalized.includes(phrase)); }

function legacyCompilerInput(dataset, fixture) {
  const template = clone(dataset.executableTemplates.legacyPackage);
  const slotType = fixture.slotSnapshot[0];
  const facts = { ...clone(fixture.factSnapshot), sourceAssetIds: fixture.assets.filter((asset) => asset.role !== "style_reference").map((asset) => asset.id) };
  template.creativeIr.slotId = slotType;
  template.creativeIr.referenceControl = {
    productIdentityAssetIds: facts.sourceAssetIds,
    styleAssetIds: fixture.assets.filter((asset) => asset.role === "style_reference").map((asset) => asset.id)
  };
  template.constraints.category = fixture.productCategory;
  template.constraints.productVisualIr = {
    productCount: fixture.productCount || 1,
    geometry: {
      containerShape: "严格依照产品标准图外形",
      capShape: "严格依照产品标准图部件",
      proportions: "严格依照产品标准图比例"
    },
    materials: ["严格依照产品标准图材质"],
    colors: [{ role: "产品身份", value: "严格依照产品标准图颜色", confidence: 1 }],
    identityAnchors: [], uncertainties: []
  };
  return {
    ...template,
    slotInstanceId: `${fixture.caseId}:${slotType}`,
    facts,
    registry: buildFactRegistry(facts),
    skill: getSlotSkill(slotType),
    assets: fixture.assets.map((asset) => ({ assetId: asset.id, role: asset.role === "style_reference" ? "style_reference" : "product_identity", order: asset.order })),
    creativeIr: template.creativeIr
  };
}

function identityCompilerInput(dataset, fixture) {
  const template = clone(dataset.executableTemplates.identityCreative);
  const slotType = fixture.slotSnapshot[0];
  const slotInstanceId = `${fixture.caseId}:${slotType}`;
  const diversityAssignment = { ...template.diversityAssignment, slotInstanceId };
  const productCount = fixture.productCount || 1;
  const resolvedCreative = {
    ...template.resolvedCreative,
    productCount,
    grouping: productCount === 1 ? "single" : productCount === 2 ? "paired" : "series",
    copy: clone(fixture.copy)
  };
  return {
    identity: clone(fixture.productIdentityIr), concept: clone(template.concept), layoutIr: clone(template.layoutIr),
    diversityAssignment, resolvedCreative: { ...resolvedCreative, forbidden: clone(template.forbiddenChanges || []).map((item) => item.value) },
    constraintDecisions: [], forbiddenChanges: clone(template.forbiddenChanges || []), copy: clone(fixture.copy),
    assets: fixture.assets.map((asset) => ({ assetId: asset.id, role: asset.role, order: asset.order })),
    versions: clone(template.versions), slotType, slotInstanceId
  };
}

function dataUrl(asset) { return `data:${asset.mimeType};base64,${Buffer.from(asset.content).toString("base64")}`; }
function requiredIdentityIds(identity) {
  return [
    ...(identity.components || []).map((item) => item.componentId),
    ...(identity.relations || []).map((item, index) => `relation:${index}:${item.subject}:${item.type}:${(item.objects || []).join(",")}`),
    ...["textAnchors", "logoAnchors", "colorRegions", "materialRegions"].flatMap((field) => (identity[field] || []).map((item) => item.anchorId))
  ];
}

async function compileLegacyArtifact(dataset, fixture, arm) {
  const compiled = getPromptPipeline("legacy_v5").compilePrompt(legacyCompilerInput(dataset, fixture));
  const request = await compileGptImageRequest({
    pipelineVersion: "legacy_v5", prompt: compiled, modelConfig: { model: arm.model, size: fixture.aspectRatio, quality: "high" }, requestedCount: 1
  }, {
    model: arm.model, count: 1,
    config: { imageSizeParameter: "size", includeQuality: true, referenceImagesParameter: "image_urls" },
    promptText: compiled.renderedPromptText,
    referenceImageUrls: fixture.assets.map(dataUrl)
  });
  validateFinalGenerationRequest({ pipelineVersion: "legacy_v5", request });
  const requiredIds = requiredIdentityIds(fixture.productIdentityIr);
  return {
    caseId: fixture.caseId, pipelineVersion: arm.pipelineVersion, model: arm.model, productCategory: fixture.productCategory,
    slotType: fixture.slotSnapshot[0], prompt: compiled.renderedPromptText, copyText: compiled.englishAdCopy,
    productSpecificCopy: false, requiredAnchorCount: requiredIds.length,
    requiredAnchorsPassed: requiredIds.filter((id) => compiled.renderedPromptText.includes(id)).length,
    promptRequestValid: request.snapshot.promptSha256 === sha256(request.body.prompt),
    repetitionSignature: `${compiled.englishAdCopy}|${compiled.creativePlan?.composition?.layoutType || ""}`,
    sanitizedSnapshot: clone(request.snapshot),
    providerInput: {
      pipelineVersion: "legacy_v5", operationMode: "generation", prompt: compiled,
      modelConfig: { provider: "openai", model: arm.model, size: fixture.aspectRatio, quality: "high" }, requestedCount: 1,
      assets: fixture.assets.map((asset) => ({ ...clone(asset), url: dataUrl(asset), fileName: `${asset.id}.png` }))
    }
  };
}

async function compileIdentityArtifact(dataset, fixture, arm) {
  const compileInput = identityCompilerInput(dataset, fixture);
  const compiled = getPromptPipeline("identity_creative_v1").compilePrompt(compileInput);
  const assets = fixture.assets.map((asset) => ({ ...clone(asset), url: asset.mockUrl }));
  const request = await compileNanoBananaRequest({
    pipelineVersion: "identity_creative_v1", prompt: compiled,
    modelConfig: { model: arm.model, size: fixture.aspectRatio, resolution: fixture.resolution },
    requestedCount: 1, assets, assetManifest: compiled.assetManifest
  }, { readImageAsset: async (asset) => ({ body: Buffer.from(asset.content), mimeType: asset.mimeType }) });
  const expectedContract = {
    providerContractVersion: "nano-banana-generation-v1", provider: "apimart", model: arm.model,
    size: fixture.aspectRatio, resolution: fixture.resolution, requestedCount: 1, operationMode: request.operationMode
  };
  const suiteContext = {
    expectedPromptSha256: request.snapshot.promptSha256,
    expectedNegativeInstructions: compiled.negativeInstructions.map((item) => text(item.text || item)).filter(Boolean),
    expectedProviderRequestContract: expectedContract,
    identityCoverage: compiled.identityCoverage,
    currentSlotInstanceId: compileInput.slotInstanceId,
    diversityAssignment: compileInput.diversityAssignment,
    assignments: [compileInput.diversityAssignment]
  };
  validateFinalGenerationRequest({
    pipelineVersion: "identity_creative_v1", request, productIdentityIr: compileInput.identity,
    resolvedCreative: compileInput.resolvedCreative, assetManifest: compiled.assetManifest, suiteContext
  });
  return {
    caseId: fixture.caseId, pipelineVersion: arm.pipelineVersion, model: arm.model, productCategory: fixture.productCategory,
    slotType: fixture.slotSnapshot[0], prompt: request.body.prompt, copyText: fixture.copy.text,
    productSpecificCopy: fixture.copy.source === "verified_claim"
      && fixture.productIdentityIr.verifiedFacts?.[fixture.copy.factRef] === fixture.copy.text,
    requiredAnchorCount: requiredIdentityIds(compileInput.identity).length,
    requiredAnchorsPassed: requiredIdentityIds(compileInput.identity).filter((id) => compiled.identityCoverage.coveredIds.includes(id) && request.body.prompt.includes(id)).length,
    promptRequestValid: request.snapshot.promptSha256 === sha256(request.body.prompt),
    repetitionSignature: `${fixture.copy.text}|${compileInput.layoutIr.layoutFamily}|${compileInput.diversityAssignment.compositionFamily}`,
    sanitizedSnapshot: clone(request.snapshot),
    providerInput: { pipelineVersion: "identity_creative_v1", operationMode: request.operationMode, providerRequest: request, prompt: compiled, modelConfig: { provider: "apimart", model: arm.model, size: fixture.aspectRatio, resolution: fixture.resolution }, requestedCount: 1, assets }
  };
}

async function compileEvaluationArm(dataset, batch, arm) {
  const fixtures = batch.fixtureIds.map((id) => dataset.fixtures.find((fixture) => fixture.caseId === id));
  const artifacts = [];
  for (const fixture of fixtures) artifacts.push(arm.pipelineVersion === "identity_creative_v1"
    ? await compileIdentityArtifact(dataset, fixture, arm) : await compileLegacyArtifact(dataset, fixture, arm));
  const counts = new Map();
  artifacts.forEach((artifact) => counts.set(artifact.repetitionSignature, (counts.get(artifact.repetitionSignature) || 0) + 1));
  return artifacts.map((artifact) => ({ ...artifact, obviousSuiteRepetition: counts.get(artifact.repetitionSignature) > 1 }));
}

function buildEvaluationReport(samplesInput, variables = {}) {
  const samples = Array.isArray(samplesInput) ? samplesInput : [];
  const pipelineVersion = text(variables.pipelineVersion);
  const fixedFallbackCount = samples.filter((sample) => fallbackCopy(`${sample.copyText}\n${sample.prompt}`)).length;
  if (pipelineVersion === "identity_creative_v1" && fixedFallbackCount) fail("identity_creative_v1 evaluation contains fixed fallback copy");
  const required = samples.reduce((total, sample) => total + Number(sample.requiredAnchorCount || 0), 0);
  const passed = samples.reduce((total, sample) => total + Number(sample.requiredAnchorsPassed || 0), 0);
  const copies = samples.filter((sample) => text(sample.copyText));
  return {
    measurementKind: "offline_static_quality_proxy", pipelineVersion, model: text(variables.model), sampleCount: samples.length,
    requiredAnchorPassRate: rate(passed, required),
    obviousSuiteRepetitionRate: rate(samples.filter((sample) => sample.obviousSuiteRepetition).length, samples.length),
    productSpecificCopyRate: rate(copies.filter((sample) => sample.productSpecificCopy).length, copies.length),
    fixedFallbackCopyRate: rate(fixedFallbackCount, copies.length) ?? 0,
    promptRequestPassRate: rate(samples.filter((sample) => sample.promptRequestValid).length, samples.length)
  };
}

async function runOfflineEvaluation(datasetInput, batchId) {
  const dataset = validateEvaluationSet(datasetInput);
  const batch = dataset.batches.find((candidate) => candidate.id === batchId);
  if (!batch) fail("Evaluation requires a fixed batch");
  const groups = [];
  for (const arm of batch.arms) {
    const artifacts = await compileEvaluationArm(dataset, batch, arm);
    const grouped = new Map();
    for (const artifact of artifacts) {
      const key = `${artifact.productCategory}\u0000${artifact.slotType}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(artifact);
    }
    for (const [key, samples] of grouped) {
      const [productCategory, slotType] = key.split("\u0000");
      groups.push({ groupBy: { pipelineVersion: arm.pipelineVersion, model: arm.model, productCategory, slotType }, ...buildEvaluationReport(samples, arm) });
    }
  }
  return { measurementKind: "offline_static_quality_proxy", datasetVersion: dataset.datasetVersion, rubricVersion: dataset.rubricVersion,
    batchId: batch.id, providerCalls: 0, notObserved: ["firstGenerationAdoptionRate", "realUserAdoption", "realProviderImageQuality"], groups };
}

function parseEvaluationCliArgs(argv = []) {
  let paid = false; let batchId = ""; let sawPaid = false; let sawBatch = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--paid") {
      if (sawPaid) fail("Duplicate --paid");
      sawPaid = true; paid = true;
    } else if (arg === "--batch") {
      if (sawBatch) fail("Duplicate --batch");
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) fail("--batch requires a value");
      sawBatch = true; batchId = value; index += 1;
    } else fail(`Unknown argument: ${arg}`);
  }
  return { paid, batchId };
}

function assertPaidEvaluationAuthorized({ paid, batchId, env = process.env, dataset }) {
  if (!paid) return false;
  if (!text(batchId)) fail("Paid evaluation requires explicit --batch");
  if (env.ALLOW_PAID_IDENTITY_CREATIVE_EVAL !== "true") fail("Paid evaluation requires ALLOW_PAID_IDENTITY_CREATIVE_EVAL=true");
  validateEvaluationSet(dataset);
  if (!dataset.batches.some((batch) => batch.id === batchId)) fail("Paid evaluation requires an existing fixed batch");
  return true;
}

async function runPaidEvaluationBatch({ dataset, batchId, env = process.env, executor, persistResult }) {
  assertPaidEvaluationAuthorized({ paid: true, batchId, env, dataset });
  if (typeof executor !== "function" || typeof persistResult !== "function") fail("Paid evaluation requires controlled executor and result store adapters");
  const batch = validateEvaluationBatch(dataset.batches.find((candidate) => candidate.id === batchId), dataset);
  const compiledArms = [];
  for (const arm of batch.arms) {
    compiledArms.push({ arm, artifacts: await compileEvaluationArm(dataset, batch, arm) });
  }
  const armResults = [];
  for (const { arm, artifacts } of compiledArms) {
    const result = await executor({ datasetVersion: dataset.datasetVersion, batchId, arm: clone(arm), artifacts });
    armResults.push({ arm: clone(arm), result });
  }
  const batchResult = { datasetVersion: dataset.datasetVersion, rubricVersion: dataset.rubricVersion, batchId, armResults };
  await persistResult(clone(batchResult));
  return batchResult;
}

module.exports = { FIXED_FALLBACK_COPY, assertPaidEvaluationAuthorized, buildEvaluationReport, compileEvaluationArm,
  loadEvaluationSet, parseEvaluationCliArgs, runOfflineEvaluation, runPaidEvaluationBatch, validateEvaluationBatch, validateEvaluationSet };
