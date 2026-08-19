const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  assertPaidEvaluationAuthorized,
  buildEvaluationReport,
  compileEvaluationArm,
  loadEvaluationSet,
  markSuiteRepetition,
  parseEvaluationCliArgs,
  runOfflineEvaluation,
  runPaidEvaluationBatch,
  validateEvaluationBatch,
  validateEvaluationSet
} = require("../services/promptPipelineEvaluationService");
const {
  createPaidEvaluationExecutor,
  createPaidEvaluationResultStore,
  createOneShotImageTransport,
  validateExactRequest
} = require("../services/paidPromptPipelineEvaluationAdapter");
const { getPromptPipeline, registerPromptPipeline } = require("../services/promptPipelineRegistry");
const { stableValue } = require("../services/promptExecutionPackage");

const fixturePath = path.join(__dirname, "..", "fixtures", "identityCreativeEvaluationSet.json");
const forbiddenFixtureFields = new Set([
  "promptValid", "requestValid", "requiredAnchorsPassed", "productSpecificCopy", "obviousSuiteRepetition"
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => value };
}

function assertNoSelfAttestedQualityFields(value, pathParts = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSelfAttestedQualityFields(item, [...pathParts, index]));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assert.equal(forbiddenFixtureFields.has(key), false, `fixture field ${[...pathParts, key].join(".")} must be compiler-derived`);
    assertNoSelfAttestedQualityFields(child, [...pathParts, key]);
  }
}

