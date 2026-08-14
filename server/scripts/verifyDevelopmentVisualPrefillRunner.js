const assert = require("node:assert/strict");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const {
  createDevelopmentVisualPrefillRunner,
  developmentVisualPrefillRunner
} = require("../services/developmentVisualPrefillRunner");

const context = {
  category: "face",
  slotId: "hero",
  hasCopy: false,
  hasPerson: false,
  hasProps: false,
  isSuite: false,
  isComparison: false,
  isSkuSeries: false
};

function sample(id, referenceAssetId, overrides = {}) {
  return {
    id,
    projectId: "project-1",
    referenceAssetId,
    manifestSample: { normalizedCategory: "face", slot: "hero" },
    contextFlags: {},
    ...overrides
  };
}

function createServiceHarness(initialClaims = {}) {
  const queues = new Map(Object.entries(initialClaims));
  const claimCalls = [];
  const completions = [];
  const failures = [];
  return {
    claimCalls,
    completions,
    failures,
    enqueue(projectId, claim) {
      queues.set(projectId, [...(queues.get(projectId) || []), claim]);
    },
    service: {
      async claimNext({ projectId }) {
        claimCalls.push(projectId);
        const queue = queues.get(projectId) || [];
        return queue.shift() || null;
      },
      async completeClaim(value) { completions.push(value); },
      async failClaim(value) { failures.push(value); }
    }
  };
}

async function verifySequentialWakeAndSafeInputs() {
  const asset1 = {
    id: "asset-1",
    objectKey: "private/reference-assets/asset-1/source.png",
    mimeType: "image/png"
  };
  const asset2 = {
    id: "asset-2",
    objectKey: "private/reference-assets/asset-2/source.png",
    mimeType: "image/png"
  };
  const database = {
    visualAnnotationSamples: [sample("sample-1", asset1.id), sample("sample-2", asset2.id)],
    referenceAssets: [asset1, asset2],
    developmentVisualPrefillBatches: []
  };
  const harness = createServiceHarness({
    "project-1": [
      { projectId: "project-1", sampleId: "sample-1", claimId: "claim-1" },
      { projectId: "project-1", sampleId: "sample-2", claimId: "claim-2" }
    ]
  });
  const inputs = [];
  let active = 0;
  let maxActive = 0;
  let failSecond = true;
  const validResult = { values: [], repaired: false, provenance: { provider: "fake" } };
  const analyzeVisualAnnotation = async (input) => {
    inputs.push(input);
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      if (input.sampleId === "sample-2" && failSecond) {
        throw Object.assign(new Error("secret upstream body"), {
          failureCategory: "invalid_response",
          rawResponse: "secret provider payload",
          apiKey: "secret credential"
        });
      }
      return validResult;
    } finally {
      active -= 1;
    }
  };
  const runner = createDevelopmentVisualPrefillRunner({
    service: harness.service,
    readDatabase: async () => database,
    analyzeVisualAnnotation,
    clock: () => new Date("2026-08-14T00:00:00.000Z")
  });

  const firstWake = runner.wake("project-1");
  const duplicateWake = runner.wake("project-1");
  assert.strictEqual(duplicateWake, firstWake, "concurrent wakes for one project must share one run");
  await Promise.all([firstWake, duplicateWake]);

  assert.equal(maxActive, 1, "samples within one project must be analyzed sequentially");
  assert.deepEqual(harness.completions, [{
    projectId: "project-1",
    sampleId: "sample-1",
    claimId: "claim-1",
    result: validResult
  }]);
  assert.deepEqual(harness.failures, [{
    projectId: "project-1",
    sampleId: "sample-2",
    claimId: "claim-2",
    failure: { category: "invalid_response", retryable: true }
  }], "runner failures must omit provider messages, payloads, and credentials");
  assert.strictEqual(inputs[0].asset, asset1, "the stored asset object must reach the existing private-image loader path");
  assert.deepEqual(inputs[0].context, context, "annotation context must be derived from the stored sample");
  assert.deepEqual(inputs[0].applicableFields, selectApplicableFields(context), "applicable fields must come from the public ontology catalog");
  assert.equal(Object.hasOwn(inputs[0], "imageUrl"), false, "the runner must not synthesize a signed or private URL");

  failSecond = false;
  harness.enqueue("project-1", { projectId: "project-1", sampleId: "sample-2", claimId: "claim-3" });
  await runner.wake("project-1");
  assert.deepEqual(harness.completions.map((entry) => entry.sampleId), ["sample-1", "sample-2"], "a later wake must retry only requeued work");
}

async function verifyUnsafeRecordsFailBeforeAnalysis() {
  const database = {
    visualAnnotationSamples: [sample("missing-asset-sample", "asset-missing")],
    referenceAssets: [],
    developmentVisualPrefillBatches: []
  };
  const harness = createServiceHarness({
    "missing-sample-project": [{ projectId: "missing-sample-project", sampleId: "unknown", claimId: "claim-missing-sample" }],
    "project-1": [{ projectId: "project-1", sampleId: "missing-asset-sample", claimId: "claim-missing-asset" }]
  });
  let analyzeCalls = 0;
  const runner = createDevelopmentVisualPrefillRunner({
    service: harness.service,
    readDatabase: async () => database,
    analyzeVisualAnnotation: async () => { analyzeCalls += 1; },
    clock: () => new Date("2026-08-14T00:00:00.000Z")
  });

  await runner.wake("missing-sample-project");
  await runner.wake("project-1");
  assert.equal(analyzeCalls, 0, "missing project-bound samples or assets must fail before provider analysis");
  assert.deepEqual(harness.failures.map((entry) => entry.failure), [
    { category: "validation", retryable: false },
    { category: "validation", retryable: false }
  ]);
}

