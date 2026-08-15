const assert = require("node:assert/strict");
const { createVisualResearchObservationAdapter } = require("../agents/visualResearchObservationAdapter");
const { createVisualResearchService } = require("../services/visualResearchService");
const { createVisualResearchRunner, scheduleVisualResearchRecovery } = require("../services/visualResearchRunner");
const { createVisualResearchSynthesisTransport } = require("../agents/visualResearchSynthesisTransport");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { providerContract: buildProviderContract, quoteDigest, quotePayload } = require("../visualResearch/providerQuote");
const { createVisualResearchSynthesizer } = require("../visualResearch/synthesizer");

const now = "2026-08-14T00:00:00.000Z";
const approval = { approvedBy: "owner-1", approvedAt: now, provider: "mock", requestedModel: "vision-test" };
function confirmedQuote(run, id, phase, operations, consumed, sampleId = null) {
  const payload = quotePayload({
    run,
    phase,
    sampleId,
    operations,
    createdAt: now,
    expiresAt: "2026-08-14T00:15:00.000Z"
  });
  return {
    id,
    ...payload,
    digest: quoteDigest(payload, id),
    observationDigest: "a".repeat(64),
    confirmedBy: "owner-1",
    confirmedAt: now,
    consumed
  };
}

function sourceSample(sampleId, projectId = "project-1") {
  return {
    id: sampleId,
    projectId,
    sampleId: `manifest-${sampleId}`,
    referenceAssetId: `asset-${sampleId}`,
    manifestSample: {
      normalizedCategory: "face",
      slot: "hero",
      productFamily: "serum",
      suiteId: "suite-1",
      suiteRole: "primary"
    },
    contextFlags: { hasCopy: false, hasPerson: true, hasProps: false, isComparison: false, isSkuSeries: false }
  };
}

function storedSample(sampleId, status, extra = {}) {
  return {
    sampleId,
    manifestSampleId: `manifest-${sampleId}`,
    referenceAssetId: `asset-${sampleId}`,
    status,
    attempts: status === "running" ? 1 : 0,
    ...extra
  };
}

function runFixture(id, samples, approvals = { smoke: approval, remaining: approval }, projectId = "project-1") {
  const run = {
    id,
    projectId,
    ownerUserId: "owner-1",
    researchQuestion: "Extract reusable hero-image rules.",
    status: "analyzing_remaining",
    manifestDigest: `manifest-digest-${id}`,
    model: buildProviderContract({
      roleConfig: { provider: "mock", model: "vision-test" },
      observationCostCny: 0,
      synthesisCostCny: 0,
      manifestDigest: `manifest-digest-${id}`,
      ontologyVersion: VISUAL_ONTOLOGY_VERSION,
      analysisContractVersion: "visual-research-observation-v1",
      researchQuestion: "Extract reusable hero-image rules."
    }),
    approvals,
    quotes: [],
    samples,
    synthesis: null,
    decisions: [],
    createdBy: "owner-1",
    createdAt: now,
    updatedAt: now
  };
  if (approvals.smoke?.provider === "mock" && approvals.smoke?.requestedModel === "vision-test") {
    const consumed = samples[0]?.status === "pending" || samples[0]?.status === "waiting" ? 0 : 1;
    run.quotes.push(confirmedQuote(run, `${id}-smoke`, "smoke", { observation: 1, synthesis: 0 }, { observation: consumed, synthesis: 0 }));
  }
  if (approvals.remaining?.provider === "mock" && approvals.remaining?.requestedModel === "vision-test") {
    const remainingSamples = samples.slice(1);
    const consumed = remainingSamples.filter((sample) => !["pending", "waiting"].includes(sample.status)).length;
    run.quotes.push(confirmedQuote(
      run,
      `${id}-completion`,
      "completion",
      { observation: remainingSamples.length, synthesis: 1 },
      { observation: consumed, synthesis: 0 }
    ));
  }
  samples.filter((sample) => sample.quotePhase === "observation_retry").forEach((sample) => {
    run.quotes.push(confirmedQuote(
      run,
      `${id}-${sample.sampleId}-retry`,
      "observation_retry",
      { observation: 1, synthesis: 0 },
      { observation: 0, synthesis: 0 },
      sample.sampleId
    ));
  });
  return run;
}

