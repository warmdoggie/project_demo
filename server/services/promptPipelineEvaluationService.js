const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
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
const FIXTURE_ROOT = path.resolve(__dirname, "..", "fixtures");
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC32_TABLE = Object.freeze(Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  return crc >>> 0;
}));

function fail(message) { throw new Error(message); }
function text(value) { return typeof value === "string" ? value.trim() : ""; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function stableHash(value) { return sha256(JSON.stringify(stableValue(value))); }
function rate(numerator, denominator) { return denominator ? numerator / denominator : null; }

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function fixtureAssetPath(asset) {
  const relativePath = text(asset?.path);
  if (!relativePath || path.isAbsolute(relativePath)) fail("Fixture asset requires a relative path");
  const resolved = path.resolve(FIXTURE_ROOT, relativePath);
  const relativeToRoot = path.relative(FIXTURE_ROOT, resolved);
  if (!relativeToRoot || relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
    fail("Fixture asset relative path must stay inside the fixture root");
  }
  return resolved;
}

function readPngAsset(asset) {
  if (!asset || typeof asset !== "object" || ["content", "mockUrl", "url"].some((key) => Object.hasOwn(asset, key))) {
    fail("Fixture asset must store only a relative path and frozen image metadata");
  }
  if (asset.mimeType !== "image/png") fail("Fixture asset MIME type must be image/png");
  if (!Number.isSafeInteger(asset.width) || asset.width < 1 || !Number.isSafeInteger(asset.height) || asset.height < 1) {
    fail("Fixture asset dimensions are invalid");
  }
  const declaredSha = assetSha(asset);
  if (!/^[a-f0-9]{64}$/.test(declaredSha)) fail("Fixture asset digest is invalid");
  let bytes;
  try {
    bytes = fs.readFileSync(fixtureAssetPath(asset));
  } catch (error) {
    fail(`Fixture asset cannot be read: ${error.message}`);
  }
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) fail("Fixture asset has an invalid PNG signature");
  let offset = 8;
  let ihdr;
  let sawIend = false;
  const idat = [];
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) fail("Fixture asset PNG is truncated");
    const length = bytes.readUInt32BE(offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > bytes.length) fail("Fixture asset PNG chunk is truncated");
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
    if (crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) !== expectedCrc) fail("Fixture asset PNG chunk checksum is invalid");
    if (type === "IHDR") {
      if (ihdr || offset !== 8 || length !== 13) fail("Fixture asset PNG header is invalid");
      ihdr = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      if (length !== 0) fail("Fixture asset PNG end chunk is invalid");
      sawIend = true;
      if (chunkEnd !== bytes.length) fail("Fixture asset PNG has trailing data");
    }
    offset = chunkEnd;
    if (sawIend) break;
  }
  if (!ihdr || !idat.length || !sawIend) fail("Fixture asset PNG is incomplete");
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  if (width !== asset.width || height !== asset.height) fail("Fixture asset PNG dimensions do not match frozen metadata");
  if (ihdr[8] !== 8 || ihdr[9] !== 6 || ihdr[10] !== 0 || ihdr[11] !== 0 || ihdr[12] !== 0) {
    fail("Fixture asset PNG encoding is not the frozen 8-bit RGBA contract");
  }
  let pixels;
  try {
    pixels = zlib.inflateSync(Buffer.concat(idat));
  } catch (error) {
    fail(`Fixture asset PNG is not decodable: ${error.message}`);
  }
  const rowLength = 1 + width * 4;
  if (pixels.length !== rowLength * height) fail("Fixture asset PNG decoded dimensions are invalid");
  for (let row = 0; row < height; row += 1) if (pixels[row * rowLength] > 4) fail("Fixture asset PNG uses an invalid row filter");
  if (sha256(bytes) !== declaredSha) fail("Fixture asset digest does not match frozen content");
  return bytes;
}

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
  const slotDesigns = dataset.executableTemplates?.slotDesigns;
  if (!slotDesigns || ["hero", "product_detail", "usage_scene"].some((slotType) => !slotDesigns[slotType]?.legacy || !slotDesigns[slotType]?.identity)) {
    fail("Executable multi-slot designs are required");
  }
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
    const hashes = fixture.assets.map((asset) => sha256(readPngAsset(asset)));
    if (JSON.stringify(hashes) !== JSON.stringify(fixture.assetSnapshotHashes)) fail("assetSnapshotHashes do not match frozen synthetic content");
    if (!fixture.productIdentityIr || !fixture.copy || !fixture.copy.factRef) fail("Executable identity and copy inputs are required");
  }
  dataset.batches.forEach((batch) => validateEvaluationBatch(batch, dataset));
  return dataset;
}