async function verifyRecoveryGates() {
  const now = "2026-08-14T00:00:00.000Z";
  const batch = (projectId, samples, overrides = {}) => ({
    id: `batch-${projectId}`,
    projectId,
    smokeSampleId: `${projectId}-smoke`,
    smokeApprovedAt: "2026-08-13T23:00:00.000Z",
    samples,
    ...overrides
  });
  const database = {
    visualAnnotationSamples: [],
    referenceAssets: [],
    developmentVisualPrefillBatches: [
      batch("smoke-pending", [{ sampleId: "smoke-pending-smoke", state: "pending" }]),
      batch("smoke-expired", [{ sampleId: "smoke-expired-smoke", state: "running", leaseExpiresAt: now }]),
      batch("awaiting-approval", [{ sampleId: "awaiting-approval-smoke", state: "ready" }]),
      batch("remaining-pending", [{ sampleId: "remaining-pending-smoke", state: "ready" }, { sampleId: "remaining-pending-2", state: "pending" }], { remainingApprovedAt: now }),
      batch("remaining-expired", [{ sampleId: "remaining-expired-smoke", state: "ready" }, { sampleId: "remaining-expired-2", state: "running", leaseExpiresAt: "2026-08-13T23:59:59.999Z" }], { remainingApprovedAt: now }),
      batch("active-lease", [{ sampleId: "active-lease-smoke", state: "running", leaseExpiresAt: "2026-08-14T00:00:00.001Z" }]),
      batch("failed", [{ sampleId: "failed-smoke", state: "failed" }]),
      batch("reported", [{ sampleId: "reported-smoke", state: "pending" }], { reportId: "report-1" })
    ]
  };
  const harness = createServiceHarness();
  const runner = createDevelopmentVisualPrefillRunner({
    service: harness.service,
    readDatabase: async () => database,
    analyzeVisualAnnotation: async () => { throw new Error("unexpected analysis"); },
    clock: () => new Date(now)
  });

  const recovered = await runner.recoverInterruptedBatches();
  assert.deepEqual(recovered, ["smoke-pending", "smoke-expired", "remaining-pending", "remaining-expired"]);
  assert.deepEqual(harness.claimCalls, [
    "smoke-pending", "smoke-expired", "remaining-pending", "remaining-expired"
  ], "recovery must skip second-approval waits, active leases, terminal failures, and reports");
}

async function verifyStartupRecoveryUsesSharedSingleton() {
  const storagePath = require.resolve("../repositories/storageRepository");
  const authPath = require.resolve("../services/authService");
  const generationRunnerPath = require.resolve("../services/generationRunner");
  const imageProcessingRunnerPath = require.resolve("../services/imageProcessingRunner");
  const indexPath = require.resolve("../index");
  const storage = require(storagePath);
  const auth = require(authPath);
  const originalGenerationRunner = require(generationRunnerPath);
  const originalImageProcessingRunner = require(imageProcessingRunnerPath);
  const originalRecovery = developmentVisualPrefillRunner.recoverInterruptedBatches;
  const calls = [];
  try {
    require.cache[storagePath].exports = { ...storage, ensureDatabase: async () => { calls.push("database"); } };
    require.cache[authPath].exports = { ...auth, ensureDefaultUser: async () => { calls.push("user"); } };
    require.cache[generationRunnerPath].exports = { recoverInterruptedJobs: async () => { calls.push("generation"); } };
    require.cache[imageProcessingRunnerPath].exports = { recoverInterruptedJobs: async () => { calls.push("image-processing"); } };
    developmentVisualPrefillRunner.recoverInterruptedBatches = async () => { calls.push("development-visual-prefill"); };
    delete require.cache[indexPath];
    await require(indexPath).ready;
    assert.deepEqual(calls, ["database", "user", "generation", "image-processing", "development-visual-prefill"],
      "startup must recover the shared development runner after existing recovery work");
  } finally {
    require.cache[storagePath].exports = storage;
    require.cache[authPath].exports = auth;
    require.cache[generationRunnerPath].exports = originalGenerationRunner;
    require.cache[imageProcessingRunnerPath].exports = originalImageProcessingRunner;
    developmentVisualPrefillRunner.recoverInterruptedBatches = originalRecovery;
    delete require.cache[indexPath];
  }
}

async function main() {
  assert.equal(typeof developmentVisualPrefillRunner?.wake, "function", "the shared singleton must be exported for HTTP consumers");
  await verifySequentialWakeAndSafeInputs();
  await verifyUnsafeRecordsFailBeforeAnalysis();
  await verifyRecoveryGates();
  await verifyStartupRecoveryUsesSharedSingleton();
  console.log(JSON.stringify({ ok: true, cases: 19, sequential: true, sanitized: true, recovery: true }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