function observationPayload(task) {
  return {
    schemaVersion: "visual-research-observation-v1",
    sampleId: task.sampleId,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    openDescription: `Direct visual observation for ${task.sampleId}.`,
    values: task.fields.map(({ fieldId }) => ({ fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [] })),
    anomalies: [],
    modelMeta: {
      provider: "ignored-model-meta",
      requestedModel: "ignored-model-meta",
      resolvedModel: "ignored-model-meta",
      latencyMs: 0,
      usage: { totalTokens: 0 }
    }
  };
}

async function verifyLegacyQuoteNotConsumed() {
  const manifestDigest = "9".repeat(64);
  const researchQuestion = "Do not spend an old undisclosed allowance.";
  const legacyModel = {
    provider: "mock",
    requestedModel: "vision-test",
    observationCostCny: 0,
    synthesisCostCny: 0
  };
  legacyModel.contractDigest = contentDigest({
    provider: legacyModel.provider,
    requestedModel: legacyModel.requestedModel,
    observationCostCny: legacyModel.observationCostCny,
    synthesisCostCny: legacyModel.synthesisCostCny,
    manifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: "visual-research-observation-v1",
    researchQuestion
  });
  const canonicalModel = buildProviderContract({
    roleConfig: { provider: "mock", model: "vision-test" },
    observationCostCny: 0,
    synthesisCostCny: 0,
    manifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: "visual-research-observation-v1",
    researchQuestion
  });
  const run = {
    id: "legacy-quote-runner-run",
    projectId: "legacy-quote-project",
    ownerUserId: "owner-1",
    researchQuestion,
    status: "analyzing_smoke",
    manifestDigest,
    model: legacyModel,
    approvals: { smoke: { ...approval, quoteDigest: "legacy-runner-quote" }, remaining: null },
    quotes: [],
    samples: [storedSample("legacy-quote-sample", "pending")],
    synthesis: null,
    decisions: [],
    createdBy: "owner-1",
    createdAt: now,
    updatedAt: now
  };
  const oldPayload = {
    phase: "smoke",
    sampleId: null,
    provider: "mock",
    requestedModel: "vision-test",
    providerContractDigest: canonicalModel.contractDigest,
    operations: { observation: 1, synthesis: 0 },
    totalCalls: 1,
    observationCostCny: 0,
    synthesisCostCny: 0,
    estimatedCostCny: 0,
    createdAt: now,
    expiresAt: "2026-08-14T00:15:00.000Z"
  };
  const quoteId = "legacy-runner-quote";
  run.quotes.push({
    id: quoteId,
    ...oldPayload,
    digest: quoteDigest(oldPayload, quoteId),
    observationDigest: "0".repeat(64),
    confirmedBy: "owner-1",
    confirmedAt: now,
    consumed: { observation: 0, synthesis: 0 }
  });
  run.approvals.smoke.quoteDigest = run.quotes[0].digest;

  let compatibilityDb = {
    visualResearchRuns: [run],
    visualAnnotationSamples: [sourceSample("legacy-quote-sample", "legacy-quote-project")],
    referenceAssets: [{ id: "asset-legacy-quote-sample", ownerUserId: "owner-1", mimeType: "image/png" }]
  };
  const readDatabase = async () => compatibilityDb;
  const service = createVisualResearchService({
    readDatabase,
    updateDatabase: async (updater) => { compatibilityDb = await updater(compatibilityDb); return compatibilityDb; },
    clock: () => new Date(now)
  });
  let fakeProviderCalls = 0;
  let claimAttempts = 0;
  const runner = createVisualResearchRunner({
    service: {
      ...service,
      async claimNextObservation(runId) {
        claimAttempts += 1;
        if (claimAttempts > 2) throw new Error("audit-only quote created a runner claim loop");
        return service.claimNextObservation(runId);
      }
    },
    readDatabase,
    observationAdapter: {
      async analyzeVisualResearchImage(input) {
        fakeProviderCalls += 1;
        return observationPayload(input.task);
      }
    },
    synthesizer: { synthesizeVisualResearch: async () => assert.fail("legacy quote must not reach synthesis") },
    assetToDataUrl: async () => "data:image/png;base64,aW1hZ2U=",
    providerConfigForRun: () => ({ provider: "mock", model: "vision-test" }),
    clock: () => new Date(now)
  });
  await runner.wake(run.id);
  assert.equal(claimAttempts, 1, "an audit-only legacy quote cannot keep recovery spinning");
  assert.equal(fakeProviderCalls, 0, "an audit-only legacy quote never reaches the provider adapter");
  assert.equal(compatibilityDb.visualResearchRuns[0].quotes[0].consumed.observation, 0);
  assert.equal(compatibilityDb.visualResearchRuns[0].samples[0].status, "pending");
}