function assetSha(asset) { return text(asset.sha256); }
function loadEvaluationSet(fixturePath) { return validateEvaluationSet(JSON.parse(fs.readFileSync(fixturePath, "utf8"))); }
function fallbackCopy(value) { const normalized = text(value).toLowerCase(); return FIXED_FALLBACK_COPY.some((phrase) => normalized.includes(phrase)); }

function legacyCompilerInput(dataset, fixture, slotType) {
  const template = clone(dataset.executableTemplates.legacyPackage);
  const design = clone(dataset.executableTemplates.slotDesigns[slotType].legacy);
  const facts = { ...clone(fixture.factSnapshot), sourceAssetIds: fixture.assets.filter((asset) => asset.role !== "style_reference").map((asset) => asset.id) };
  template.creativeIr.composition = { ...template.creativeIr.composition, ...design.composition };
  template.creativeIr.camera = { ...template.creativeIr.camera, ...design.camera };
  template.creativeIr.background = { ...template.creativeIr.background, ...design.background };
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

function identityAssignment(dataset, fixture, slotType) {
  const design = dataset.executableTemplates.slotDesigns[slotType].identity;
  return { ...clone(dataset.executableTemplates.identityCreative.diversityAssignment), ...clone(design.diversityAssignment), slotInstanceId: `${fixture.caseId}:${slotType}` };
}

function identityCompilerInput(dataset, fixture, slotType) {
  const template = clone(dataset.executableTemplates.identityCreative);
  const design = clone(dataset.executableTemplates.slotDesigns[slotType].identity);
  const slotInstanceId = `${fixture.caseId}:${slotType}`;
  const diversityAssignment = identityAssignment(dataset, fixture, slotType);
  const productCount = fixture.productCount || 1;
  const resolvedCreative = {
    ...template.resolvedCreative,
    ...design.resolvedCreative,
    productCount,
    grouping: productCount === 1 ? "single" : productCount === 2 ? "paired" : "series",
    copy: clone(fixture.copy)
  };
  return {
    identity: clone(fixture.productIdentityIr), concept: { ...clone(template.concept), ...design.concept },
    layoutIr: { ...clone(template.layoutIr), ...design.layoutIr },
    diversityAssignment, resolvedCreative: { ...resolvedCreative, forbidden: clone(template.forbiddenChanges || []).map((item) => item.value) },
    constraintDecisions: [], forbiddenChanges: clone(template.forbiddenChanges || []), copy: clone(fixture.copy),
    assets: fixture.assets.map((asset) => ({ assetId: asset.id, role: asset.role, order: asset.order })),
    versions: clone(template.versions), slotType, slotInstanceId
  };
}

function dataUrl(asset) { return `data:${asset.mimeType};base64,${readPngAsset(asset).toString("base64")}`; }
function exactRequest(provider, request, assets) {
  const transportProfile = provider === "openai" ? "openai_images_edit_multipart_v1" : "apimart_json_image_urls_v1";
  const operationMode = provider === "openai" ? "guided_edit" : request.operationMode;
  const body = provider === "openai" ? {
    model: request.body.model,
    prompt: request.body.prompt,
    n: request.body.n,
    size: request.body.size,
    quality: request.body.quality,
    input_fidelity: "high",
    images: assets.map((asset, order) => ({
      role: asset.role,
      order,
      fileName: `${String(asset.id || `reference-${order + 1}`).replace(/[^a-z0-9_-]/gi, "-")}.png`,
      mimeType: asset.mimeType,
      width: asset.width,
      height: asset.height,
      sha256: assetSha(asset),
      dataUrl: dataUrl(asset)
    }))
  } : clone(request.body);
  const bodyCanonicalJson = JSON.stringify(stableValue(body));
  const referenceImages = provider === "apimart"
    ? clone(request.snapshot.referenceImages || [])
    : body.images.map((image) => ({
      role: image.role,
      order: image.order,
      mimeType: image.mimeType,
      width: image.width,
      height: image.height,
      sha256: image.sha256
    }));
  return deepFreeze({
    provider,
    transportProfile,
    model: body.model,
    operationMode,
    body,
    bodyCanonicalJson,
    snapshot: {
      evaluationRequestVersion: "paid-evaluation-request-v1",
      provider,
      transportProfile,
      model: body.model,
      operationMode,
      bodySha256: sha256(bodyCanonicalJson),
      bodyKeys: Object.keys(stableValue(body)),
      promptSha256: sha256(body.prompt),
      requestedCount: body.n,
      referenceImages
    }
  });
}
function requiredIdentityIds(identity) {
  return [
    ...(identity.components || []).map((item) => item.componentId),
    ...(identity.relations || []).map((item, index) => `relation:${index}:${item.subject}:${item.type}:${(item.objects || []).join(",")}`),
    ...["textAnchors", "logoAnchors", "colorRegions", "materialRegions"].flatMap((field) => (identity[field] || []).map((item) => item.anchorId))
  ];
}

async function compileLegacyArtifact(dataset, fixture, arm, slotType) {
  const compiled = getPromptPipeline("legacy_v5").compilePrompt(legacyCompilerInput(dataset, fixture, slotType));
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
    slotType, prompt: compiled.renderedPromptText, copyText: compiled.englishAdCopy,
    productSpecificCopy: false, requiredAnchorCount: requiredIds.length,
    requiredAnchorsPassed: requiredIds.filter((id) => compiled.renderedPromptText.includes(id)).length,
    promptRequestValid: request.snapshot.promptSha256 === sha256(request.body.prompt),
    repetitionSignature: `${compiled.englishAdCopy}|${compiled.creativePlan?.composition?.layoutType || ""}`,
    exactRequest: exactRequest("openai", request, fixture.assets)
  };
}