async function verify() {
  const raw = fs.readFileSync(fixturePath, "utf8");
  assert.doesNotMatch(raw, /https?:\/\/|data:image|;base64,|user[_-]?id|owner[_-]?user/i);
  const dataset = loadEvaluationSet(fixturePath);
  assert.equal(typeof markSuiteRepetition, "function");
  assert.equal(typeof createOneShotImageTransport, "function");
  assert.equal(validateEvaluationSet(dataset), dataset);
  assert.equal(dataset.datasetVersion, "identity-creative-eval-v1");
  assert.equal(dataset.rubricVersion, "identity-creative-static-rubric-v1");
  assertNoSelfAttestedQualityFields(dataset);

  for (const requiredTrait of [
    "transparent", "reflective", "small_text", "multi_component_dual_head", "multi_sku",
    "packaging_accessories", "single_white_background", "multi_angle", "multi_style"
  ]) {
    assert.ok(dataset.fixtures.some((fixture) => fixture.traits.includes(requiredTrait)), `fixture covers ${requiredTrait}`);
  }
  for (const fixture of dataset.fixtures) {
    assert.match(fixture.factSnapshotHash, /^[a-f0-9]{64}$/);
    assert.ok(fixture.assetSnapshotHashes.length > 0 && fixture.assetSnapshotHashes.every((hash) => /^[a-f0-9]{64}$/.test(hash)));
    assert.ok(Array.isArray(fixture.slotSnapshot) && fixture.slotSnapshot.length > 0);
    assert.ok(fixture.aspectRatio && fixture.resolution && fixture.rubricVersion);
    assert.ok(fixture.slotSnapshot.includes("hero") && fixture.slotSnapshot.includes("product_detail")
      && fixture.slotSnapshot.includes("usage_scene"), "every frozen product evaluates a real multi-slot suite");
    for (const asset of fixture.assets) {
      assert.equal(typeof asset.path, "string");
      assert.equal(Object.hasOwn(asset, "content"), false);
      assert.equal(Object.hasOwn(asset, "mockUrl"), false);
      assert.equal(Object.hasOwn(asset, "url"), false);
    }
  }

  const crossProductSameHero = markSuiteRepetition([
    { caseId: "product-a", slotType: "hero", pipelineVersion: "legacy_v5", model: "gpt-image-1", repetitionSignature: "same-hero" },
    { caseId: "product-b", slotType: "hero", pipelineVersion: "legacy_v5", model: "gpt-image-1", repetitionSignature: "same-hero" }
  ]);
  assert.ok(crossProductSameHero.every((sample) => sample.obviousSuiteRepetition === false));
  assert.ok(crossProductSameHero.every((sample) => sample.repetitionEligible === false));
  const repeatedWithinSuite = markSuiteRepetition([
    { caseId: "product-a", slotType: "hero", pipelineVersion: "identity_creative_v1", model: "nano-banana-pro", repetitionSignature: "same-layout" },
    { caseId: "product-a", slotType: "product_detail", pipelineVersion: "identity_creative_v1", model: "nano-banana-pro", repetitionSignature: "same-layout" },
    { caseId: "product-b", slotType: "hero", pipelineVersion: "identity_creative_v1", model: "nano-banana-pro", repetitionSignature: "same-layout" }
  ]);
  assert.deepEqual(repeatedWithinSuite.map((sample) => sample.obviousSuiteRepetition), [true, true, false]);
  assert.deepEqual(repeatedWithinSuite.map((sample) => sample.repetitionEligible), [true, true, false]);
  const duplicateSingleSlot = markSuiteRepetition([
    { caseId: "product-a", slotType: "hero", pipelineVersion: "legacy_v5", model: "gpt-image-1", repetitionSignature: "same-hero" },
    { caseId: "product-a", slotType: "hero", pipelineVersion: "legacy_v5", model: "gpt-image-1", repetitionSignature: "same-hero" }
  ]);
  assert.ok(duplicateSingleSlot.every((sample) => sample.repetitionEligible === false && sample.obviousSuiteRepetition === false));

  const batch = validateEvaluationBatch(dataset.batches[0], dataset);
  assert.equal(batch.arms.length, 2);
  for (const illegalOverride of [
    { resolution: "4K" },
    { factSnapshotHash: "0".repeat(64) },
    { assetSnapshotHashes: [] },
    { rubricVersion: "changed-rubric" }
  ]) {
    assert.throws(() => validateEvaluationBatch({
      ...batch,
      arms: batch.arms.map((arm, index) => index ? { ...arm, ...illegalOverride } : arm)
    }, dataset), /pipelineVersion and model/);
  }
  assert.throws(() => validateEvaluationBatch({ ...batch, fixtureIds: [...batch.fixtureIds, "missing"] }, dataset), /fixed fixture/);

  const report = await runOfflineEvaluation(dataset, batch.id);
  assert.equal(report.measurementKind, "offline_static_quality_proxy");
  assert.equal(report.providerCalls, 0);
  assert.equal(report.datasetVersion, dataset.datasetVersion);
  assert.ok(report.groups.length >= 2);
  assert.ok(report.groups.every((group) => group.groupBy.pipelineVersion && group.groupBy.model));
  assert.ok(report.groups.every((group) => group.promptRequestPassRate === 1));
  assert.ok(report.groups.every((group) => Object.hasOwn(group, "requiredAnchorPassRate")));
  assert.ok(report.groups.every((group) => Object.hasOwn(group, "productSpecificCopyRate")));
  assert.equal(report.groups.find((group) => group.groupBy.pipelineVersion === "identity_creative_v1").fixedFallbackCopyRate, 0);
  assert.ok(report.notObserved.includes("firstGenerationAdoptionRate"));

  assert.equal(buildEvaluationReport([], { pipelineVersion: "identity_creative_v1", model: "nano-banana-pro" }).requiredAnchorPassRate, null);
  assert.throws(() => buildEvaluationReport([{ copyText: "Discover the Details" }], {
    pipelineVersion: "identity_creative_v1", model: "nano-banana-pro"
  }), /fixed fallback/i);

  const driftedFacts = clone(dataset);
  driftedFacts.fixtures[0].factSnapshot.productName = "drifted";
  assert.throws(() => validateEvaluationSet(driftedFacts), /factSnapshotHash/);
  const driftedAsset = clone(dataset);
  driftedAsset.fixtures[0].assets[0].sha256 = "0".repeat(64);
  driftedAsset.fixtures[0].assetSnapshotHashes[0] = "0".repeat(64);
  assert.throws(() => validateEvaluationSet(driftedAsset), /asset.*digest|assetSnapshotHashes/i);
  const escapedAsset = clone(dataset);
  escapedAsset.fixtures[0].assets[0].path = "../package.json";
  assert.throws(() => validateEvaluationSet(escapedAsset), /relative path/i);
  const wrongDimensions = clone(dataset);
  wrongDimensions.fixtures[0].assets[0].width += 1;
  assert.throws(() => validateEvaluationSet(wrongDimensions), /dimensions/i);
  const invalidPng = clone(dataset);
  const invalidPngPath = path.join(path.dirname(fixturePath), "identityCreativeEvaluationAssets", "generate.js");
  const invalidPngSha = sha256(fs.readFileSync(invalidPngPath));
  invalidPng.fixtures[0].assets[0].path = "identityCreativeEvaluationAssets/generate.js";
  invalidPng.fixtures[0].assets[0].sha256 = invalidPngSha;
  invalidPng.fixtures[0].assetSnapshotHashes[0] = invalidPngSha;
  assert.throws(() => validateEvaluationSet(invalidPng), /PNG signature/i);
  const corruptPngName = `.corrupt-evaluation-${process.pid}.png`;
  const corruptPngPath = path.join(path.dirname(fixturePath), "identityCreativeEvaluationAssets", corruptPngName);
  try {
    const corruptBytes = Buffer.from(fs.readFileSync(path.join(path.dirname(fixturePath), dataset.fixtures[0].assets[0].path)));
    let chunkOffset = 8;
    while (corruptBytes.toString("ascii", chunkOffset + 4, chunkOffset + 8) !== "IDAT") {
      chunkOffset += 12 + corruptBytes.readUInt32BE(chunkOffset);
    }
    corruptBytes[chunkOffset + 8 + Math.floor(corruptBytes.readUInt32BE(chunkOffset) / 2)] ^= 1;
    fs.writeFileSync(corruptPngPath, corruptBytes);
    const corruptPng = clone(dataset);
    const corruptSha = sha256(corruptBytes);
    corruptPng.fixtures[0].assets[0].path = `identityCreativeEvaluationAssets/${corruptPngName}`;
    corruptPng.fixtures[0].assets[0].sha256 = corruptSha;
    corruptPng.fixtures[0].assetSnapshotHashes[0] = corruptSha;
    assert.throws(() => validateEvaluationSet(corruptPng), /PNG.*(?:checksum|decodable)/i);
  } finally {
    fs.rmSync(corruptPngPath, { force: true });
  }

  const identityPipeline = getPromptPipeline("identity_creative_v1");
  registerPromptPipeline({
    ...identityPipeline,
    compilePrompt(input) {
      const compiled = identityPipeline.compilePrompt(input);
      return { ...compiled, renderedPromptText: `${compiled.renderedPromptText}\nDiscover the Details` };
    }
  });
  try {
    await assert.rejects(runOfflineEvaluation(dataset, batch.id), /fixed fallback/i);
  } finally {
    registerPromptPipeline(identityPipeline);
  }

  for (const args of [
    ["--bogus"], ["--paid", "--paid"], ["--batch", batch.id, "--batch", batch.id],
    ["--batch"], ["--batch", "--paid"], ["--batch", batch.id, "trailing"]
  ]) {
    assert.throws(() => parseEvaluationCliArgs(args));
  }
  assert.deepEqual(parseEvaluationCliArgs([]), { paid: false, batchId: "" });
  assert.deepEqual(parseEvaluationCliArgs(["--paid", "--batch", batch.id]), { paid: true, batchId: batch.id });

  let executorCalls = 0;
  const neverExecute = async () => { executorCalls += 1; };
  const neverPersist = async () => { throw new Error("result store must not run"); };
  await assert.rejects(runPaidEvaluationBatch({ dataset, batchId: "", env: {}, executor: neverExecute, persistResult: neverPersist }), /--batch/);
  await assert.rejects(runPaidEvaluationBatch({ dataset, batchId: batch.id, env: {}, executor: neverExecute, persistResult: neverPersist }), /ALLOW_PAID/);
  await assert.rejects(runPaidEvaluationBatch({
    dataset, batchId: "unknown", env: { ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true" }, executor: neverExecute, persistResult: neverPersist
  }), /fixed batch/);
  assert.equal(executorCalls, 0);
  assert.throws(() => assertPaidEvaluationAuthorized({ paid: true, batchId: "", env: {}, dataset }), /--batch/);

  const invalidCompiledBatch = clone(dataset);
  invalidCompiledBatch.executableTemplates.slotDesigns.hero.identity.concept.bigIdea = "Discover the Details";
  await assert.rejects(runPaidEvaluationBatch({
    dataset: invalidCompiledBatch,
    batchId: batch.id,
    env: { ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true" },
    executor: neverExecute,
    persistResult: neverPersist
  }), /fallback copy/i);
  assert.equal(executorCalls, 0, "every fixed arm must compile and pass its gate before the first paid call");

  const paidCalls = [];
  let persistedBatch;
  const paidResult = await runPaidEvaluationBatch({
    dataset,
    batchId: batch.id,
    env: { ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true" },
    executor: async ({ arm, artifacts }) => {
      paidCalls.push(arm.pipelineVersion);
      return { outputCount: artifacts.length, pipelineVersion: arm.pipelineVersion };
    },
    persistResult: async (value) => { persistedBatch = value; }
  });
  assert.deepEqual(paidCalls, batch.arms.map((arm) => arm.pipelineVersion));
  assert.deepEqual(persistedBatch, paidResult);

  let throwingCalls = 0;
  let throwingPersistCalls = 0;
  await assert.rejects(runPaidEvaluationBatch({
    dataset,
    batchId: batch.id,
    env: { ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true" },
    executor: async () => { throwingCalls += 1; throw new Error("controlled provider failure"); },
    persistResult: async () => { throwingPersistCalls += 1; }
  }), /controlled provider failure/);
  assert.equal(throwingCalls, 1);
  assert.equal(throwingPersistCalls, 0);

  const adapterOrder = [];
  const storedRecords = [];
  const resultStore = createPaidEvaluationResultStore({
    writeRecord: async (record) => { storedRecords.push(record); adapterOrder.push(record.kind); }
  });
  const identityArtifacts = await compileEvaluationArm(dataset, batch, batch.arms[1]);
  let transportedRequest;
  const executor = createPaidEvaluationExecutor({
    env: {},
    persistSnapshot: resultStore.persistSnapshot,
    transport: async (request) => {
      adapterOrder.push("provider");
      transportedRequest = request;
      return { outputCount: 1, provider: request.provider, model: request.model };
    }
  });
  const adapterResult = await executor({
    datasetVersion: "dataset-v1",
    batchId: "batch-v1",
    arm: { pipelineVersion: "identity_creative_v1", model: "nano-banana-pro" },
    artifacts: [identityArtifacts[0]]
  });
  assert.deepEqual(adapterOrder, ["paid_evaluation_request_snapshot", "provider"]);
  assert.equal(storedRecords.length, 1);
  assert.deepEqual(storedRecords[0].snapshot, identityArtifacts[0].exactRequest.snapshot);
  assert.equal(transportedRequest, identityArtifacts[0].exactRequest);
  assert.equal(sha256(transportedRequest.bodyCanonicalJson), storedRecords[0].snapshot.bodySha256);
  assert.equal(transportedRequest.bodyCanonicalJson, JSON.stringify(stableValue(transportedRequest.body)));
  assert.deepEqual(storedRecords[0].snapshot.referenceImages, identityArtifacts[0].exactRequest.snapshot.referenceImages);
  assert.doesNotMatch(JSON.stringify(storedRecords), /base64|data:image|https?:\/\//i);
  assert.doesNotMatch(JSON.stringify(adapterResult), /base64|data:image|https?:\/\//i);
  await assert.rejects(resultStore.persistResult({ raw: Buffer.from("must-not-persist") }), /binary data/);
  assert.equal(storedRecords.length, 1, "binary Provider output must be rejected before storage");

  const legacyArtifacts = await compileEvaluationArm(dataset, batch, batch.arms[0]);
  assert.equal(legacyArtifacts.length, dataset.fixtures.length * 3);
  assert.equal(identityArtifacts.length, dataset.fixtures.length * 3);
  assert.deepEqual([...new Set(legacyArtifacts.map((artifact) => artifact.slotType))], ["hero", "product_detail", "usage_scene"]);
  assert.equal(legacyArtifacts[0].exactRequest.transportProfile, "openai_images_edit_multipart_v1");
  assert.equal(legacyArtifacts[0].exactRequest.operationMode, "guided_edit");
  assert.ok(Object.isFrozen(legacyArtifacts[0].exactRequest) && Object.isFrozen(legacyArtifacts[0].exactRequest.body)
    && Object.isFrozen(legacyArtifacts[0].exactRequest.body.images));
  const extraExactField = clone(identityArtifacts[0].exactRequest);
  extraExactField.legacyProviderInput = {};
  assert.throws(() => validateExactRequest(extraExactField), /exact contract/i);
  const driftedReferenceDimensions = clone(identityArtifacts[0].exactRequest);
  driftedReferenceDimensions.snapshot.referenceImages[0].width += 1;
  assert.throws(() => validateExactRequest(driftedReferenceDimensions), /reference.*dimensions/i);
  let providerBoundPersistCalls = 0;
  let providerBoundTransportCalls = 0;
  const providerBoundExecutor = createPaidEvaluationExecutor({
    env: { AI_PROVIDER: "apimart" },
    persistSnapshot: async () => { providerBoundPersistCalls += 1; },
    transport: async (request) => {
      providerBoundTransportCalls += 1;
      assert.equal(request.provider, "openai");
      return { outputCount: 1, provider: request.provider, model: request.model };
    }
  });
  await providerBoundExecutor({
    datasetVersion: dataset.datasetVersion,
    batchId: batch.id,
    arm: batch.arms[0],
    artifacts: [legacyArtifacts[0]]
  });
  assert.equal(providerBoundPersistCalls, 1);
  assert.equal(providerBoundTransportCalls, 1, "global AI_PROVIDER cannot reroute an exact fixed-arm request");

  let preflightPersistCalls = 0;
  let preflightNetworkCalls = 0;
  const incompletePaidEnv = {
    ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true",
    OPENAI_BASE_URL: "https://openai.invalid/v1",
    OPENAI_API_KEY: "test-key"
  };
  const incompleteTransport = createOneShotImageTransport({
    env: incompletePaidEnv,
    fetchImpl: async () => { preflightNetworkCalls += 1; return jsonResponse({ data: [] }); }
  });
  const incompleteExecutor = createPaidEvaluationExecutor({
    env: incompletePaidEnv,
    persistSnapshot: async () => { preflightPersistCalls += 1; },
    transport: incompleteTransport
  });
  await assert.rejects(runPaidEvaluationBatch({
    dataset,
    batchId: batch.id,
    env: incompletePaidEnv,
    executor: incompleteExecutor,
    persistResult: async () => {}
  }), /apimart.*API key/i);
  assert.equal(preflightPersistCalls, 0, "every arm profile and credential is checked before the first snapshot");
  assert.equal(preflightNetworkCalls, 0, "an invalid later arm causes zero paid submissions for the whole batch");

  const validOutputBase64 = legacyArtifacts[0].exactRequest.body.images[0].dataUrl.split(",")[1];
  const validOutputBytes = Buffer.from(validOutputBase64, "base64");
  const validJpegBase64 = "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJUAB//Z";
  const validWebpBase64 = "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
  const completePaidEnv = {
    ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true",
    OPENAI_BASE_URL: "https://openai.invalid/v1",
    OPENAI_API_KEY: "test-key",
    APIMART_BASE_URL: "https://apimart.invalid/v1",
    APIMART_API_KEY: "test-key"
  };
  for (const invalidPollingConfig of [
    { APIMART_TASK_STATUS_PATH: "https://user:secret@evil.invalid/tasks/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "//evil.invalid/tasks/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "/tasks/../jobs/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "/tasks/%25252e%25252e/jobs/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "/tasks/%25252f%25252fevil.invalid/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "/tasks/%25255csecret/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "/tasks/%ZZ/{task_id}" },
    { APIMART_TASK_STATUS_PATH: "/tasks/status" },
    { APIMART_TASK_STATUS_PATH: "/tasks/{task_id}/{task_id}" },
    { APIMART_TASK_POLL_ATTEMPTS: "0" },
    { APIMART_TASK_POLL_ATTEMPTS: "1.5" },
    { APIMART_TASK_POLL_ATTEMPTS: "301" },
    { APIMART_TASK_POLL_ATTEMPTS: "Infinity" },
    { APIMART_TASK_POLL_INTERVAL_MS: "-1" },
    { APIMART_TASK_POLL_INTERVAL_MS: "1.5" },
    { APIMART_TASK_POLL_INTERVAL_MS: "60001" },
    { APIMART_TASK_POLL_INTERVAL_MS: "Infinity" }
  ]) {
    let invalidConfigPersistCalls = 0;
    let invalidConfigFetchCalls = 0;
    const invalidConfigEnv = { ...completePaidEnv, ...invalidPollingConfig };
    const invalidConfigTransport = createOneShotImageTransport({
      env: invalidConfigEnv,
      sleep: async () => {},
      fetchImpl: async (url) => {
        invalidConfigFetchCalls += 1;
        return String(url).includes("/images/edits")
          ? jsonResponse({ data: [{ b64_json: validOutputBase64 }] })
          : jsonResponse({ data: [{ status: "submitted", task_id: "must-not-submit" }] });
      }
    });
    const invalidConfigExecutor = createPaidEvaluationExecutor({
      env: invalidConfigEnv,
      persistSnapshot: async () => { invalidConfigPersistCalls += 1; },
      transport: invalidConfigTransport
    });
    await assert.rejects(runPaidEvaluationBatch({
      dataset,
      batchId: batch.id,
      env: invalidConfigEnv,
      executor: invalidConfigExecutor,
      persistResult: async () => {}
    }), /APIMart.*(?:status|poll)/i);
    assert.equal(invalidConfigPersistCalls, 0, `invalid polling config ${JSON.stringify(invalidPollingConfig)} has zero snapshot writes`);
    assert.equal(invalidConfigFetchCalls, 0, `invalid polling config ${JSON.stringify(invalidPollingConfig)} has zero network calls`);
  }

  let openAiSubmissions = 0;
  const openAiTransport = createOneShotImageTransport({
    env: { OPENAI_BASE_URL: "https://openai.invalid/v1", OPENAI_API_KEY: "test-key" },
    fetchImpl: async (url, options) => {
      if (options.method === "POST") openAiSubmissions += 1;
      assert.equal(options.redirect, "error");
      assert.equal(url, "https://openai.invalid/v1/images/edits");
      assert.ok(options.body instanceof FormData);
      assert.equal(options.headers["Content-Type"], undefined, "fetch must add the multipart boundary");
      assert.equal(options.body.get("model"), legacyArtifacts[0].exactRequest.body.model);
      assert.equal(options.body.get("prompt"), legacyArtifacts[0].exactRequest.body.prompt);
      assert.equal(options.body.get("input_fidelity"), "high");
      const imageParts = options.body.getAll("image[]");
      assert.equal(imageParts.length, legacyArtifacts[0].exactRequest.body.images.length);
      for (const [index, part] of imageParts.entries()) {
        const semantic = legacyArtifacts[0].exactRequest.body.images[index];
        assert.equal(part.name, semantic.fileName);
        assert.equal(part.type, semantic.mimeType);
        assert.equal(sha256(Buffer.from(await part.arrayBuffer())), semantic.sha256);
      }
      return jsonResponse({ error: { message: "rate limited" } }, 429);
    }
  });
  await assert.rejects(openAiTransport(legacyArtifacts[0].exactRequest), /429|rate limited/i);
  assert.equal(openAiSubmissions, 1, "OpenAI paid evaluation has maxRetries=0 submission semantics");

  const openAiOutputCases = [
    [{ data: [{ b64_json: validOutputBase64 }] }, 1],
    [{ data: [{ b64_json: validJpegBase64 }, { b64_json: validWebpBase64 }] }, 2],
    [{ data: [{ b64_json: validOutputBase64 }, { status: "completed" }, { b64_json: "not-base64!" }] }, 1],
    [{ data: [{ b64_json: validOutputBase64 }, { b64_json: validOutputBase64 }] }, 1]
  ];
  for (const [payload, expectedCount] of openAiOutputCases) {
    const transport = createOneShotImageTransport({
      env: completePaidEnv,
      fetchImpl: async () => jsonResponse(payload)
    });
    assert.equal((await transport(legacyArtifacts[0].exactRequest)).outputCount, expectedCount);
  }
  for (const payload of [
    { data: [] },
    { data: [{ id: "openai-task", status: "completed" }] },
    { data: [{ b64_json: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64") }] },
    { data: [{ b64_json: Buffer.from([0xff, 0xd8, 0xff]).toString("base64") }] },
    { data: [{ b64_json: Buffer.from("RIFF\u0004\u0000\u0000\u0000WEBP", "binary").toString("base64") }] },
    { output: [{ url: "https://cdn.invalid/unknown.png" }] }
  ]) {
    const transport = createOneShotImageTransport({ env: completePaidEnv, fetchImpl: async () => jsonResponse(payload) });
    await assert.rejects(transport(legacyArtifacts[0].exactRequest), (error) => error.failureCategory === "invalid_response");
  }

  let apimartSubmissions = 0;
  let apimartPolls = 0;
  const apimartTransport = createOneShotImageTransport({
    env: {
      APIMART_BASE_URL: "https://apimart.invalid/v1",
      APIMART_API_KEY: "test-key",
      APIMART_TASK_STATUS_PATH: "/tasks/{task_id}",
      APIMART_TASK_POLL_ATTEMPTS: "3"
    },
    sleep: async () => {},
    downloadImage: async () => ({
      body: validOutputBytes,
      fileName: "paid-evaluation.png",
      mimeType: "image/png",
      size: validOutputBytes.length
    }),
    fetchImpl: async (_url, options) => {
      assert.equal(options.redirect, "error");
      if (options.method === "POST") {
        apimartSubmissions += 1;
        assert.equal(options.body, identityArtifacts[0].exactRequest.bodyCanonicalJson);
        return jsonResponse({ data: [{ status: "submitted", task_id: "fixed-task-1" }] });
      }
      apimartPolls += 1;
      return apimartPolls === 1
        ? jsonResponse({ data: { id: "fixed-task-1", status: "processing" } })
        : jsonResponse({ data: { id: "fixed-task-1", status: "completed", result: { images: [{ url: "https://private.invalid/out.png" }] } } });
    }
  });
  const polledResult = await apimartTransport(identityArtifacts[0].exactRequest);
  assert.equal(polledResult.outputCount, 1);
  assert.deepEqual(polledResult.outputSha256s, [sha256(validOutputBytes)],
    "Paid results bind later human review to the decoded output bytes without storing URLs or image data");
  assert.equal(apimartSubmissions, 1);
  assert.equal(apimartPolls, 2, "polling the accepted task never creates another submission");

  const unreachableOutputTransport = createOneShotImageTransport({
    env: completePaidEnv,
    fetchImpl: async () => jsonResponse({ data: [{ url: "https://cdn.invalid/unreachable.png" }] }),
    downloadImage: async () => { throw new Error("unreachable output"); }
  });
  await assert.rejects(
    unreachableOutputTransport(identityArtifacts[0].exactRequest),
    (error) => error.failureCategory === "invalid_response",
    "APIMart URL outputs must be downloaded and decoded before they count as images"
  );
  const corruptOutputTransport = createOneShotImageTransport({
    env: completePaidEnv,
    fetchImpl: async () => jsonResponse({ data: [{ url: "https://cdn.invalid/corrupt.png" }] }),
    downloadImage: async () => ({
      body: Buffer.from("not-an-image"),
      fileName: "corrupt.png",
      mimeType: "image/png",
      size: 12
    })
  });
  await assert.rejects(
    corruptOutputTransport(identityArtifacts[0].exactRequest),
    (error) => error.failureCategory === "invalid_response",
    "APIMart URL outputs with image-like metadata but corrupt bytes must not count"
  );

  const apimartOutputCases = [
    [{ data: [{ url: "https://cdn.invalid/direct.png" }] }, 1],
    [{ data: [{ b64_json: validJpegBase64 }, { b64_json: validWebpBase64 }] }, 2],
    [{ data: { result: { images: [{ image_url: "https://cdn.invalid/nested.png" }] } } }, 1],
    [{ data: [{ status: "completed" }, { url: "https://cdn.invalid/mixed.png" }, { url: "not-a-url" }] }, 1],
    [{ images: [{ url: "https://cdn.invalid/duplicate.png" }], data: { result: { images: [{ url: "https://cdn.invalid/duplicate.png" }] } } }, 1],
    [{ images: [{ url: "https://cdn.invalid/fragment.png#a" }, { url: "https://cdn.invalid/fragment.png#b" }] }, 1]
  ];
  for (const [payload, expectedCount] of apimartOutputCases) {
    const transport = createOneShotImageTransport({
      env: completePaidEnv,
      downloadImage: async () => ({
        body: validOutputBytes,
        fileName: "paid-evaluation.png",
        mimeType: "image/png",
        size: validOutputBytes.length
      }),
      fetchImpl: async () => jsonResponse(payload)
    });
    assert.equal((await transport(identityArtifacts[0].exactRequest)).outputCount, expectedCount);
  }
  for (const payload of [
    { data: [{ id: "task-2", status: "completed" }] },
    { data: { id: "task-3", status: "completed", result: { images: [] } } },
    { data: [{ b64_json: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64") }] },
    { data: [{ b64_json: Buffer.from([0xff, 0xd8, 0xff]).toString("base64") }] },
    { data: [{ b64_json: Buffer.from("RIFF\u0004\u0000\u0000\u0000WEBP", "binary").toString("base64") }] },
    { output: [{ url: "https://cdn.invalid/unknown.png" }] }
  ]) {
    const transport = createOneShotImageTransport({ env: completePaidEnv, fetchImpl: async () => jsonResponse(payload) });
    await assert.rejects(transport(identityArtifacts[0].exactRequest), (error) => error.failureCategory === "invalid_response");
  }

  let apimartFailureSubmissions = 0;
  const failingApimartTransport = createOneShotImageTransport({
    env: { APIMART_BASE_URL: "https://apimart.invalid/v1", APIMART_API_KEY: "test-key" },
    fetchImpl: async (_url, options) => {
      apimartFailureSubmissions += 1;
      assert.equal(options.redirect, "error");
      return jsonResponse({ error: { message: "upstream failed" } }, 503);
    }
  });
  await assert.rejects(failingApimartTransport(identityArtifacts[0].exactRequest), /503|upstream failed/i);
  assert.equal(apimartFailureSubmissions, 1, "APIMart 5xx submit failure is never resubmitted");

  return { report, cases: 78 };
}

async function runCli(argv) {
  const args = parseEvaluationCliArgs(argv);
  const dataset = loadEvaluationSet(fixturePath);
  const batchId = args.batchId || dataset.batches[0].id;
  if (!args.paid) return runOfflineEvaluation(dataset, batchId);

  assertPaidEvaluationAuthorized({ paid: true, batchId: args.batchId, env: process.env, dataset });
  const resultStore = createPaidEvaluationResultStore();
  const executor = createPaidEvaluationExecutor({ persistSnapshot: resultStore.persistSnapshot });
  return runPaidEvaluationBatch({ dataset, batchId: args.batchId, env: process.env, executor, persistResult: resultStore.persistResult });
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const action = argv.length ? runCli(argv) : verify();
  action.then((result) => {
    console.log(JSON.stringify(argv.length ? result : { ok: true, cases: result.cases, report: result.report }, null, 2));
  }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { runCli, verify };