async function main() {
  let detachedRecoveryCalls = 0;
  const scheduled = scheduleVisualResearchRecovery({
    recover: () => {
      detachedRecoveryCalls += 1;
      return new Promise(() => undefined);
    },
    onError: () => assert.fail("a pending recovery must not report an error")
  });
  assert.equal(scheduled, undefined, "background visual-research recovery returns synchronously");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(detachedRecoveryCalls, 1);
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  process.env.VISUAL_ANALYZER_MODEL = "vision-test";
  await verifyLegacyQuoteNotConsumed();
  let structuredTransportCalls = 0;
  let structuredRequest;
  const synthesisTransport = createVisualResearchSynthesisTransport({
    proxyPreflight: async () => undefined,
    fetchImpl: async (url, options) => {
      structuredTransportCalls += 1;
      structuredRequest = { url, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          model: "synthesis-resolved",
          choices: [{
            finish_reason: "stop",
            message: { content: JSON.stringify({ schemaVersion: "visual-research-synthesis-v1", summary: "Structured synthesis response.", clusters: [], outliers: [], rules: [] }) }
          }]
        })
      };
    }
  });
  const structuredResult = await synthesisTransport.requestStructuredText({
    task: { kind: "visual_research_synthesis", samples: [] },
    providerConfig: { provider: "test-provider", baseUrl: "https://provider.example/v1", apiKey: "test-key", model: "synthesis-test", path: "/chat/completions" }
  });
  assert.equal(structuredTransportCalls, 1, "configured synthesis uses one injected structured-text transport call");
  assert.equal(structuredRequest.url, "https://provider.example/v1/chat/completions");
  assert.equal(structuredRequest.body.model, "synthesis-test");
  assert.equal(JSON.parse(structuredRequest.body.messages[1].content).kind, "visual_research_synthesis");
  assert.equal(structuredResult.data.summary, "Structured synthesis response.");
  const mainSampleIds = ["sample-1", "sample-2", "sample-3"];
  const smokeSampleIds = ["smoke-1", "smoke-2", "smoke-3"];
  const recoverySampleIds = ["recovery-pending", "recovery-expired", "recovery-unapproved"];
  const digestSampleIds = ["digest-1", "digest-2"];
  const allSampleIds = [...mainSampleIds, ...smokeSampleIds, ...recoverySampleIds, ...digestSampleIds];
  let db = {
    visualResearchRuns: [
      runFixture("run-1", mainSampleIds.map((sampleId) => storedSample(sampleId, "pending"))),
      runFixture("run-smoke", smokeSampleIds.map((sampleId, index) => storedSample(sampleId, index < 2 ? "pending" : "waiting")), { smoke: approval, remaining: null }, "project-smoke"),
      runFixture("run-recovery-pending", [storedSample("recovery-pending", "pending")], undefined, "project-recovery-pending"),
      runFixture("run-recovery-expired", [storedSample("recovery-expired", "running", {
        quotePhase: "observation_retry",
        claim: { claimId: "interrupted-claim", claimedAt: "2026-08-13T23:00:00.000Z", leaseExpiresAt: "2026-08-13T23:05:00.000Z" }
      })], undefined, "project-recovery-expired"),
      runFixture("run-recovery-unapproved", [storedSample("recovery-unapproved", "pending")], { smoke: null, remaining: null }, "project-recovery-unapproved")
    ],
    visualAnnotationSamples: [
      ...mainSampleIds.map((sampleId) => sourceSample(sampleId)),
      ...smokeSampleIds.map((sampleId) => sourceSample(sampleId, "project-smoke")),
      sourceSample("recovery-pending", "project-recovery-pending"),
      sourceSample("recovery-expired", "project-recovery-expired"),
      sourceSample("recovery-unapproved", "project-recovery-unapproved"),
      ...digestSampleIds.map((sampleId) => sourceSample(sampleId, "project-digest"))
    ],
    referenceAssets: allSampleIds.map((sampleId) => ({
      id: `asset-${sampleId}`,
      ownerUserId: "owner-1",
      objectKey: `private/visual-research/${sampleId}.png`,
      mimeType: "image/png"
    }))
  };
  const readDatabase = async () => db;
  const updateDatabase = async (updater) => {
    db = await updater(db);
    return db;
  };
  let idCounter = 0;
  const service = createVisualResearchService({
    readDatabase,
    updateDatabase,
    createId: (prefix) => `${prefix}-${++idCounter}`,
    clock: () => new Date(now)
  });

  const transportCalls = [];
  const activeByRun = new Map();
  const maxActiveByRun = new Map();
  let sample2Failures = 0;
  const observationAdapter = createVisualResearchObservationAdapter({
    requestVisionContract: async (request) => {
      const runId = request.assets[0].runId;
      const active = (activeByRun.get(runId) || 0) + 1;
      activeByRun.set(runId, active);
      maxActiveByRun.set(runId, Math.max(maxActiveByRun.get(runId) || 0, active));
      transportCalls.push({ runId, sampleId: request.task.sampleId, asset: request.assets[0] });
      try {
        await new Promise((resolve) => setImmediate(resolve));
        if (request.task.sampleId === "sample-2" && sample2Failures++ === 0) {
          throw Object.assign(new Error("upstream body with private diagnostics"), { category: "invalid_response", retryable: true });
        }
        return {
          data: observationPayload(request.task),
          meta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 4, usage: { totalTokens: 7 } }
        };
      } finally {
        activeByRun.set(runId, active - 1);
      }
    },
    clock: () => new Date(now)
  });

  let synthesisCalls = 0;
  const synthesizer = createVisualResearchSynthesizer({
    requestStructuredText: async (request) => {
      synthesisCalls += 1;
      const sampleIds = new Set(request.task.samples.map(({ sampleId }) => sampleId));
      const run = db.visualResearchRuns.find((item) => item.samples.some(({ sampleId }) => sampleIds.has(sampleId)));
      assert.ok(run.samples.every((sample) => !["pending", "running", "waiting"].includes(sample.status)), "synthesis waits for terminal observation states");
      return {
        data: {
          schemaVersion: "visual-research-synthesis-v1",
          summary: "Ready observations were synthesized after the approved batch reached terminal states.",
          clusters: [],
          outliers: [],
          rules: []
        }
      };
    }
  });

  const resolvedAssetIds = [];
  const providerConfigs = [];
  const runner = createVisualResearchRunner({
    service,
    observationAdapter: {
      analyzeVisualResearchImage: (input) => {
        providerConfigs.push(input.providerConfig);
        return observationAdapter.analyzeVisualResearchImage(input);
      }
    },
    synthesizer,
    readDatabase,
    assetToDataUrl: async (asset) => {
      resolvedAssetIds.push(asset.id);
      return `data:${asset.mimeType};base64,aW1hZ2U=`;
    },
    clock: () => new Date(now)
  });

  const firstWake = runner.wake("run-1");
  const duplicateWake = runner.wake("run-1");
  assert.strictEqual(duplicateWake, firstWake, "concurrent wakes share one in-flight promise per run");
  await firstWake;

  let mainRun = await service.getRunInternal("run-1");
  assert.equal(maxActiveByRun.get("run-1"), 1, "one run never analyzes observations concurrently");
  assert.deepEqual(mainRun.samples.map(({ status }) => status), ["ready", "failed", "ready"]);
  assert.equal(mainRun.samples[1].failure.category, "invalid_response");
  assert.equal(mainRun.samples[1].failure.retryable, true);
  assert.equal(JSON.stringify(mainRun.samples[1].failure).includes("upstream body"), false, "raw upstream failure content is not persisted");
  assert.equal(synthesisCalls, 1, "one stable terminal observation snapshot is synthesized once");
  const firstObservation = structuredClone(mainRun.samples[0].observation);

  const mainRetryQuote = await service.getOperationQuote({ runId: "run-1", phase: "observation_retry", sampleId: "sample-2", actor: { id: "owner-1", role: "user" } });
  await service.retryObservation({
    runId: "run-1", sampleId: "sample-2", confirm: true, quoteDigest: mainRetryQuote.digest,
    actor: { id: "owner-1", role: "user" }
  });
  await runner.wake("run-1");
  const mainSynthesisRetryQuote = await service.getOperationQuote({ runId: "run-1", phase: "synthesis_retry", actor: { id: "owner-1", role: "user" } });
  await service.retrySynthesis({
    runId: "run-1", confirm: true, quoteDigest: mainSynthesisRetryQuote.digest,
    actor: { id: "owner-1", role: "user" }
  });
  await runner.wake("run-1");
  mainRun = await service.getRunInternal("run-1");
  assert.deepEqual(mainRun.samples.map(({ status }) => status), ["ready", "ready", "ready"]);
  assert.deepEqual(mainRun.samples[0].observation, firstObservation, "retrying one failure preserves prior successful observations");
  assert.deepEqual(
    transportCalls.filter(({ runId }) => runId === "run-1").map(({ sampleId }) => sampleId),
    ["sample-1", "sample-2", "sample-3", "sample-2"],
    "only the failed sample is analyzed again"
  );
  assert.equal(synthesisCalls, 2, "retry invalidates and regenerates synthesis once for the new observation snapshot");

  const digestObservation = { ...structuredClone(firstObservation), sampleId: "digest-1", openDescription: "Direct visual observation for digest-1." };
  db = {
    ...db,
    visualResearchRuns: [...db.visualResearchRuns, runFixture("run-digest", [
      { ...storedSample("digest-1", "ready"), observation: digestObservation },
      { ...storedSample("digest-2", "failed"), failure: { category: "invalid_response", retryable: true } }
    ], undefined, "project-digest")]
  };
  let digestSynthesisCalls = 0;
  const digestSynthesizer = createVisualResearchSynthesizer({
    requestStructuredText: async () => {
      digestSynthesisCalls += 1;
      if (digestSynthesisCalls === 1) {
        const quote = await service.getOperationQuote({
          runId: "run-digest", phase: "observation_retry", sampleId: "digest-2", actor: { id: "owner-1", role: "user" }
        });
        await service.retryObservation({
          runId: "run-digest", sampleId: "digest-2", confirm: true, quoteDigest: quote.digest,
          actor: { id: "owner-1", role: "user" }
        });
      }
      return {
        data: {
          schemaVersion: "visual-research-synthesis-v1",
          summary: "The current digest was synthesized only after the retry reached a terminal state.",
          clusters: [],
          outliers: [],
          rules: []
        }
      };
    }
  });
  const digestRunner = createVisualResearchRunner({
    service,
    observationAdapter,
    synthesizer: digestSynthesizer,
    readDatabase,
    assetToDataUrl: async (asset) => {
      resolvedAssetIds.push(asset.id);
      return `data:${asset.mimeType};base64,aW1hZ2U=`;
    },
    clock: () => new Date(now)
  });
  await digestRunner.wake("run-digest");
  await digestRunner.wake("run-digest");
  const digestSynthesisRetryQuote = await service.getOperationQuote({ runId: "run-digest", phase: "synthesis_retry", actor: { id: "owner-1", role: "user" } });
  await service.retrySynthesis({
    runId: "run-digest", confirm: true, quoteDigest: digestSynthesisRetryQuote.digest,
    actor: { id: "owner-1", role: "user" }
  });
  await digestRunner.wake("run-digest");
  const digestRun = await service.getRunInternal("run-digest");
  assert.deepEqual(digestRun.samples.map(({ status }) => status), ["ready", "ready"], "a retry created during synthesis is claimed by the existing wake loop");
  assert.ok(digestRun.synthesis, "stale synthesis is discarded and the new terminal digest is synthesized");
  assert.equal(digestSynthesisCalls, 2, "the changed observation digest is synthesized exactly once after retry completion");

  const saveRaceReadyObservation = { ...structuredClone(firstObservation), sampleId: "save-race-ready", openDescription: "Direct visual observation for save-race-ready." };
  db = {
    ...db,
    visualResearchRuns: [...db.visualResearchRuns, runFixture("run-save-race", [
      { ...storedSample("save-race-ready", "ready"), observation: saveRaceReadyObservation },
      { ...storedSample("save-race-failed", "failed"), failure: { category: "invalid_response", retryable: false } }
    ], undefined, "project-save-race")],
    visualAnnotationSamples: [...db.visualAnnotationSamples,
      sourceSample("save-race-ready", "project-save-race"),
      sourceSample("save-race-failed", "project-save-race")]
  };
  let saveRaceSynthesisCalls = 0;
  let saveRaceMutations = 0;
  const saveRaceSynthesizer = createVisualResearchSynthesizer({
    requestStructuredText: async () => {
      saveRaceSynthesisCalls += 1;
      return {
        data: {
          schemaVersion: "visual-research-synthesis-v1",
          summary: saveRaceSynthesisCalls === 1 ? "Stale pre-exclusion synthesis." : "Current post-exclusion synthesis.",
          clusters: [],
          outliers: [],
          rules: []
        }
      };
    }
  });
  const saveRaceRunner = createVisualResearchRunner({
    service: {
      ...service,
      completeSynthesis: async (input) => {
        if (saveRaceMutations++ === 0) {
          await service.excludeObservation({ runId: "run-save-race", sampleId: "save-race-failed", reason: "Excluded during compare-and-save race", actor: { id: "owner-1", role: "user" } });
        }
        return service.completeSynthesis(input);
      }
    },
    observationAdapter,
    synthesizer: saveRaceSynthesizer,
    readDatabase,
    assetToDataUrl: async () => "data:image/png;base64,aW1hZ2U=",
    clock: () => new Date(now)
  });
  await saveRaceRunner.wake("run-save-race");
  const saveRaceRetryQuote = await service.getOperationQuote({ runId: "run-save-race", phase: "synthesis_retry", actor: { id: "owner-1", role: "user" } });
  await service.retrySynthesis({
    runId: "run-save-race", confirm: true, quoteDigest: saveRaceRetryQuote.digest,
    actor: { id: "owner-1", role: "user" }
  });
  await saveRaceRunner.wake("run-save-race");
  const saveRaceRun = await service.getRunInternal("run-save-race");
  assert.equal(saveRaceRun.samples[1].status, "excluded");
  assert.equal(saveRaceRun.synthesis.summary, "Current post-exclusion synthesis.", "atomic save rejects stale synthesis and loops on the new digest");
  assert.equal(saveRaceSynthesisCalls, 2);

  const mismatchedApproval = { ...approval, requestedModel: "different-model" };
  db = {
    ...db,
    visualResearchRuns: [...db.visualResearchRuns, runFixture("run-mismatched-approval", [
      { ...storedSample("mismatched-ready", "ready"), observation: { ...structuredClone(firstObservation), sampleId: "mismatched-ready", openDescription: "Direct visual observation for mismatched-ready." } },
      storedSample("mismatched-pending", "pending")
    ], { smoke: approval, remaining: mismatchedApproval }, "project-mismatched-approval")],
    visualAnnotationSamples: [...db.visualAnnotationSamples,
      sourceSample("mismatched-ready", "project-mismatched-approval"),
      sourceSample("mismatched-pending", "project-mismatched-approval")]
  };
  let directMismatchClaims = 0;
  const directMismatchRunner = createVisualResearchRunner({
    service: {
      ...service,
      claimNextObservation: async (runId) => {
        directMismatchClaims += 1;
        if (directMismatchClaims > 3) throw new Error("direct wake repeated an unclaimable mismatched-approval sample");
        return service.claimNextObservation(runId);
      }
    },
    observationAdapter,
    synthesizer,
    readDatabase: async () => ({
      ...db,
      visualResearchRuns: db.visualResearchRuns.filter((run) => run.id === "run-mismatched-approval")
    }),
    assetToDataUrl: async () => "data:image/png;base64,aW1hZ2U=",
    clock: () => new Date(now)
  });
  const mismatchCallsBeforeWake = transportCalls.length;
  assert.equal((await directMismatchRunner.wake("run-mismatched-approval")).id, "run-mismatched-approval", "direct wake settles when a present remaining approval does not match the run contract");
  assert.equal(directMismatchClaims, 1, "direct wake does not tight-loop on unclaimable work");
  assert.equal(transportCalls.length, mismatchCallsBeforeWake, "mismatched approval makes zero provider calls");

  let recoveryMismatchClaims = 0;
  const mismatchRecoveryRunner = createVisualResearchRunner({
    service: {
      ...service,
      claimNextObservation: async (runId) => {
        recoveryMismatchClaims += 1;
        if (recoveryMismatchClaims > 3) throw new Error("recovery repeated an unclaimable mismatched-approval sample");
        return service.claimNextObservation(runId);
      }
    },
    observationAdapter,
    synthesizer,
    readDatabase: async () => ({
      ...db,
      visualResearchRuns: db.visualResearchRuns.filter((run) => run.id === "run-mismatched-approval")
    }),
    assetToDataUrl: async () => "data:image/png;base64,aW1hZ2U=",
    clock: () => new Date(now),
    onRecoveryError: () => undefined
  });
  assert.deepEqual(await mismatchRecoveryRunner.recoverInterruptedRuns(), [], "recovery promptly excludes pending work with a mismatched approval contract");
  assert.equal(recoveryMismatchClaims, 0, "recovery does not start an unclaimable wake loop");

  await runner.wake("run-smoke");
  const smokeRun = await service.getRunInternal("run-smoke");
  assert.deepEqual(smokeRun.samples.map(({ status }) => status), ["ready", "pending", "waiting"]);
  assert.equal(smokeRun.synthesis, null, "a run waiting for remaining approval stops after smoke");
  assert.equal(transportCalls.filter(({ runId }) => runId === "run-smoke").length, 1);

  db = {
    ...db,
    visualResearchRuns: [...db.visualResearchRuns, runFixture("run-cross-owner", [storedSample("cross-owner", "pending")], { smoke: approval, remaining: null }, "project-cross-owner")],
    visualAnnotationSamples: [...db.visualAnnotationSamples, sourceSample("cross-owner", "project-cross-owner")],
    referenceAssets: [...db.referenceAssets, {
      id: "asset-cross-owner",
      ownerUserId: "owner-2",
      objectKey: "private/visual-research/cross-owner.png",
      mimeType: "image/png"
    }]
  };
  const callsBeforeCrossOwner = transportCalls.length;
  const resolutionsBeforeCrossOwner = resolvedAssetIds.length;
  await runner.wake("run-cross-owner");
  const crossOwnerRun = await service.getRunInternal("run-cross-owner");
  assert.equal(transportCalls.length, callsBeforeCrossOwner, "cross-owner assets cause zero provider calls");
  assert.equal(resolvedAssetIds.length, resolutionsBeforeCrossOwner, "cross-owner assets are rejected before bytes are resolved");
  assert.equal(crossOwnerRun.samples[0].status, "failed");
  assert.equal(crossOwnerRun.samples[0].failure.category, "invalid_request");

  db = {
    ...db,
    visualResearchRuns: [...db.visualResearchRuns, runFixture("run-approval-race", [storedSample("approval-race", "pending")], { smoke: approval, remaining: null }, "project-approval-race")],
    visualAnnotationSamples: [...db.visualAnnotationSamples, sourceSample("approval-race", "project-approval-race")],
    referenceAssets: [...db.referenceAssets, {
      id: "asset-approval-race",
      ownerUserId: "owner-1",
      objectKey: "private/visual-research/approval-race.png",
      mimeType: "image/png"
    }]
  };
  const callsBeforeApprovalRace = transportCalls.length;
  const resolutionsBeforeApprovalRace = resolvedAssetIds.length;
  const approvalRaceRunner = createVisualResearchRunner({
    service: {
      ...service,
      claimNextObservation: async (runId) => {
        const claim = await service.claimNextObservation(runId);
        if (claim) {
          db = {
            ...db,
            visualResearchRuns: db.visualResearchRuns.map((run) => run.id === runId ? {
              ...run,
              model: { ...run.model, requestedModel: "changed-after-claim" }
            } : run)
          };
        }
        return claim;
      }
    },
    observationAdapter,
    synthesizer: null,
    readDatabase,
    assetToDataUrl: async (asset) => {
      resolvedAssetIds.push(asset.id);
      return `data:${asset.mimeType};base64,aW1hZ2U=`;
    },
    clock: () => new Date(now)
  });
  await assert.rejects(
    () => approvalRaceRunner.wake("run-approval-race"),
    { code: "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID" },
    "a provider contract changed after claim fails closed"
  );
  assert.equal(transportCalls.length, callsBeforeApprovalRace, "approval changes after claim cause zero provider calls");
  assert.equal(resolvedAssetIds.length, resolutionsBeforeApprovalRace, "approval is revalidated before bytes are resolved");
  assert.equal(db.visualResearchRuns.find(({ id }) => id === "run-approval-race").samples[0].status, "running");
  db = { ...db, visualResearchRuns: db.visualResearchRuns.filter(({ id }) => id !== "run-approval-race") };

  const recovered = await runner.recoverInterruptedRuns();
  assert.deepEqual(recovered, ["run-recovery-pending"]);
  assert.equal((await service.getRunInternal("run-recovery-pending")).samples[0].status, "ready");
  const expiredRecovery = await service.getRunInternal("run-recovery-expired");
  assert.equal(expiredRecovery.samples[0].status, "failed");
  assert.deepEqual(expiredRecovery.samples[0].failure, { category: "timeout", retryable: true });
  assert.equal(transportCalls.some(({ runId }) => runId === "run-recovery-expired"), false, "recovery never auto-replays an expired paid claim");
  const unapproved = await service.getRunInternal("run-recovery-unapproved");
  assert.equal(unapproved.samples[0].status, "pending", "recovery does not run unapproved work");
  assert.equal(unapproved.approvals.smoke, null, "recovery never creates provider approval");

  const recoverySynthesisIds = ["recovery-synthesis-fail", "recovery-synthesis-success"];
  db = {
    ...db,
    visualResearchRuns: [...db.visualResearchRuns, ...recoverySynthesisIds.map((sampleId) => runFixture(`run-${sampleId}`, [{
      ...storedSample(sampleId, "ready"),
      observation: { ...structuredClone(firstObservation), sampleId, openDescription: `Direct visual observation for ${sampleId}.` }
    }], undefined, `project-${sampleId}`))],
    visualAnnotationSamples: [...db.visualAnnotationSamples, ...recoverySynthesisIds.map((sampleId) => sourceSample(sampleId, `project-${sampleId}`))]
  };
  const isolatedRecoveryErrors = [];
  const recoverySynthesizer = createVisualResearchSynthesizer({
    requestStructuredText: async (request) => {
      if (request.task.samples[0].sampleId === "recovery-synthesis-fail") {
        throw Object.assign(new Error("temporary provider outage with raw body"), { category: "unavailable", retryable: true });
      }
      return {
        data: {
          schemaVersion: "visual-research-synthesis-v1",
          summary: "Recovery synthesis succeeded independently.",
          clusters: [],
          outliers: [],
          rules: []
        }
      };
    }
  });
  const isolatedRecoveryRunner = createVisualResearchRunner({
    service,
    observationAdapter,
    synthesizer: recoverySynthesizer,
    readDatabase,
    assetToDataUrl: async () => "data:image/png;base64,aW1hZ2U=",
    clock: () => new Date(now),
    onRecoveryError: (failure) => isolatedRecoveryErrors.push(failure)
  });
  const isolatedRecovered = await isolatedRecoveryRunner.recoverInterruptedRuns();
  assert.deepEqual(isolatedRecovered.sort(), ["run-recovery-synthesis-fail", "run-recovery-synthesis-success"]);
  const failedRecoveryRun = await service.getRunInternal("run-recovery-synthesis-fail");
  assert.equal(failedRecoveryRun.synthesis, null, "provider outage leaves synthesis retryable");
  assert.deepEqual(failedRecoveryRun.synthesisWork.failure, { category: "unavailable", retryable: true });
  assert.ok((await service.getRunInternal("run-recovery-synthesis-success")).synthesis, "one recovery failure does not block another run");
  assert.deepEqual(isolatedRecoveryErrors, [], "persisted provider failures do not escape background recovery");
  assert.equal(JSON.stringify(isolatedRecoveryErrors).includes("raw body"), false, "recovery diagnostics remain sanitized");

  assert.ok(transportCalls.every(({ asset }) => asset.url.startsWith("data:image/png;base64,")), "provider inputs contain resolved bytes rather than private storage locations");
  assert.equal(JSON.stringify(transportCalls).includes("private/visual-research"), false, "private object keys never reach the observation adapter");
  assert.ok(providerConfigs.every((config) => config.role === "visual_analyzer" && config.provider === "mock" && config.model === "vision-test"), "persisted provider/model approval is rehydrated through the configured visual-analyzer role");
  assert.equal(resolvedAssetIds.length, transportCalls.length, "each analyzed sample resolves its private image exactly once");
  const expectedTransportCalls = 7;
  assert.equal(transportCalls.length, expectedTransportCalls, "fake transport count matches analyzed samples and performs no real calls");

  let terminalReads = 0;
  const terminalRun = runFixture("run-terminal", [{
    ...storedSample("terminal-sample", "ready"),
    observation: firstObservation
  }]);
  const runnerWithoutSynthesis = createVisualResearchRunner({
    service: {
      claimNextObservation: async () => null,
      completeObservation: async () => undefined,
      failObservation: async () => undefined,
      getRunInternal: async () => {
        terminalReads += 1;
        if (terminalReads > 3) throw new Error("runner repeated a terminal snapshot without a synthesis transport");
        return terminalRun;
      },
      claimSynthesis: async () => null,
      completeSynthesis: async () => undefined,
      failSynthesis: async () => undefined,
      expireStaleClaims: async () => ({ expiredObservationCount: 0, expiredSynthesisCount: 0 })
    },
    observationAdapter,
    synthesizer: null,
    readDatabase,
    assetToDataUrl: async () => "data:image/png;base64,aW1hZ2U="
  });
  assert.equal((await runnerWithoutSynthesis.wake("run-terminal")).id, "run-terminal", "an unavailable optional synthesis transport does not spin the startup runner");

  console.log(JSON.stringify({
    ok: true,
    maxConcurrencyPerRun: Object.fromEntries(maxActiveByRun),
    fakeTransportCalls: transportCalls.length,
    expectedTransportCalls,
    synthesisCalls,
    structuredTransportCalls,
    recoveredRuns: recovered.length
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
