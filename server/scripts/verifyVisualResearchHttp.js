const assert = require("node:assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");
const { createVisualResearchRouter } = require("../routes/visualResearch");
const { createVisualResearchService, visualResearchObservationDigest } = require("../services/visualResearchService");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { providerContract: buildProviderContract } = require("../visualResearch/providerQuote");

const owner = { id: "owner-1", role: "operator" };
const admin = { id: "admin-1", role: "admin" };
const outsider = { id: "outsider-1", role: "operator" };
const manifestDigest = "a".repeat(64);
function providerContractFor(researchQuestion) {
  return {
  ...buildProviderContract({
    roleConfig: { provider: "provider-test", model: "vision-test" },
    observationCostCny: 0.25,
    synthesisCostCny: 0.75,
    manifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: "visual-research-observation-v1",
    researchQuestion
  }),
  apiKey: "http-quote-secret",
  baseUrl: "https://private.invalid/provider"
  };
}
let sequence = 0;
let fakeGenerationCalls = 0;
const artifactAuthority = createHmacArtifactAuthority({ keyId: "visual-research-http-test", secret: "visual-research-http-test-secret" });
let db = {
  visualAnnotationProjects: [{
    id: "project-1", ownerUserId: owner.id, status: "prepared",
    preparedManifestDigest: manifestDigest, preparedManifest: { payloadDigest: manifestDigest }
  }],
  visualAnnotationSamples: [
    { id: "sample-1", projectId: "project-1", sampleId: "manifest-1", referenceAssetId: "asset-1", manifestSample: { normalizedCategory: "face", slot: "hero" }, contextFlags: { hasCopy: true, hasPerson: true, hasProps: false } },
    { id: "sample-2", projectId: "project-1", sampleId: "manifest-2", referenceAssetId: "asset-2", manifestSample: { normalizedCategory: "face", slot: "hero" }, contextFlags: { hasCopy: true, hasPerson: true, hasProps: false } }
  ],
  referenceAssets: [
    { id: "asset-1", ownerUserId: owner.id, objectKey: "private/asset-1.png", privateUrl: "https://private.invalid/asset-1" },
    { id: "asset-2", ownerUserId: owner.id, objectKey: "private/asset-2.png", privateUrl: "https://private.invalid/asset-2" }
  ],
  visualResearchRuns: [],
  visualResearchKnowledgeSnapshots: []
};

const service = createVisualResearchService({
  readDatabase: async () => db,
  updateDatabase: async (updater) => { db = await updater(db); return db; },
  createId: (prefix) => `${prefix}-${++sequence}`,
  projectService: { getProjectInternal: async () => db.visualAnnotationProjects[0] },
  resolveVisualResearchProviderContract: ({ researchQuestion }) => providerContractFor(researchQuestion),
  resolveVisualAnalyzerConfig: () => ({ provider: "provider-test", model: "vision-test" }),
  artifactAuthority
});
const wakes = [];
const runner = { wake(runId) { wakes.push(runId); return Promise.resolve(); } };

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const actors = { owner, admin, outsider };
    req.currentUser = actors[req.headers["x-test-actor"]] || null;
    next();
  });
  app.use("/api/visual-research", createVisualResearchRouter({ service, runner }));
  app.use((error, req, res, next) => {
    if (error.status && error.code) {
      sendError(res, error.status, error.code, error.message, error.details);
      return;
    }
    next(error);
  });
  return app;
}

