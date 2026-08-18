const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  assertPaidEvaluationAuthorized,
  buildEvaluationReport,
  loadEvaluationSet,
  parseEvaluationCliArgs,
  runOfflineEvaluation,
  runPaidEvaluationBatch,
  validateEvaluationBatch,
  validateEvaluationSet
} = require("../services/promptPipelineEvaluationService");
const {
  createPaidEvaluationExecutor,
  createPaidEvaluationResultStore
} = require("../services/paidPromptPipelineEvaluationAdapter");
const { getPromptPipeline, registerPromptPipeline } = require("../services/promptPipelineRegistry");

const fixturePath = path.join(__dirname, "..", "fixtures", "identityCreativeEvaluationSet.json");
const forbiddenFixtureFields = new Set([
  "promptValid", "requestValid", "requiredAnchorsPassed", "productSpecificCopy", "obviousSuiteRepetition"
]);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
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
  }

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
  driftedAsset.fixtures[0].assets[0].content += "-drifted";
  assert.throws(() => validateEvaluationSet(driftedAsset), /assetSnapshotHashes/);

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
  invalidCompiledBatch.executableTemplates.identityCreative.concept.bigIdea = "Discover the Details";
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
  const executor = createPaidEvaluationExecutor({
    persistSnapshot: resultStore.persistSnapshot,
    providerGenerate: async () => {
      adapterOrder.push("provider");
      return {
        outputs: [{ body: Buffer.from("image"), downloadUrl: "https://private.invalid/image", metadata: { provider: "mock", model: "mock-model" } }]
      };
    }
  });
  const adapterResult = await executor({
    datasetVersion: "dataset-v1",
    batchId: "batch-v1",
    arm: { pipelineVersion: "identity_creative_v1", model: "nano-banana-pro" },
    artifacts: [{
      caseId: "case-v1",
      slotType: "hero",
      sanitizedSnapshot: report.groups.length ? (await require("../services/promptPipelineEvaluationService").compileEvaluationArm(dataset, batch, batch.arms[1]))[0].sanitizedSnapshot : null,
      providerInput: { pipelineVersion: "identity_creative_v1" }
    }]
  });
  assert.deepEqual(adapterOrder, ["paid_evaluation_request_snapshot", "provider"]);
  assert.equal(storedRecords.length, 1);
  assert.doesNotMatch(JSON.stringify(storedRecords), /base64|data:image|https?:\/\//i);
  assert.doesNotMatch(JSON.stringify(adapterResult), /base64|data:image|https?:\/\/|image/i);
  await assert.rejects(resultStore.persistResult({ raw: Buffer.from("must-not-persist") }), /binary data/);
  assert.equal(storedRecords.length, 1, "binary Provider output must be rejected before storage");

  return { report, cases: 56 };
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