async function compileIdentityArtifact(dataset, fixture, arm, slotType, assignments) {
  const compileInput = identityCompilerInput(dataset, fixture, slotType);
  const compiled = getPromptPipeline("identity_creative_v1").compilePrompt(compileInput);
  const assets = fixture.assets.map((asset) => clone(asset));
  const request = await compileNanoBananaRequest({
    pipelineVersion: "identity_creative_v1", prompt: compiled,
    modelConfig: { model: arm.model, size: fixture.aspectRatio, resolution: fixture.resolution },
    requestedCount: 1, assets, assetManifest: compiled.assetManifest
  }, { readImageAsset: async (asset) => ({ body: readPngAsset(asset), mimeType: asset.mimeType }) });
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
    assignments
  };
  validateFinalGenerationRequest({
    pipelineVersion: "identity_creative_v1", request, productIdentityIr: compileInput.identity,
    resolvedCreative: compileInput.resolvedCreative, assetManifest: compiled.assetManifest, suiteContext
  });
  return {
    caseId: fixture.caseId, pipelineVersion: arm.pipelineVersion, model: arm.model, productCategory: fixture.productCategory,
    slotType, prompt: request.body.prompt, copyText: fixture.copy.text,
    productSpecificCopy: fixture.copy.source === "verified_claim"
      && fixture.productIdentityIr.verifiedFacts?.[fixture.copy.factRef] === fixture.copy.text,
    requiredAnchorCount: requiredIdentityIds(compileInput.identity).length,
    requiredAnchorsPassed: requiredIdentityIds(compileInput.identity).filter((id) => compiled.identityCoverage.coveredIds.includes(id) && request.body.prompt.includes(id)).length,
    promptRequestValid: request.snapshot.promptSha256 === sha256(request.body.prompt),
    repetitionSignature: `${fixture.copy.text}|${compileInput.layoutIr.layoutFamily}|${compileInput.diversityAssignment.compositionFamily}`,
    exactRequest: exactRequest("apimart", request, assets)
  };
}