async function request(baseUrl, method, route, actor, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(actor ? { "x-test-actor": actor } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { response, payload: await response.json() };
}

async function main() {
  const server = await new Promise((resolve) => {
    const listening = createApp().listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const input = { projectId: "project-1", researchQuestion: "Extract visual rules" };
    assert.equal((await request(baseUrl, "POST", "/api/visual-research/runs", null, input)).response.status, 401);
    assert.equal((await request(baseUrl, "POST", "/api/visual-research/runs", "outsider", input)).response.status, 403);
    const injected = await request(baseUrl, "POST", "/api/visual-research/runs", "owner", {
      ...input,
      modelConfig: { provider: "attacker", model: "cheap", estimatedCostPerCallCny: 0 }
    });
    assert.equal(injected.response.status, 400);
    assert.equal(injected.payload.error.code, "VISUAL_RESEARCH_MODEL_CONFIG_FORBIDDEN");

    const created = await request(baseUrl, "POST", "/api/visual-research/runs", "owner", input);
    assert.equal(created.response.status, 201);
    const runId = created.payload.data.run.id;
    assert.deepEqual(created.payload.data.run.model, { provider: "provider-test", requestedModel: "vision-test" });
    assert.equal((await request(baseUrl, "GET", `/api/visual-research/runs/${runId}`, "outsider")).response.status, 403);
    assert.equal((await request(baseUrl, "GET", `/api/visual-research/runs/${runId}`, "admin")).response.status, 200);

    const canonicalStoredModel = structuredClone(db.visualResearchRuns[0].model);
    db.visualResearchRuns[0].model = {
      provider: canonicalStoredModel.provider,
      requestedModel: canonicalStoredModel.requestedModel,
      observationCostCny: canonicalStoredModel.observationCostCny,
      synthesisCostCny: canonicalStoredModel.synthesisCostCny,
      primaryRequestsPerObservation: 1,
      contractDigest: canonicalStoredModel.contractDigest
    };
    const partialContract = await request(baseUrl, "GET", `/api/visual-research/runs/${runId}`, "owner");
    assert.equal(partialContract.response.status, 409);
    assert.equal(partialContract.payload.error.code, "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID");
    db.visualResearchRuns[0].model = canonicalStoredModel;

    const unconfirmedSmoke = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/smoke`, "owner", { confirm: "true" });
    assert.equal(unconfirmedSmoke.response.status, 400);
    assert.equal(unconfirmedSmoke.payload.error.code, "VISUAL_RESEARCH_CONFIRMATION_REQUIRED");
    assert.equal((await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/quotes`, null, { phase: "smoke" })).response.status, 401);
    const smokeQuote = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/quotes`, "owner", { phase: "smoke" });
    assert.equal(smokeQuote.response.status, 200);
    assert.deepEqual(smokeQuote.payload.data.quote.operations, { observation: 1, synthesis: 0 });
    assert.equal(smokeQuote.payload.data.quote.estimatedCostCny, 0.25);
    assert.equal(smokeQuote.payload.data.quote.observationImages, 1);
    assert.equal(smokeQuote.payload.data.quote.primaryObservationRequests, 1);
    assert.equal(smokeQuote.payload.data.quote.conditionalRepairRequests, 1);
    assert.equal(smokeQuote.payload.data.quote.maximumObservationProviderRequests, 2);
    assert.equal(smokeQuote.payload.data.quote.synthesisRequests, 0);
    assert.equal(smokeQuote.payload.data.quote.maximumProviderRequests, 2);
    assert.equal(smokeQuote.payload.data.quote.maximumEstimatedCostCny, 0.5);
    assert.equal(JSON.stringify(smokeQuote.payload).includes("http-quote-secret"), false);
    assert.equal(JSON.stringify(smokeQuote.payload).includes("private.invalid"), false);
    const adminSpend = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/smoke`, "admin", { confirm: true, quoteDigest: smokeQuote.payload.data.quote.digest });
    assert.equal(adminSpend.response.status, 403);
    assert.equal(adminSpend.payload.error.code, "VISUAL_RESEARCH_OWNER_REQUIRED");
    const staleSmoke = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/smoke`, "owner", { confirm: true, quoteDigest: "0".repeat(64) });
    assert.equal(staleSmoke.response.status, 409);
    assert.equal(staleSmoke.payload.error.code, "VISUAL_RESEARCH_QUOTE_STALE");
    const smoke = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/smoke`, "owner", { confirm: true, quoteDigest: smokeQuote.payload.data.quote.digest });
    assert.equal(smoke.response.status, 202);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(wakes, [runId]);

    db = { ...db, visualResearchRuns: db.visualResearchRuns.map((run) => run.id === runId ? {
      ...run,
      approvals: { ...run.approvals, smoke: { ...run.approvals.smoke, providerPayload: { rawResponse: "secret" } } },
      samples: run.samples.map((sample, index) => index === 0 ? { ...sample, status: "ready" } : sample)
    } : run) };
    const publicRun = await request(baseUrl, "GET", `/api/visual-research/runs/${runId}`, "owner");
    assert.equal(publicRun.response.status, 200);
    assert.equal(JSON.stringify(publicRun.payload.data.run).includes("secret"), false);
    assert.equal(JSON.stringify(publicRun.payload.data.run).includes("private/asset-1.png"), false);

    const unconfirmedRemaining = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/approve-remaining`, "owner", { confirm: 1 });
    assert.equal(unconfirmedRemaining.response.status, 400);
    const completionQuote = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/quotes`, "owner", { phase: "completion" });
    assert.equal(completionQuote.response.status, 200);
    assert.deepEqual(completionQuote.payload.data.quote.operations, { observation: 1, synthesis: 1 });
    assert.equal(completionQuote.payload.data.quote.maximumObservationProviderRequests, 2);
    assert.equal(completionQuote.payload.data.quote.maximumProviderRequests, 3);
    assert.equal(completionQuote.payload.data.quote.maximumEstimatedCostCny, 1.25);
    const remaining = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/approve-remaining`, "owner", { confirm: true, quoteDigest: completionQuote.payload.data.quote.digest });
    assert.equal(remaining.response.status, 202);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(wakes, [runId, runId]);

    db = { ...db, visualResearchRuns: db.visualResearchRuns.map((run) => run.id === runId ? {
      ...run, samples: run.samples.map((sample, index) => index === 1 ? { ...sample, status: "failed", failure: { category: "network", retryable: true } } : sample)
    } : run) };
    const retryQuote = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/quotes`, "owner", { phase: "observation_retry", sampleId: "sample-2" });
    assert.equal(retryQuote.response.status, 200);
    const retried = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/samples/sample-2/retry`, "owner", { confirm: true, quoteDigest: retryQuote.payload.data.quote.digest });
    assert.equal(retried.response.status, 202);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(wakes, [runId, runId, runId]);

    db = { ...db, visualResearchRuns: db.visualResearchRuns.map((run) => run.id === runId ? {
      ...run, samples: run.samples.map((sample, index) => index === 1 ? { ...sample, status: "failed", failure: { category: "network", retryable: true } } : sample)
    } : run) };
    const excluded = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/samples/sample-2/exclude`, "owner", { reason: "Unreadable image" });
    assert.equal(excluded.response.status, 200);

    const retrySnapshot = await service.getRunInternal(runId);
    const retryObservationDigest = visualResearchObservationDigest(retrySnapshot);
    db = { ...db, visualResearchRuns: db.visualResearchRuns.map((run) => run.id === runId ? {
      ...run,
      quotes: run.quotes.map((quote) => quote.phase === "completion"
        ? { ...quote, consumed: { ...quote.consumed, synthesis: 1 } } : quote),
      synthesisWork: {
        status: "failed",
        observationDigest: retryObservationDigest,
        providerContractDigest: run.model.contractDigest,
        attempts: 1,
        failure: { category: "unavailable", retryable: true },
        claim: null,
        updatedAt: "2026-08-14T00:00:00.000Z"
      }
    } : run) };
    const synthesisRetryQuote = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/quotes`, "owner", { phase: "synthesis_retry" });
    assert.equal(synthesisRetryQuote.response.status, 200);
    const staleSynthesisRetry = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/synthesis/retry`, "owner", {
      confirm: true,
      quoteDigest: "0".repeat(64)
    });
    assert.equal(staleSynthesisRetry.response.status, 409);
    assert.equal(staleSynthesisRetry.payload.error.code, "VISUAL_RESEARCH_QUOTE_STALE");
    const deniedSynthesisRetry = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/synthesis/retry`, "admin", {
      confirm: true,
      quoteDigest: synthesisRetryQuote.payload.data.quote.digest
    });
    assert.equal(deniedSynthesisRetry.response.status, 403);
    const synthesisRetry = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/synthesis/retry`, "owner", {
      confirm: true,
      quoteDigest: synthesisRetryQuote.payload.data.quote.digest
    });
    assert.equal(synthesisRetry.response.status, 202);
    assert.equal(synthesisRetry.payload.data.run.synthesisWork.status, "pending");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(wakes, [runId, runId, runId, runId]);

    db = { ...db, visualResearchRuns: db.visualResearchRuns.map((run) => run.id === runId ? {
      ...run,
      samples: run.samples.map((sample) => sample.sampleId === "sample-1"
        ? { ...sample, status: "ready", observation: { sampleId: "sample-1", values: [{ fieldId: "D01.F001", state: "observed" }, { fieldId: "D03.F017", state: "observed" }] } }
        : { ...sample, status: "excluded", exclusion: { reason: "Unreadable", excludedBy: owner.id, excludedAt: "2026-08-14T00:00:00.000Z" } }),
      synthesis: {
        schemaVersion: "visual-research-synthesis-v1",
        summary: "Identity evidence requires an owner decision.",
        clusters: [],
        outliers: [],
        rules: [{
          ruleId: "rule-critical-http",
          section: "identityLocks",
          statement: "Keep the confirmed product type unchanged.",
          appliesTo: { categories: ["face"], slots: ["hero"] },
          supportingEvidence: [{ sampleId: "sample-1", fieldIds: ["D01.F001"] }],
          contradictingEvidence: [],
          confidence: 0.9,
          evidenceStrength: "curated_correlation",
          rationale: "The prepared identity evidence supports this lock."
        }, {
          ruleId: "rule-edited-http",
          section: "compositionTargets",
          statement: "Place the product on the left.",
          appliesTo: { categories: ["face"], slots: ["hero"] },
          supportingEvidence: [{ sampleId: "sample-1", fieldIds: ["D03.F017"] }],
          contradictingEvidence: [],
          confidence: 0.8,
          evidenceStrength: "curated_correlation",
          rationale: "The prepared evidence supports a clear product placement."
        }],
        denominators: { curated: 2, included: 1, ready: 1, failed: 0, excluded: 1 }
      }
    } : run) };
    const criticalProjection = await request(baseUrl, "GET", `/api/visual-research/runs/${runId}`, "owner");
    assert.equal(criticalProjection.response.status, 200);
    assert.deepEqual(criticalProjection.payload.data.run.criticalRuleIds, ["rule-critical-http"]);
    assert.equal(criticalProjection.payload.data.run.synthesis.rules[0].requiresOwnerDecision, true);

    assert.deepEqual(criticalProjection.payload.data.run.availableTaskScopes, [{ category: "face", slotId: "hero" }]);
    const deniedDecision = await request(baseUrl, "PUT", `/api/visual-research/runs/${runId}/rules/rule-critical-http/decision`, "admin", { decision: "accepted" });
    assert.equal(deniedDecision.response.status, 403);
    const acceptedDecision = await request(baseUrl, "PUT", `/api/visual-research/runs/${runId}/rules/rule-critical-http/decision`, "owner", { decision: "accepted" });
    assert.equal(acceptedDecision.response.status, 200);
    const editedDecision = await request(baseUrl, "PUT", `/api/visual-research/runs/${runId}/rules/rule-edited-http/decision`, "owner", {
      decision: "edited",
      editedStatement: "Place the product centrally with clear breathing room."
    });
    assert.equal(editedDecision.response.status, 200);
    const published = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/publish`, "owner");
    assert.equal(published.response.status, 200);
    assert.match(published.payload.data.knowledgeSnapshot.payloadDigest, /^[a-f0-9]{64}$/);
    const immutableDecision = await request(baseUrl, "PUT", `/api/visual-research/runs/${runId}/rules/rule-critical-http/decision`, "owner", { decision: "accepted" });
    assert.equal(immutableDecision.response.status, 409);
    assert.equal(immutableDecision.payload.error.code, "VISUAL_RESEARCH_PUBLISHED_IMMUTABLE");

    const preview = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/compile-preview`, "owner", {
      task: { taskId: "preview-1", category: "face", slotId: "hero" }
    });
    assert.equal(preview.response.status, 200);
    assert.equal(preview.payload.data.generationApprovalRequired, true);
    assert.match(preview.payload.data.constraintPreview.packDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(preview.payload.data.constraintPreview.includedRuleIds, ["rule-critical-http", "rule-edited-http"]);
    assert.equal(fakeGenerationCalls, 0);

    const absentScope = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/compile-preview`, "owner", {
      task: { taskId: "preview-absent", category: "face", slotId: "product_detail" }
    });
    assert.equal(absentScope.response.status, 409);
    const unsupportedScope = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/compile-preview`, "owner", {
      task: { taskId: "preview-unsupported", category: "home", slotId: "hero" }
    });
    assert.equal(unsupportedScope.response.status, 400);

    const unpublished = await request(baseUrl, "POST", "/api/visual-research/runs", "owner", {
      projectId: "project-1",
      researchQuestion: "Unpublished preview must fail"
    });
    assert.equal(unpublished.response.status, 201);
    const unpublishedPreview = await request(baseUrl, "POST", `/api/visual-research/runs/${unpublished.payload.data.run.id}/compile-preview`, "owner", {
      task: { taskId: "preview-unpublished", category: "face", slotId: "hero" }
    });
    assert.equal(unpublishedPreview.response.status, 409);

    const storedArtifact = db.visualResearchKnowledgeSnapshots[0];
    const tamperedArtifact = JSON.parse(JSON.stringify(storedArtifact));
    tamperedArtifact.payload.rules[0].machineStatement = "Tampered signed knowledge.";
    db = { ...db, visualResearchKnowledgeSnapshots: [tamperedArtifact] };
    const tamperedPreview = await request(baseUrl, "POST", `/api/visual-research/runs/${runId}/compile-preview`, "owner", {
      task: { taskId: "preview-tampered", category: "face", slotId: "hero" }
    });
    assert.equal(tamperedPreview.response.status, 400);
    assert.equal(tamperedPreview.payload.error.code, "VISUAL_ARTIFACT_SIGNATURE_INVALID");
    assert.deepEqual(wakes, [runId, runId, runId, runId]);

    console.log(JSON.stringify({ ok: true, cases: 24, fakeGenerationCalls }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
