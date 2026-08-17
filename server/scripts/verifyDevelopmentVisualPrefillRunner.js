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
          code: "INCOMPLETE_RESPONSE",
          finishReason: "length",
          providerRequestId: "request-safe-1",
          providerCallCount: 2,
          responseKeys: ["code", "data"],
          rawResponse: "secret provider payload",
          apiKey: "secret credential",
          unrestricted: "SECRET unrestricted"
        });
      }
      return validResult;
    } finally {
      active -= 1;
    }
  };
  const runner = createDevelopmentVisualPrefillRunner({
    env: { NODE_ENV: "development" },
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
    failure: {
      category: "invalid_response",
      retryable: true,
      code: "INCOMPLETE_RESPONSE",
      finishReason: "length",
      providerRequestId: "request-safe-1",
      providerCallCount: 2,
      responseKeys: ["code", "data"]
    }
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

async function verifyWakeAtDrainBoundaryIsNotLost() {
  const database = {
    visualAnnotationSamples: [
      sample("boundary-1", "boundary-asset-1"),
      sample("boundary-2", "boundary-asset-2")
    ],
    referenceAssets: [
      { id: "boundary-asset-1", objectKey: "private/boundary-1.png", mimeType: "image/png" },
      { id: "boundary-asset-2", objectKey: "private/boundary-2.png", mimeType: "image/png" }
    ],
    developmentVisualPrefillBatches: []
  };
  const claims = [{ projectId: "project-1", sampleId: "boundary-1", claimId: "boundary-claim-1" }];
  const completions = [];
  let boundaryReached = false;
  let boundaryWake;
  let runner;
  const service = {
    async claimNext() {
      if (claims.length) return claims.shift();
      if (!boundaryReached) {
        boundaryReached = true;
        claims.push({ projectId: "project-1", sampleId: "boundary-2", claimId: "boundary-claim-2" });
        queueMicrotask(() => { boundaryWake = runner.wake("project-1"); });
      }
      return null;
    },
    async completeClaim(value) { completions.push(value.sampleId); },
    async failClaim(error) { throw error; }
  };
  runner = createDevelopmentVisualPrefillRunner({
    env: { NODE_ENV: "development" },
    service,
    readDatabase: async () => database,
    analyzeVisualAnnotation: async () => ({ values: [], repaired: false, provenance: {} })
  });

  const firstWake = runner.wake("project-1");
  await firstWake;
  assert.strictEqual(boundaryWake, firstWake, "the boundary wake must retain the shared in-flight promise");
  assert.deepEqual(completions, ["boundary-1", "boundary-2"], "work queued at the final-null boundary must be drained without another wake");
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
    env: { NODE_ENV: "development" },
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
    env: { NODE_ENV: "development" },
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

async function verifyActiveLeaseIsRecoveredAtExpiry() {
  let nowMs = Date.parse("2026-08-14T00:00:00.000Z");
  const leaseExpiresAt = new Date(nowMs + 25).toISOString();
  const timers = [];
  const database = {
    visualAnnotationSamples: [sample("leased-smoke", "leased-asset")],
    referenceAssets: [{ id: "leased-asset", objectKey: "private/leased.png", mimeType: "image/png" }],
    developmentVisualPrefillBatches: [{
      id: "leased-batch",
      projectId: "project-1",
      smokeSampleId: "leased-smoke",
      smokeApprovedAt: new Date(nowMs - 1000).toISOString(),
      samples: [{ sampleId: "leased-smoke", state: "running", leaseExpiresAt }]
    }]
  };
  const harness = createServiceHarness({
    "project-1": [{ projectId: "project-1", sampleId: "leased-smoke", claimId: "recovered-claim" }]
  });
  const runner = createDevelopmentVisualPrefillRunner({
    env: { NODE_ENV: "development" },
    service: harness.service,
    readDatabase: async () => database,
    analyzeVisualAnnotation: async () => ({ values: [], repaired: false, provenance: {} }),
    clock: () => new Date(nowMs),
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, cleared: false, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => { timer.cleared = true; }
  });

  await runner.recoverInterruptedBatches();
  assert.deepEqual(harness.claimCalls, [], "an active lease must not be claimed before expiry");
  assert.equal(timers.length, 1, "an active approved lease must receive a future recovery trigger");
  assert.equal(timers[0].delay, 25);

  nowMs += 25;
  await timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.completions.map((entry) => entry.sampleId), ["leased-smoke"], "the scheduled recovery must claim the sample at lease expiry");
}

async function verifyProductionEnvironmentCannotDispatchOrSchedule() {
  const counts = { reads: 0, claims: 0, analyses: 0, completions: 0, timers: 0 };
  let claimAvailable = true;
  const approvedPendingDatabase = {
    visualAnnotationSamples: [sample("production-smoke", "production-asset")],
    referenceAssets: [{ id: "production-asset", objectKey: "private/production.png", mimeType: "image/png" }],
    developmentVisualPrefillBatches: [{
      id: "production-batch",
      projectId: "project-1",
      smokeSampleId: "production-smoke",
      smokeApprovedAt: "2026-08-14T00:00:00.000Z",
      samples: [{ sampleId: "production-smoke", state: "pending" }]
    }]
  };
  const runner = createDevelopmentVisualPrefillRunner({
    env: { NODE_ENV: "production" },
    service: {
      async claimNext() {
        counts.claims += 1;
        if (!claimAvailable) return null;
        claimAvailable = false;
        return { projectId: "project-1", sampleId: "production-smoke", claimId: "production-claim" };
      },
      async completeClaim() { counts.completions += 1; },
      async failClaim(error) { throw error; }
    },
    readDatabase: async () => { counts.reads += 1; return approvedPendingDatabase; },
    analyzeVisualAnnotation: async () => { counts.analyses += 1; return { values: [] }; },
    setTimeout: () => { counts.timers += 1; return { unref() {} }; }
  });

  await runner.wake("project-1");
  assert.deepEqual(await runner.recoverInterruptedBatches(), []);
  assert.deepEqual(counts, { reads: 0, claims: 0, analyses: 0, completions: 0, timers: 0 },
    "production runner entry points must not claim work, inspect private assets, call the analyzer, or schedule recovery");
}

async function verifyFireAndForgetOwnsInfrastructureRejection() {
  const unhandled = [];
  const backgroundErrors = [];
  const onUnhandled = (error) => { unhandled.push(error); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const runner = createDevelopmentVisualPrefillRunner({
      env: { NODE_ENV: "development" },
      service: {
        async claimNext() { throw new Error("secret database diagnostics"); },
        async completeClaim() {},
        async failClaim() {}
      },
      readDatabase: async () => ({ visualAnnotationSamples: [], referenceAssets: [] }),
      analyzeVisualAnnotation: async () => ({ values: [] }),
      onError: (summary) => {
        backgroundErrors.push(summary);
        throw new Error("observer callback failed");
      }
    });
    runner.wake("project-1");
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, [], "ignored wake promises must retain an internal rejection owner");
  assert.deepEqual(backgroundErrors, [{
    projectId: "project-1",
    phase: "run",
    failure: { category: "unknown", retryable: false }
  }], "background reporting must receive only a sanitized infrastructure-failure summary");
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
  const originalNodeEnv = process.env.NODE_ENV;
  const calls = [];
  const recoveryDatabase = {
    visualAnnotationSamples: [sample("startup-smoke", "startup-asset")],
    referenceAssets: [{ id: "startup-asset", objectKey: "private/startup.png", mimeType: "image/png" }],
    developmentVisualPrefillBatches: [{
      id: "startup-batch",
      projectId: "project-1",
      smokeSampleId: "startup-smoke",
      smokeApprovedAt: "2026-08-14T00:00:00.000Z",
      samples: [{ sampleId: "startup-smoke", state: "pending" }]
    }]
  };
  const recoveryService = createServiceHarness({
    "project-1": [{ projectId: "project-1", sampleId: "startup-smoke", claimId: "startup-claim" }]
  });
  let releaseAnalysis;
  let analysisStarted = false;
  const analysisBlocked = new Promise((resolve) => { releaseAnalysis = resolve; });
  const backgroundRunner = createDevelopmentVisualPrefillRunner({
    env: { NODE_ENV: "development" },
    service: recoveryService.service,
    readDatabase: async () => recoveryDatabase,
    analyzeVisualAnnotation: async () => {
      analysisStarted = true;
      await analysisBlocked;
      return { values: [], repaired: false, provenance: {} };
    }
  });
  let readinessTimeout;
  try {
    process.env.NODE_ENV = "development";
    require.cache[storagePath].exports = { ...storage, ensureDatabase: async () => { calls.push("database"); } };
    require.cache[authPath].exports = { ...auth, ensureDefaultUser: async () => { calls.push("user"); } };
    require.cache[generationRunnerPath].exports = { recoverInterruptedJobs: async () => { calls.push("generation"); } };
    require.cache[imageProcessingRunnerPath].exports = { recoverInterruptedJobs: async () => { calls.push("image-processing"); } };
    developmentVisualPrefillRunner.recoverInterruptedBatches = async () => {
      calls.push("development-visual-prefill");
      return backgroundRunner.recoverInterruptedBatches();
    };
    delete require.cache[indexPath];
    await Promise.race([
      require(indexPath).ready,
      new Promise((_, reject) => {
        readinessTimeout = setTimeout(() => reject(new Error("startup readiness waited for provider drain")), 50);
      })
    ]);
    assert.deepEqual(calls, ["database", "user", "generation", "image-processing", "development-visual-prefill"],
      "startup must recover the shared development runner after existing recovery work");
    assert.equal(analysisStarted, true, "startup recovery must dispatch provider work before readiness resolves");
  } finally {
    clearTimeout(readinessTimeout);
    releaseAnalysis();
    await new Promise((resolve) => setImmediate(resolve));
    require.cache[storagePath].exports = storage;
    require.cache[authPath].exports = auth;
    require.cache[generationRunnerPath].exports = originalGenerationRunner;
    require.cache[imageProcessingRunnerPath].exports = originalImageProcessingRunner;
    developmentVisualPrefillRunner.recoverInterruptedBatches = originalRecovery;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    delete require.cache[indexPath];
  }
}

async function verifyProductionStartupSkipsDevelopmentRecovery() {
  const storagePath = require.resolve("../repositories/storageRepository");
  const authPath = require.resolve("../services/authService");
  const generationRunnerPath = require.resolve("../services/generationRunner");
  const imageProcessingRunnerPath = require.resolve("../services/imageProcessingRunner");
  const runtimeConfigPath = require.resolve("../config/validateRuntimeConfig");
  const indexPath = require.resolve("../index");
  const storage = require(storagePath);
  const auth = require(authPath);
  const originalGenerationRunner = require(generationRunnerPath);
  const originalImageProcessingRunner = require(imageProcessingRunnerPath);
  const runtimeConfig = require(runtimeConfigPath);
  const originalRecovery = developmentVisualPrefillRunner.recoverInterruptedBatches;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSessionSecret = process.env.SESSION_SECRET;
  const calls = [];
  try {
    process.env.NODE_ENV = "production";
    process.env.SESSION_SECRET = "production-startup-prefill-test-secret";
    require.cache[storagePath].exports = { ...storage, ensureDatabase: async () => { calls.push("database"); } };
    require.cache[authPath].exports = { ...auth, ensureDefaultUser: async () => { calls.push("user"); } };
    require.cache[generationRunnerPath].exports = { recoverInterruptedJobs: async () => { calls.push("generation"); } };
    require.cache[imageProcessingRunnerPath].exports = { recoverInterruptedJobs: async () => { calls.push("image-processing"); } };
    require.cache[runtimeConfigPath].exports = { ...runtimeConfig, assertRuntimeConfig: () => ({ warnings: [] }) };
    developmentVisualPrefillRunner.recoverInterruptedBatches = async () => {
      calls.push("development-visual-prefill");
      return ["approved-pending-project"];
    };
    delete require.cache[indexPath];
    await require(indexPath).ready;
    assert.deepEqual(calls, ["database", "user", "generation", "image-processing"],
      "production startup must not enter development prefill recovery even when approved pending work may exist");
  } finally {
    require.cache[storagePath].exports = storage;
    require.cache[authPath].exports = auth;
    require.cache[generationRunnerPath].exports = originalGenerationRunner;
    require.cache[imageProcessingRunnerPath].exports = originalImageProcessingRunner;
    require.cache[runtimeConfigPath].exports = runtimeConfig;
    developmentVisualPrefillRunner.recoverInterruptedBatches = originalRecovery;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    delete require.cache[indexPath];
  }
}

async function main() {
  assert.equal(typeof developmentVisualPrefillRunner?.wake, "function", "the shared singleton must be exported for HTTP consumers");
  await verifySequentialWakeAndSafeInputs();
  await verifyWakeAtDrainBoundaryIsNotLost();
  await verifyUnsafeRecordsFailBeforeAnalysis();
  await verifyRecoveryGates();
  await verifyActiveLeaseIsRecoveredAtExpiry();
  await verifyProductionEnvironmentCannotDispatchOrSchedule();
  await verifyFireAndForgetOwnsInfrastructureRejection();
  await verifyStartupRecoveryUsesSharedSingleton();
  await verifyProductionStartupSkipsDevelopmentRecovery();
  console.log(JSON.stringify({ ok: true, cases: 29, sequential: true, sanitized: true, recovery: true, productionGuard: true }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