async function compileEvaluationArm(dataset, batch, arm) {
  const fixtures = batch.fixtureIds.map((id) => dataset.fixtures.find((fixture) => fixture.caseId === id));
  const artifacts = [];
  for (const fixture of fixtures) {
    const assignments = fixture.slotSnapshot.map((slotType) => identityAssignment(dataset, fixture, slotType));
    for (const slotType of fixture.slotSnapshot) artifacts.push(arm.pipelineVersion === "identity_creative_v1"
      ? await compileIdentityArtifact(dataset, fixture, arm, slotType, assignments)
      : await compileLegacyArtifact(dataset, fixture, arm, slotType));
  }
  return markSuiteRepetition(artifacts);
}

function markSuiteRepetition(samplesInput) {
  const samples = Array.isArray(samplesInput) ? samplesInput : [];
  const suites = new Map();
  for (const sample of samples) {
    const key = `${sample.caseId}\u0000${sample.pipelineVersion}\u0000${sample.model}`;
    if (!suites.has(key)) suites.set(key, []);
    suites.get(key).push(sample);
  }
  return samples.map((sample) => {
    const suite = suites.get(`${sample.caseId}\u0000${sample.pipelineVersion}\u0000${sample.model}`);
    const eligible = new Set(suite.map((candidate) => text(candidate.slotType)).filter(Boolean)).size > 1;
    const repeated = eligible && suite.filter((candidate) => candidate.repetitionSignature === sample.repetitionSignature).length > 1;
    return { ...sample, repetitionEligible: eligible, obviousSuiteRepetition: repeated };
  });
}

function buildEvaluationReport(samplesInput, variables = {}) {
  const samples = Array.isArray(samplesInput) ? samplesInput : [];
  const pipelineVersion = text(variables.pipelineVersion);
  const fixedFallbackCount = samples.filter((sample) => fallbackCopy(`${sample.copyText}\n${sample.prompt}`)).length;
  if (pipelineVersion === "identity_creative_v1" && fixedFallbackCount) fail("identity_creative_v1 evaluation contains fixed fallback copy");
  const required = samples.reduce((total, sample) => total + Number(sample.requiredAnchorCount || 0), 0);
  const passed = samples.reduce((total, sample) => total + Number(sample.requiredAnchorsPassed || 0), 0);
  const copies = samples.filter((sample) => text(sample.copyText));
  const repetitionSamples = samples.filter((sample) => sample.repetitionEligible);
  return {
    measurementKind: "offline_static_quality_proxy", pipelineVersion, model: text(variables.model), sampleCount: samples.length,
    requiredAnchorPassRate: rate(passed, required),
    obviousSuiteRepetitionRate: rate(repetitionSamples.filter((sample) => sample.obviousSuiteRepetition).length, repetitionSamples.length),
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
  if (typeof executor.preflightBatch === "function") {
    await executor.preflightBatch({ datasetVersion: dataset.datasetVersion, batchId, compiledArms });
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
  loadEvaluationSet, markSuiteRepetition, parseEvaluationCliArgs, runOfflineEvaluation, runPaidEvaluationBatch,
  validateEvaluationBatch, validateEvaluationSet };
