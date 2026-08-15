const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const storageDir = path.join(os.tmpdir(), `frame-visual-research-service-${process.pid}`);
process.env.STORAGE_DIR = storageDir;

const { createVisualResearchService, visualResearchObservationDigest } = require("../services/visualResearchService");
const jsonRepository = require("../repositories/jsonRepository");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { resolveVisualResearchProviderContract } = require("../config/visualResearchProviderCatalog");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { validateVisualResearchKnowledge } = require("../visualResearch/constraintAdapter");
const { contentDigest } = require("../visualOntology/artifactSchema");
const {
  createVisualResearchQuote,
  isExecutableVisualResearchQuote,
  normalizePersistedProviderContract,
  providerContract: buildProviderContract,
  quoteDigest
} = require("../visualResearch/providerQuote");

const owner = { id: "owner-1", role: "operator" };
const admin = { id: "admin-1", role: "admin" };
const outsider = { id: "outsider-1", role: "operator" };
const manifestDigest = "a".repeat(64);
const artifactAuthority = createHmacArtifactAuthority({ keyId: "visual-research-service-test-key", secret: "test-only-visual-research-service-secret" });
function canonicalProviderContract(researchQuestion, {
  provider = "mock",
  requestedModel = "vision-test",
  observationCostCny = 0.25,
  synthesisCostCny = 0.75,
  boundManifestDigest = manifestDigest
} = {}) {
  return buildProviderContract({
    roleConfig: { provider, model: requestedModel },
    observationCostCny,
    synthesisCostCny,
    manifestDigest: boundManifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: "visual-research-observation-v1",
    researchQuestion
  });
}

const providerContract = canonicalProviderContract("Extract reusable hero rules");
let now = "2026-08-14T00:00:00.000Z";
let sequence = 0;

function sample(id, referenceAssetId) {
  return {
    id,
    projectId: "project-1",
    sampleId: `${id}-manifest`,
    referenceAssetId,
    manifestSample: { normalizedCategory: "face", slot: "hero" },
    contextFlags: { hasCopy: true, hasPerson: true, hasProps: false }
  };
}

const project = {
  id: "project-1",
  ownerUserId: owner.id,
  status: "prepared",
  preparedManifestDigest: manifestDigest,
  preparedManifest: { payloadDigest: manifestDigest }
};

let db = {
  visualAnnotationProjects: [project],
  visualAnnotationSamples: [
    sample("sample-1", "asset-1"),
    sample("sample-2", "asset-2"),
    sample("sample-3", "asset-3")
  ],
  referenceAssets: [1, 2, 3].map((number) => ({
    id: `asset-${number}`,
    ownerUserId: owner.id,
    objectKey: `private/reference/sample-${number}.png`,
    privateUrl: `https://private.invalid/sample-${number}`
  })),
  visualResearchRuns: [],
  visualResearchKnowledgeSnapshots: []
};

const projectService = {
  getProjectInternal: async (projectId) => {
    const found = db.visualAnnotationProjects.find((item) => item.id === projectId);
    if (!found) throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
    return found;
  }
};

const service = createVisualResearchService({
  readDatabase: async () => db,
  updateDatabase: async (updater) => { db = await updater(db); return db; },
  createId: (prefix) => `${prefix}-${++sequence}`,
  clock: () => new Date(now),
  projectService,
  resolveVisualResearchProviderContract: ({ researchQuestion }) => ({ ...canonicalProviderContract(researchQuestion), apiKey: "must-not-persist" }),
  resolveVisualAnalyzerConfig: () => ({ provider: "mock", model: "vision-test" }),
  artifactAuthority
});

function contextFor(sampleRecord) {
  return {
    category: sampleRecord.manifestSample.normalizedCategory,
    slotId: sampleRecord.manifestSample.slot,
    hasCopy: true,
    hasPerson: true,
    hasProps: false,
    isSuite: false,
    isComparison: false,
    isSkuSeries: false
  };
}

function observationFor(sampleId) {
  const sampleRecord = db.visualAnnotationSamples.find((item) => item.id === sampleId);
  const context = contextFor(sampleRecord);
  return {
    schemaVersion: "visual-research-observation-v1",
    sampleId,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    openDescription: `Direct visual description for ${sampleId}.`,
    values: selectApplicableFields(context).map((field) => {
      const observedValue = field.fieldId === "D03.F017" ? "product"
        : field.fieldId === "D01.F001" ? "confirmed_category" : null;
      return {
        fieldId: field.fieldId,
        state: observedValue ? "observed" : "unknown",
        value: observedValue,
        confidence: observedValue ? 0.9 : 0,
        evidenceRegions: observedValue ? [{ x: 0, y: 0, width: 1, height: 1 }] : []
      };
    }),
    anomalies: [],
    modelMeta: {
      provider: "mock",
      requestedModel: "vision-test",
      resolvedModel: "vision-test-v1",
      latencyMs: 12,
      usage: { totalTokens: 10 }
    }
  };
}

function synthesisRule({ ruleId, statement, supportingEvidence, ...overrides }) {
  return {
    ruleId,
    section: "compositionTargets",
    statement,
    appliesTo: { categories: ["face"], slots: ["hero"] },
    supportingEvidence,
    contradictingEvidence: [],
    confidence: 0.8,
    evidenceStrength: "curated_correlation",
    rationale: "Recurring visual evidence in the included set.",
    ...overrides
  };
}

function synthesisFixture({ summary, denominators, rules = [], ...extra }) {
  return {
    schemaVersion: "visual-research-synthesis-v1",
    summary,
    clusters: [],
    outliers: [],
    rules,
    denominators,
    ...extra
  };
}

async function saveSynthesisForTest({ runId, synthesis, expectedObservationDigest } = {}) {
  let run = await service.getRunInternal(runId);
  if (run.status === "published") {
    return service.completeSynthesis({
      runId,
      claimId: "published-run-has-no-claim",
      expectedObservationDigest: visualResearchObservationDigest(run),
      synthesis
    });
  }
  if (run.synthesisWork.status === "ready") {
    db = {
      ...db,
      visualResearchRuns: db.visualResearchRuns.map((item) => item.id === runId ? {
        ...item,
        synthesis: null,
        decisions: [],
        synthesisWork: {
          ...run.synthesisWork,
          status: "failed",
          failure: { category: "unavailable", retryable: true },
          claim: null
        }
      } : item)
    };
    run = await service.getRunInternal(runId);
  }
  if (run.synthesisWork.status === "failed" || run.synthesisWork.status === "waiting_approval") {
    const quote = await service.getOperationQuote({ runId, phase: "synthesis_retry", actor: owner });
    await service.retrySynthesis({ runId, confirm: true, quoteDigest: quote.digest, actor: owner });
    run = await service.getRunInternal(runId);
  }
  const claim = run.synthesisWork.status === "running"
    ? {
        claimId: run.synthesisWork.claim.claimId,
        observationDigest: run.synthesisWork.observationDigest
      }
    : await service.claimSynthesis(runId);
  return service.completeSynthesis({
    runId,
    claimId: claim.claimId,
    expectedObservationDigest: expectedObservationDigest ?? claim.observationDigest,
    synthesis
  });
}

async function verifyJsonNormalization() {
  await jsonRepository.writeDatabase({ users: [{ id: "normalization-user" }] });
  const normalized = await jsonRepository.readDatabase();
  assert.deepEqual(normalized.visualResearchRuns, [], "legacy databases normalize missing research runs");
  assert.deepEqual(normalized.visualResearchKnowledgeSnapshots, [], "legacy databases normalize missing knowledge snapshots");
}

function verifyProviderCatalog() {
  const input = {
    manifestDigest,
    researchQuestion: "Which visual rules repeat?",
    roleConfig: { provider: "apimart", model: "vision-live", apiKey: "catalog-secret" },
    env: {}
  };
  assert.throws(
    () => resolveVisualResearchProviderContract(input),
    { code: "VISUAL_RESEARCH_PRICING_NOT_CONFIGURED" },
    "real providers fail closed without both explicit server prices"
  );
  const resolved = resolveVisualResearchProviderContract({
    ...input,
    env: { VISUAL_RESEARCH_OBSERVATION_COST_CNY: "0.4", VISUAL_RESEARCH_SYNTHESIS_COST_CNY: "0.8" }
  });
  assert.deepEqual(
    {
      provider: resolved.provider,
      requestedModel: resolved.requestedModel,
      observationCostCny: resolved.observationCostCny,
      synthesisCostCny: resolved.synthesisCostCny,
      primaryRequestsPerObservation: resolved.primaryRequestsPerObservation,
      maximumRepairRequestsPerObservation: resolved.maximumRepairRequestsPerObservation,
      maximumProviderRequestsPerObservation: resolved.maximumProviderRequestsPerObservation
    },
    {
      provider: "apimart",
      requestedModel: "vision-live",
      observationCostCny: 0.4,
      synthesisCostCny: 0.8,
      primaryRequestsPerObservation: 1,
      maximumRepairRequestsPerObservation: 1,
      maximumProviderRequestsPerObservation: 2
    }
  );
  assert.match(resolved.contractDigest, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(resolved).includes("catalog-secret"), false);
  const changedQuestion = resolveVisualResearchProviderContract({
    ...input,
    researchQuestion: "Which layout rules repeat?",
    env: { VISUAL_RESEARCH_OBSERVATION_COST_CNY: "0.4", VISUAL_RESEARCH_SYNTHESIS_COST_CNY: "0.8" }
  });
  assert.notEqual(changedQuestion.contractDigest, resolved.contractDigest, "the immutable provider contract binds the research question");
}

function persistedContractFixture({ bundle = false, digest = "legacy" } = {}) {
  const researchQuestion = "Which visual rules repeat?";
  const modelInputs = {
    provider: "mock",
    requestedModel: "vision-test",
    observationCostCny: 0.25,
    synthesisCostCny: 0.75
  };
  const binding = {
    manifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: "visual-research-observation-v1",
    researchQuestion
  };
  const canonicalFields = {
    ...modelInputs,
    primaryRequestsPerObservation: 1,
    maximumRepairRequestsPerObservation: 1,
    maximumProviderRequestsPerObservation: 2
  };
  const legacyDigest = contentDigest({ ...modelInputs, ...binding });
  const canonicalDigest = contentDigest({ ...canonicalFields, ...binding });
  return {
    canonicalDigest,
    legacyDigest,
    run: {
      id: "persisted-compatibility-run",
      projectId: project.id,
      ownerUserId: owner.id,
      researchQuestion,
      status: "awaiting_smoke_approval",
      manifestDigest,
      model: {
        ...modelInputs,
        ...(bundle ? {
          primaryRequestsPerObservation: 1,
          maximumRepairRequestsPerObservation: 1,
          maximumProviderRequestsPerObservation: 2
        } : {}),
        contractDigest: digest === "canonical" ? canonicalDigest : digest === "legacy" ? legacyDigest : digest
      },
      approvals: { smoke: null, remaining: null },
      quotes: [],
      samples: [{
        sampleId: "sample-1",
        manifestSampleId: "sample-1-manifest",
        referenceAssetId: "asset-1",
        status: "waiting",
        attempts: 0
      }],
      synthesis: null,
      decisions: [],
      createdBy: owner.id,
      createdAt: now,
      updatedAt: now
    }
  };
}

async function verifyPersistedProviderCompatibility() {
  const canonical = persistedContractFixture({ bundle: true, digest: "canonical" });
  const normalizedCanonical = normalizePersistedProviderContract(canonical.run);
  assert.deepEqual(normalizedCanonical, canonical.run, "a canonical stored contract remains unchanged");
  assert.notStrictEqual(normalizedCanonical, canonical.run, "normalization returns a copy instead of mutating stored audit state");

  const legacy = persistedContractFixture();
  const normalizedLegacy = normalizePersistedProviderContract(legacy.run);
  assert.deepEqual(normalizedLegacy.model, {
    provider: "mock",
    requestedModel: "vision-test",
    observationCostCny: 0.25,
    synthesisCostCny: 0.75,
    primaryRequestsPerObservation: 1,
    maximumRepairRequestsPerObservation: 1,
    maximumProviderRequestsPerObservation: 2,
    contractDigest: legacy.canonicalDigest
  });
  assert.equal(legacy.run.model.primaryRequestsPerObservation, undefined, "read normalization does not rewrite the legacy record");

  assert.throws(
    () => normalizePersistedProviderContract({
      ...legacy.run,
      model: { ...legacy.run.model, primaryRequestsPerObservation: 1 }
    }),
    { code: "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID" },
    "a partial persisted request bundle fails closed"
  );
  assert.throws(
    () => normalizePersistedProviderContract({
      ...canonical.run,
      model: { ...canonical.run.model, maximumProviderRequestsPerObservation: 3 }
    }),
    { code: "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID" },
    "a conflicting persisted request bundle fails closed"
  );
  assert.throws(
    () => normalizePersistedProviderContract({
      ...legacy.run,
      model: { ...legacy.run.model, contractDigest: "f".repeat(64) }
    }),
    { code: "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID" },
    "an unknown legacy digest fails closed"
  );

  const executablePayload = createVisualResearchQuote({
    run: normalizedLegacy,
    phase: "smoke",
    clock: () => new Date(now)
  });
  const executableQuote = {
    id: "canonical-quote",
    ...executablePayload,
    digest: quoteDigest(executablePayload, "canonical-quote")
  };
  assert.equal(isExecutableVisualResearchQuote(executableQuote, normalizedLegacy), true);
  const { maximumProviderRequests, ...legacyQuote } = executableQuote;
  assert.equal(isExecutableVisualResearchQuote(legacyQuote, normalizedLegacy), false, "a quote missing maximum disclosure is audit-only");

  let compatibilityDb = {
    visualAnnotationProjects: [project],
    visualAnnotationSamples: [sample("sample-1", "asset-1")],
    referenceAssets: [{ id: "asset-1", ownerUserId: owner.id }],
    visualResearchRuns: [structuredClone(legacy.run)],
    visualResearchKnowledgeSnapshots: []
  };
  const legacyPayload = {
    phase: "smoke",
    sampleId: null,
    provider: "mock",
    requestedModel: "vision-test",
    providerContractDigest: legacy.legacyDigest,
    operations: { observation: 1, synthesis: 0 },
    totalCalls: 1,
    observationCostCny: 0.25,
    synthesisCostCny: 0.75,
    estimatedCostCny: 0.25,
    createdAt: now,
    expiresAt: "2026-08-14T00:15:00.000Z"
  };
  const legacyQuoteId = "legacy-audit-quote";
  const storedLegacyQuote = {
    id: legacyQuoteId,
    ...legacyPayload,
    digest: quoteDigest(legacyPayload, legacyQuoteId),
    observationDigest: visualResearchObservationDigest(legacy.run),
    confirmedBy: null,
    confirmedAt: null,
    consumed: { observation: 0, synthesis: 0 }
  };
  compatibilityDb.visualResearchRuns[0].quotes.push(storedLegacyQuote);
  let compatibilitySequence = 0;
  const compatibilityService = createVisualResearchService({
    readDatabase: async () => compatibilityDb,
    updateDatabase: async (updater) => { compatibilityDb = await updater(compatibilityDb); return compatibilityDb; },
    createId: (prefix) => `${prefix}-compatibility-${++compatibilitySequence}`,
    clock: () => new Date(now),
    projectService: { getProjectInternal: async () => project },
    resolveVisualResearchProviderContract: () => ({
      ...normalizedLegacy.model,
      apiKey: "must-not-persist"
    })
  });

  const projectedLegacy = await compatibilityService.getRunInternal(legacy.run.id);
  assert.equal(projectedLegacy.model.contractDigest, legacy.canonicalDigest);
  assert.equal(compatibilityDb.visualResearchRuns[0].model.contractDigest, legacy.legacyDigest, "a read does not rewrite audit history");
  const replacementQuote = await compatibilityService.getOperationQuote({ runId: legacy.run.id, phase: "smoke", actor: owner });
  assert.notEqual(replacementQuote.digest, storedLegacyQuote.digest, "an invalid unconfirmed legacy quote is replaced");
  assert.equal(replacementQuote.maximumProviderRequests, 2);
  assert.equal(compatibilityDb.visualResearchRuns[0].quotes.some(({ digest }) => digest === storedLegacyQuote.digest), true, "the old quote remains stored as audit data");

  await assert.rejects(
    () => compatibilityService.createRun({ projectId: project.id, researchQuestion: legacy.run.researchQuestion, actor: owner }),
    { code: "VISUAL_RESEARCH_RUN_ACTIVE" },
    "an active normalized legacy run blocks an identical canonical run"
  );

  const legacyApprovedRun = structuredClone(legacy.run);
  legacyApprovedRun.approvals.smoke = {
    approvedBy: owner.id,
    approvedAt: now,
    provider: "mock",
    requestedModel: "vision-test",
    quoteDigest: storedLegacyQuote.digest
  };
  legacyApprovedRun.samples[0].status = "pending";
  legacyApprovedRun.quotes = [{ ...storedLegacyQuote, confirmedBy: owner.id, confirmedAt: now }];
  compatibilityDb.visualResearchRuns = [legacyApprovedRun];
  await assert.rejects(
    () => compatibilityService.approveSmoke({
      runId: legacyApprovedRun.id,
      confirm: true,
      quoteDigest: storedLegacyQuote.digest,
      actor: owner
    }),
    { code: "VISUAL_RESEARCH_QUOTE_STALE" },
    "idempotent approval cannot reuse a non-executable quote"
  );
  assert.equal(await compatibilityService.claimNextObservation(legacyApprovedRun.id), null, "a confirmed legacy quote cannot be consumed");
}

async function verifyLifecycle() {
  let configuredDb = JSON.parse(JSON.stringify(db));
  const configuredService = createVisualResearchService({
    readDatabase: async () => configuredDb,
    updateDatabase: async (updater) => { configuredDb = await updater(configuredDb); return configuredDb; },
    createId: () => "configured-run",
    projectService: { getProjectInternal: async () => configuredDb.visualAnnotationProjects[0] },
    resolveVisualResearchProviderContract: ({ researchQuestion }) => ({
      ...canonicalProviderContract(researchQuestion, {
        provider: "apimart",
        requestedModel: "configured-vision",
        observationCostCny: 0.4,
        synthesisCostCny: 0.8
      }),
      apiKey: "must-not-persist"
    }),
    resolveVisualAnalyzerConfig: () => ({ provider: "apimart", model: "configured-vision", apiKey: "must-not-persist" })
  });
  const configuredRun = await configuredService.createRun({
    projectId: project.id,
    researchQuestion: "Use the configured visual analyzer",
    actor: owner
  });
  assert.deepEqual(configuredRun.model, { provider: "apimart", requestedModel: "configured-vision" }, "omitting modelConfig should resolve the configured visual_analyzer role");
  assert.equal(JSON.stringify(configuredDb.visualResearchRuns).includes("must-not-persist"), false, "readiness credentials must never enter stored run state");

  await assert.rejects(
    () => service.createRun({ projectId: project.id, researchQuestion: "Extract reusable hero rules", actor: outsider }),
    { code: "VISUAL_RESEARCH_FORBIDDEN" }
  );

  db = {
    ...db,
    referenceAssets: db.referenceAssets.map((asset) => asset.id === "asset-3"
      ? { ...asset, ownerUserId: outsider.id } : asset)
  };
  await assert.rejects(
    () => service.createRun({ projectId: project.id, researchQuestion: "Foreign asset", actor: owner }),
    { code: "VISUAL_RESEARCH_OWNERSHIP_INCONSISTENT" }
  );
  db = {
    ...db,
    referenceAssets: db.referenceAssets.map((asset) => asset.id === "asset-3"
      ? { ...asset, ownerUserId: "" } : { ...asset, ownerUserId: owner.id })
  };
  await assert.rejects(
    () => service.createRun({ projectId: project.id, researchQuestion: "Unowned asset", actor: owner }),
    { code: "VISUAL_RESEARCH_OWNERSHIP_INCONSISTENT" }
  );
  db = {
    ...db,
    referenceAssets: db.referenceAssets.map((asset) => ({ ...asset, ownerUserId: owner.id }))
  };
  const threeSamples = db.visualAnnotationSamples;
  const threeAssets = db.referenceAssets;
  db = {
    ...db,
    visualAnnotationSamples: [
      ...threeSamples,
      ...Array.from({ length: 58 }, (_, index) => sample(`sample-${index + 4}`, `asset-${index + 4}`))
    ],
    referenceAssets: [
      ...threeAssets,
      ...Array.from({ length: 58 }, (_, index) => ({ id: `asset-${index + 4}`, ownerUserId: owner.id }))
    ]
  };
  await assert.rejects(
    () => service.createRun({ projectId: project.id, researchQuestion: "Too many paid calls", actor: owner }),
    { code: "VISUAL_RESEARCH_SAMPLE_COUNT_INVALID" }
  );
  db = { ...db, visualAnnotationSamples: threeSamples, referenceAssets: threeAssets };
  await assert.rejects(
    () => service.createRun({ projectId: project.id, researchQuestion: "Inspect https://private.invalid/source", actor: owner }),
    { code: "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" }
  );
  await assert.rejects(
    () => service.createRun({
      projectId: project.id,
      researchQuestion: "Safe question",
      modelConfig: { provider: "attacker", model: "cheap", estimatedCostPerCallCny: 0 },
      actor: owner
    }),
    { code: "VISUAL_RESEARCH_MODEL_CONFIG_FORBIDDEN" }
  );

  const created = await service.createRun({
    projectId: project.id,
    researchQuestion: "Extract reusable hero rules",
    actor: owner
  });
  assert.equal(created.counts.waiting, 3);
  assert.deepEqual(created.model, { provider: "mock", requestedModel: "vision-test" });
  assert.equal(JSON.stringify(db.visualResearchRuns).includes("must-not-persist"), false, "model secrets never persist");
  assert.equal((await service.getRunPublic(created.id, admin)).id, created.id, "administrators can read owner runs");
  await assert.rejects(() => service.getRunPublic(created.id, outsider), { code: "VISUAL_RESEARCH_FORBIDDEN" });
  await assert.rejects(
    () => service.createRun({ projectId: project.id, researchQuestion: "Extract reusable hero rules", actor: owner }),
    { code: "VISUAL_RESEARCH_RUN_ACTIVE" }
  );
  const smokeQuote = await service.getOperationQuote({ runId: created.id, phase: "smoke", actor: owner });
  assert.deepEqual(smokeQuote.operations, { observation: 1, synthesis: 0 });
  assert.equal(smokeQuote.totalCalls, 1);
  assert.equal(smokeQuote.provider, "mock");
  assert.equal(smokeQuote.requestedModel, "vision-test");
  assert.equal(smokeQuote.estimatedCostCny, 0.25);
  assert.equal(smokeQuote.observationImages, 1);
  assert.equal(smokeQuote.primaryObservationRequests, 1);
  assert.equal(smokeQuote.conditionalRepairRequests, 1);
  assert.equal(smokeQuote.maximumObservationProviderRequests, 2);
  assert.equal(smokeQuote.synthesisRequests, 0);
  assert.equal(smokeQuote.maximumProviderRequests, 2);
  assert.equal(smokeQuote.maximumEstimatedCostCny, 0.5);
  assert.equal(JSON.stringify(smokeQuote).includes("must-not-persist"), false);
  now = "2026-08-14T00:01:00.000Z";
  const reusedSmokeQuote = await service.getOperationQuote({ runId: created.id, phase: "smoke", actor: owner });
  assert.equal(reusedSmokeQuote.digest, smokeQuote.digest, "an unchanged unexpired quote is reused instead of multiplying approvals");
  await assert.rejects(
    () => service.approveSmoke({ runId: created.id, confirm: true, quoteDigest: "0".repeat(64), actor: owner }),
    { code: "VISUAL_RESEARCH_QUOTE_STALE" }
  );
  await assert.rejects(
    () => service.approveSmoke({ runId: created.id, confirm: true, quoteDigest: smokeQuote.digest, actor: admin }),
    { code: "VISUAL_RESEARCH_OWNER_REQUIRED" }
  );
  await assert.rejects(() => service.approveSmoke({ runId: created.id, confirm: false, quoteDigest: smokeQuote.digest, actor: owner }), { code: "VISUAL_RESEARCH_CONFIRMATION_REQUIRED" });

  const smokeApproved = await service.approveSmoke({ runId: created.id, confirm: true, quoteDigest: smokeQuote.digest, actor: owner });
  assert.equal(smokeApproved.approvals.smoke.imageCount, 1);
  assert.equal(smokeApproved.approvals.smoke.estimatedCalls, 2);
  assert.equal(smokeApproved.approvals.smoke.estimatedCostCny, 0.5);
  const cleanStoredRun = JSON.parse(JSON.stringify(db.visualResearchRuns.find((run) => run.id === created.id)));
  db = {
    ...db,
    visualResearchRuns: db.visualResearchRuns.map((run) => run.id === created.id ? {
      ...run,
      approvals: {
        ...run.approvals,
        smoke: { ...run.approvals.smoke, providerPayload: { responseBody: { choices: [], token: "projection-secret" } } }
      }
    } : run)
  };
  const safeApprovalProjection = await service.getRunPublic(created.id, owner);
  assert.equal(JSON.stringify(safeApprovalProjection).includes("projection-secret"), false, "public approval projections copy only allowlisted fields");
  db = {
    ...db,
    visualResearchRuns: db.visualResearchRuns.map((run) => run.id === created.id ? cleanStoredRun : run)
  };
  assert.deepEqual((await service.getRunInternal(created.id)).samples.map(({ status }) => status), ["pending", "waiting", "waiting"]);
  const repeatedSmoke = await service.approveSmoke({ runId: created.id, confirm: true, quoteDigest: smokeQuote.digest, actor: owner });
  assert.deepEqual(repeatedSmoke.approvals.smoke, smokeApproved.approvals.smoke, "smoke approval retries are idempotent");

  const smokeClaims = await Promise.all([
    service.claimNextObservation(created.id),
    service.claimNextObservation(created.id)
  ]);
  const smokeClaim = smokeClaims.find(Boolean);
  assert.equal(smokeClaim.sampleId, "sample-1");
  assert.equal(smokeClaims.filter(Boolean).length, 1, "simultaneous claims cannot own the same smoke sample");
  assert.equal(smokeClaim.leaseExpiresAt, "2026-08-14T00:06:00.000Z");
  await assert.rejects(
    () => service.getOperationQuote({ runId: created.id, phase: "completion", actor: owner }),
    { code: "VISUAL_RESEARCH_SMOKE_NOT_READY" }
  );
  await assert.rejects(
    () => service.completeObservation({ runId: created.id, sampleId: "sample-1", claimId: "stale-claim", observation: observationFor("sample-1") }),
    { code: "VISUAL_RESEARCH_CLAIM_STALE" }
  );
  await service.completeObservation({ ...smokeClaim, runId: created.id, observation: observationFor("sample-1") });

  db = {
    ...db,
    visualResearchRuns: db.visualResearchRuns.map((run) => run.id === created.id ? {
      ...run,
      samples: run.samples.map((item) => item.sampleId === "sample-2" ? { ...item, status: "pending" } : item)
    } : run)
  };
  assert.equal(await service.claimNextObservation(created.id), null, "remaining samples cannot be claimed before remaining approval even in a mixed pending state");
  db = {
    ...db,
    visualResearchRuns: db.visualResearchRuns.map((run) => run.id === created.id ? {
      ...run,
      approvals: { ...run.approvals, remaining: { ...run.approvals.smoke, provider: "different-provider" } }
    } : run)
  };
  assert.equal(await service.claimNextObservation(created.id), null, "a phase approval whose provider/model no longer matches the run cannot authorize a claim");
  db = {
    ...db,
    visualResearchRuns: db.visualResearchRuns.map((run) => run.id === created.id ? {
      ...run,
      approvals: { ...run.approvals, remaining: null },
      samples: run.samples.map((item) => item.sampleId === "sample-2" ? { ...item, status: "waiting" } : item)
    } : run)
  };

  const completionQuote = await service.getOperationQuote({ runId: created.id, phase: "completion", actor: owner });
  assert.deepEqual(completionQuote.operations, { observation: 2, synthesis: 1 });
  assert.equal(completionQuote.totalCalls, 3);
  assert.equal(completionQuote.estimatedCostCny, 1.25);
  assert.equal(completionQuote.observationImages, 2);
  assert.equal(completionQuote.primaryObservationRequests, 2);
  assert.equal(completionQuote.conditionalRepairRequests, 2);
  assert.equal(completionQuote.maximumObservationProviderRequests, 4);
  assert.equal(completionQuote.synthesisRequests, 1);
  assert.equal(completionQuote.maximumProviderRequests, 5);
  assert.equal(completionQuote.maximumEstimatedCostCny, 1.75);
  const remainingApproved = await service.approveRemaining({ runId: created.id, confirm: true, quoteDigest: completionQuote.digest, actor: owner });
  assert.equal(remainingApproved.approvals.remaining.imageCount, 2);
  assert.equal(remainingApproved.approvals.remaining.estimatedCalls, 5);
  assert.equal(remainingApproved.approvals.remaining.estimatedCostCny, 1.75);
  const repeatedRemaining = await service.approveRemaining({ runId: created.id, confirm: true, quoteDigest: completionQuote.digest, actor: owner });
  assert.deepEqual(repeatedRemaining.approvals.remaining, remainingApproved.approvals.remaining, "remaining approval retries are idempotent");

  const [secondClaim, thirdClaim] = await Promise.all([
    service.claimNextObservation(created.id),
    service.claimNextObservation(created.id)
  ]);
  assert.equal(secondClaim.sampleId, "sample-2");
  assert.equal(thirdClaim.sampleId, "sample-3");
  assert.notEqual(secondClaim.claimId, thirdClaim.claimId, "concurrent work items have distinct claims");
  assert.equal(await service.claimNextObservation(created.id), null);

  await service.failObservation({
    ...secondClaim,
    runId: created.id,
    failure: { category: "network", retryable: true, message: "secret upstream body", privateUrl: "https://private.invalid/failure" }
  });
  assert.equal(JSON.stringify(await service.getRunInternal(created.id)).includes("secret upstream body"), false, "raw failure details never persist");

  await service.failObservation({ ...thirdClaim, runId: created.id, failure: { category: "invalid_response", retryable: false } });
  await saveSynthesisForTest({
    runId: created.id,
    synthesis: synthesisFixture({
      summary: "Preliminary synthesis.",
      denominators: { curated: 3, included: 3, ready: 1, failed: 2, excluded: 0 }
    })
  });
  await assert.rejects(
    () => service.publishKnowledge({
      runId: created.id,
      actor: owner
    }),
    { code: "VISUAL_RESEARCH_OBSERVATIONS_INCOMPLETE" }
  );
  assert.equal(db.visualResearchKnowledgeSnapshots.length, 0, "failed observations cannot produce a partial knowledge snapshot");
  const retryQuote = await service.getOperationQuote({ runId: created.id, phase: "observation_retry", sampleId: "sample-2", actor: owner });
  assert.deepEqual(retryQuote.operations, { observation: 1, synthesis: 0 });
  await assert.rejects(
    () => service.retryObservation({ runId: created.id, sampleId: "sample-2", confirm: true, quoteDigest: "0".repeat(64), actor: owner }),
    { code: "VISUAL_RESEARCH_QUOTE_STALE" }
  );
  const retried = await service.retryObservation({ runId: created.id, sampleId: "sample-2", confirm: true, quoteDigest: retryQuote.digest, actor: owner });
  assert.equal(retried.synthesis, null, "retrying evidence invalidates stale synthesis");
  assert.deepEqual(retried.decisions, []);
  assert.equal(retried.status, "analyzing_remaining");
  const retryClaim = await service.claimNextObservation(created.id);
  assert.equal(retryClaim.sampleId, "sample-2");
  await service.completeObservation({ ...retryClaim, runId: created.id, observation: observationFor("sample-2") });
  await assert.rejects(
    () => service.excludeObservation({ runId: created.id, sampleId: "sample-1", reason: "Ready evidence", actor: owner }),
    { code: "VISUAL_RESEARCH_SAMPLE_NOT_FAILED" }
  );
  await saveSynthesisForTest({
    runId: created.id,
    synthesis: synthesisFixture({
      summary: "Synthesis before exclusion.",
      denominators: { curated: 3, included: 3, ready: 2, failed: 1, excluded: 0 }
    })
  });
  await assert.rejects(
    () => service.excludeObservation({ runId: created.id, sampleId: "sample-3", reason: "See https://private.invalid/source", actor: owner }),
    { code: "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" }
  );
  const preExclusionDigest = visualResearchObservationDigest(await service.getRunInternal(created.id));
  const excluded = await service.excludeObservation({ runId: created.id, sampleId: "sample-3", reason: "Not in the intended hero set", actor: owner });
  assert.equal(excluded.synthesis, null, "excluding failed evidence invalidates stale synthesis");
  assert.deepEqual(excluded.decisions, []);
  await assert.rejects(
    () => saveSynthesisForTest({
      runId: created.id,
      expectedObservationDigest: preExclusionDigest,
      synthesis: synthesisFixture({
        summary: "Stale synthesis after exclusion.",
        denominators: { curated: 3, included: 3, ready: 2, failed: 1, excluded: 0 }
      })
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_CLAIM_STALE" },
    "atomic synthesis save rejects an observation digest invalidated by exclusion"
  );

  const internal = await service.getRunInternal(created.id);
  assert.equal(internal.samples.find(({ sampleId }) => sampleId === "sample-2").attempts, 2, "retry retains individual attempt history");
  assert.equal(Object.hasOwn(internal.samples.find(({ sampleId }) => sampleId === "sample-3"), "observation"), false, "excluded samples retain no observation");
  const projected = await service.getRunPublic(created.id, owner);
  assert.deepEqual(projected.denominators, { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 });
  assert.equal(projected.counts.analysisDenominator, 2);
  assert.equal(JSON.stringify(projected).includes("private/reference"), false);
  assert.equal(JSON.stringify(projected).includes("private.invalid"), false);
  assert.equal(projected.samples.find(({ sampleId }) => sampleId === "sample-1").modelMeta.resolvedModel, "vision-test-v1");

  await assert.rejects(
    () => saveSynthesisForTest({
      runId: created.id,
      synthesis: synthesisFixture({
        summary: "See https://private.invalid/raw-result",
        denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 }
      })
    }),
    { code: "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" }
  );
  await assert.rejects(
    () => saveSynthesisForTest({
      runId: created.id,
      synthesis: synthesisFixture({
        summary: "Authorization: Bearer visual-research-secret",
        denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 }
      })
    }),
    { code: "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" }
  );
  const supportingEvidence = [{
    sampleId: "sample-1",
    fieldIds: ["D03.F017"]
  }];
  await assert.rejects(
    () => saveSynthesisForTest({
      runId: created.id,
      synthesis: synthesisFixture({
        summary: "Unsupported rule fixture.",
        denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 },
        rules: [synthesisRule({ ruleId: "rule-no-evidence", statement: "Keep the subject centered.", supportingEvidence: [] })]
      })
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" }
  );
  await assert.rejects(
    () => saveSynthesisForTest({
      runId: created.id,
      synthesis: synthesisFixture({
        summary: "Unexpected provider payload fixture.",
        denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 },
        providerPayload: { responseBody: { choices: [], token: "visual-research-secret" } }
      })
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" }
  );
  for (const [index, statement] of [
    "This composition increases sales.",
    "This layout leads to higher conversion.",
    "This image will sell better.",
    "这种构图会提高转化率."
  ].entries()) {
    await assert.rejects(
      () => saveSynthesisForTest({
        runId: created.id,
        synthesis: synthesisFixture({
          summary: "Unsupported causal fixture.",
          denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 },
          rules: [synthesisRule({ ruleId: `rule-causal-${index}`, statement, supportingEvidence })]
        })
      }),
      { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" }
    );
  }
  const allowedChinese = await saveSynthesisForTest({
    runId: created.id,
    synthesis: synthesisFixture({
      summary: "这些图像采用清晰的主体层级。",
      denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 },
      rules: [synthesisRule({ ruleId: "rule-neutral-chinese", statement: "这种构图采用居中主体和留白背景。", supportingEvidence })]
    })
  });
  assert.equal(allowedChinese.rules[0].statement, "这种构图采用居中主体和留白背景。", "neutral Chinese visual descriptions remain allowed");
  await saveSynthesisForTest({
    runId: created.id,
    synthesis: synthesisFixture({
      summary: "Criticality projection fixture.",
      denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 },
      rules: [
        synthesisRule({
          ruleId: "rule-critical",
          statement: "Keep the confirmed product type unchanged.",
          supportingEvidence: [{ sampleId: "sample-1", fieldIds: ["D01.F001"] }]
        }),
        synthesisRule({ ruleId: "rule-optional", statement: "Keep the subject centered.", supportingEvidence })
      ]
    })
  });
  const criticalProjection = await service.getRunPublic(created.id, owner);
  assert.deepEqual(criticalProjection.criticalRuleIds, ["rule-critical"], "public runs expose ontology-derived critical rule ids");
  assert.equal(criticalProjection.synthesis.rules.find((item) => item.ruleId === "rule-critical").requiresOwnerDecision, true);
  assert.equal(criticalProjection.synthesis.rules.find((item) => item.ruleId === "rule-optional").requiresOwnerDecision, false);
  const synthesis = synthesisFixture({
    summary: "Centered hero compositions recur in the included set.",
    denominators: { curated: 3, included: 2, ready: 2, failed: 0, excluded: 1 },
    rules: [synthesisRule({ ruleId: "rule-1", statement: "Keep the hero subject centrally dominant.", supportingEvidence })]
  });
  await saveSynthesisForTest({ runId: created.id, synthesis });
  await assert.rejects(
    () => service.recordRuleDecision({ runId: created.id, ruleId: "rule-1", decision: "accepted", rationale: "See https://private.invalid/review", actor: owner }),
    { code: "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" }
  );
  await assert.rejects(
    () => service.recordRuleDecision({ runId: created.id, ruleId: "rule-1", decision: "accepted", rationale: "Authorization: Bearer visual-research-secret", actor: owner }),
    { code: "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED" }
  );
  const decided = await service.recordRuleDecision({ runId: created.id, ruleId: "rule-1", decision: "accepted", rationale: "Matches the curated set", actor: owner });
  assert.equal(decided.decisions[0].machineStatement, synthesis.rules[0].statement);
  const published = await service.publishKnowledge({ runId: created.id, actor: owner });
  const publishedKnowledge = validateVisualResearchKnowledge(published, artifactAuthority);
  assert.equal(publishedKnowledge.rules[0].ownerDecision.decision, "accepted");
  assert.equal(publishedKnowledge.ownerId, owner.id);
  assert.equal(db.visualResearchKnowledgeSnapshots.length, 1);
  const publishedInternal = await service.getRunInternal(created.id);
  assert.equal(publishedInternal.status, "published");
  assert.equal(publishedInternal.knowledgeSnapshotId, published.payloadDigest);
  await assert.rejects(
    () => saveSynthesisForTest({ runId: created.id, synthesis: { ...synthesis, summary: "Changed after publication." } }),
    { code: "VISUAL_RESEARCH_PUBLISHED_IMMUTABLE" }
  );
  await assert.rejects(
    () => service.excludeObservation({ runId: created.id, sampleId: "sample-1", actor: owner }),
    { code: "VISUAL_RESEARCH_PUBLISHED_IMMUTABLE" }
  );
  assert.deepEqual(await service.getRunInternal(created.id), publishedInternal, "publication freezes observations, synthesis, decisions, and snapshot binding");

  return { runId: created.id, attempts: internal.samples.find(({ sampleId }) => sampleId === "sample-2").attempts };
}

async function verifyOneImageCompletionQuote() {
  let oneImageDb = {
    visualAnnotationProjects: [project],
    visualAnnotationSamples: [sample("sample-1", "asset-1")],
    referenceAssets: [{ id: "asset-1", ownerUserId: owner.id }],
    visualResearchRuns: [],
    visualResearchKnowledgeSnapshots: []
  };
  let oneImageSequence = 0;
  const oneImageService = createVisualResearchService({
    readDatabase: async () => oneImageDb,
    updateDatabase: async (updater) => { oneImageDb = await updater(oneImageDb); return oneImageDb; },
    createId: (prefix) => `${prefix}-one-${++oneImageSequence}`,
    clock: () => new Date("2026-08-14T00:00:00.000Z"),
    projectService: { getProjectInternal: async () => oneImageDb.visualAnnotationProjects[0] },
    resolveVisualResearchProviderContract: ({ researchQuestion }) => canonicalProviderContract(researchQuestion),
    resolveVisualAnalyzerConfig: () => ({ provider: "mock", model: "vision-test" })
  });
  const run = await oneImageService.createRun({ projectId: project.id, researchQuestion: "One image research", actor: owner });
  const smokeQuote = await oneImageService.getOperationQuote({ runId: run.id, phase: "smoke", actor: owner });
  await oneImageService.approveSmoke({ runId: run.id, confirm: true, quoteDigest: smokeQuote.digest, actor: owner });
  const claim = await oneImageService.claimNextObservation(run.id);
  await oneImageService.completeObservation({ ...claim, runId: run.id, observation: observationFor("sample-1") });
  const completionQuote = await oneImageService.getOperationQuote({ runId: run.id, phase: "completion", actor: owner });
  assert.deepEqual(completionQuote.operations, { observation: 0, synthesis: 1 });
  assert.equal(completionQuote.totalCalls, 1);
  assert.equal(completionQuote.estimatedCostCny, 0.75);
}

async function verifySynthesisClaims() {
  const readyRun = {
    id: "synthesis-claim-run",
    projectId: project.id,
    ownerUserId: owner.id,
    researchQuestion: "Claim synthesis once",
    status: "awaiting_synthesis",
    manifestDigest,
    model: canonicalProviderContract("Claim synthesis once"),
    approvals: {
      smoke: { approvedBy: owner.id, approvedAt: now, provider: "mock", requestedModel: "vision-test" },
      remaining: { approvedBy: owner.id, approvedAt: now, provider: "mock", requestedModel: "vision-test" }
    },
    quotes: [],
    samples: [{
      sampleId: "sample-1",
      manifestSampleId: "sample-1-manifest",
      referenceAssetId: "asset-1",
      status: "ready",
      attempts: 1,
      observation: observationFor("sample-1")
    }],
    synthesis: null,
    decisions: [],
    createdBy: owner.id,
    createdAt: now,
    updatedAt: now
  };
  const observationDigest = visualResearchObservationDigest(readyRun);
  const completionPayload = createVisualResearchQuote({
    run: readyRun,
    phase: "completion",
    clock: () => new Date(now)
  });
  readyRun.quotes.push({
    id: "completion-quote",
    ...completionPayload,
    digest: quoteDigest(completionPayload, "completion-quote"),
    observationDigest,
    confirmedBy: owner.id,
    confirmedAt: now,
    consumed: { observation: 0, synthesis: 0 }
  });
  let claimDb = {
    visualResearchRuns: [readyRun],
    visualAnnotationSamples: [sample("sample-1", "asset-1")],
    referenceAssets: [{ id: "asset-1", ownerUserId: owner.id }]
  };
  let repositoryTail = Promise.resolve();
  const updateDatabase = (updater) => {
    const mutation = repositoryTail.then(async () => {
      claimDb = await updater(claimDb);
      return claimDb;
    });
    repositoryTail = mutation.catch(() => undefined);
    return mutation;
  };
  const dependencies = {
    readDatabase: async () => claimDb,
    updateDatabase,
    clock: () => new Date("2026-08-14T00:02:00.000Z"),
    projectService: { getProjectInternal: async () => project },
    resolveVisualResearchProviderContract: ({ researchQuestion }) => canonicalProviderContract(researchQuestion)
  };
  const serviceA = createVisualResearchService({ ...dependencies, createId: (prefix) => `${prefix}-a` });
  const serviceB = createVisualResearchService({ ...dependencies, createId: (prefix) => `${prefix}-b` });
  const [left, right] = await Promise.all([
    serviceA.claimSynthesis(readyRun.id),
    serviceB.claimSynthesis(readyRun.id)
  ]);
  assert.equal([left, right].filter(Boolean).length, 1, "two services sharing one repository produce one synthesis claim");
  const live = left || right;
  await serviceA.failSynthesis({
    runId: readyRun.id,
    claimId: live.claimId,
    expectedObservationDigest: live.observationDigest,
    failure: { category: "unavailable", retryable: true, rawResponse: "must-not-persist" }
  });
  const failed = await serviceA.getRunPublic(readyRun.id, owner);
  assert.equal(failed.synthesisWork.status, "failed");
  assert.deepEqual(failed.synthesisWork.failure, { category: "unavailable", retryable: true });
  assert.equal(JSON.stringify(failed).includes("must-not-persist"), false);
  await assert.rejects(
    () => serviceA.retrySynthesis({ runId: readyRun.id, confirm: true, quoteDigest: "0".repeat(64), actor: owner }),
    { code: "VISUAL_RESEARCH_QUOTE_STALE" }
  );
  const retryQuote = await serviceA.getOperationQuote({ runId: readyRun.id, phase: "synthesis_retry", actor: owner });
  await serviceA.retrySynthesis({ runId: readyRun.id, confirm: true, quoteDigest: retryQuote.digest, actor: owner });
  const retryClaim = await serviceB.claimSynthesis(readyRun.id);
  assert.ok(retryClaim);
  await assert.rejects(
    () => serviceA.completeSynthesis({
      runId: readyRun.id,
      claimId: live.claimId,
      expectedObservationDigest: live.observationDigest,
      synthesis: synthesisFixture({ summary: "Stale synthesis.", denominators: { curated: 1, included: 1, ready: 1, failed: 0, excluded: 0 } })
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_CLAIM_STALE" }
  );
  await serviceB.completeSynthesis({
    runId: readyRun.id,
    claimId: retryClaim.claimId,
    expectedObservationDigest: retryClaim.observationDigest,
    synthesis: synthesisFixture({ summary: "Durable synthesis.", denominators: { curated: 1, included: 1, ready: 1, failed: 0, excluded: 0 } })
  });
  const ready = await serviceA.getRunPublic(readyRun.id, owner);
  assert.equal(ready.synthesisWork.status, "ready");
  assert.equal(Object.hasOwn(ready.synthesisWork, "claim"), false, "public synthesis work never exposes its lease claim");
}

async function verifyExpiredClaimsAndTerminalReplacement() {
  const expiredObservationRun = {
    id: "expired-observation-run",
    projectId: project.id,
    ownerUserId: owner.id,
    researchQuestion: "Expire one observation claim",
    status: "analyzing_smoke",
    manifestDigest,
    model: canonicalProviderContract("Expire one observation claim"),
    approvals: { smoke: { approvedBy: owner.id, approvedAt: now, provider: "mock", requestedModel: "vision-test" }, remaining: null },
    quotes: [{
      id: "expired-observation-quote",
      digest: "e".repeat(64),
      phase: "smoke",
      sampleId: null,
      provider: "mock",
      requestedModel: "vision-test",
      providerContractDigest: canonicalProviderContract("Expire one observation claim").contractDigest,
      operations: { observation: 1, synthesis: 0 },
      totalCalls: 1,
      observationCostCny: 0.25,
      synthesisCostCny: 0.75,
      estimatedCostCny: 0.25,
      createdAt: "2026-08-14T00:00:00.000Z",
      expiresAt: "2026-08-14T00:15:00.000Z",
      observationDigest: "f".repeat(64),
      confirmedBy: owner.id,
      confirmedAt: "2026-08-14T00:00:00.000Z",
      consumed: { observation: 1, synthesis: 0 }
    }],
    samples: [{
      sampleId: "sample-1",
      manifestSampleId: "sample-1-manifest",
      referenceAssetId: "asset-1",
      status: "running",
      attempts: 1,
      claim: {
        claimId: "expired-observation-claim",
        claimedAt: "2026-08-14T00:00:00.000Z",
        leaseExpiresAt: "2026-08-14T00:05:00.000Z"
      }
    }],
    synthesis: null,
    decisions: [],
    createdBy: owner.id,
    createdAt: "2026-08-14T00:00:00.000Z",
    updatedAt: "2026-08-14T00:00:00.000Z"
  };
  const expiredSynthesisRun = {
    ...structuredClone(expiredObservationRun),
    id: "expired-synthesis-run",
    researchQuestion: "Expire one synthesis claim",
    model: canonicalProviderContract("Expire one synthesis claim"),
    approvals: {
      smoke: { approvedBy: owner.id, approvedAt: now, provider: "mock", requestedModel: "vision-test" },
      remaining: { approvedBy: owner.id, approvedAt: now, provider: "mock", requestedModel: "vision-test" }
    },
    samples: [{
      sampleId: "sample-1",
      manifestSampleId: "sample-1-manifest",
      referenceAssetId: "asset-1",
      status: "ready",
      attempts: 1,
      observation: observationFor("sample-1")
    }]
  };
  const synthesisObservationDigest = visualResearchObservationDigest(expiredSynthesisRun);
  expiredSynthesisRun.synthesisWork = {
    status: "running",
    observationDigest: synthesisObservationDigest,
    providerContractDigest: expiredSynthesisRun.model.contractDigest,
    attempts: 1,
    failure: null,
    claim: {
      claimId: "expired-synthesis-claim",
      claimedAt: "2026-08-14T00:00:00.000Z",
      leaseExpiresAt: "2026-08-14T00:05:00.000Z"
    },
    updatedAt: "2026-08-14T00:00:00.000Z"
  };
  expiredSynthesisRun.quotes = [{
    ...expiredSynthesisRun.quotes[0],
    id: "expired-synthesis-quote",
    digest: "a".repeat(64),
    phase: "completion",
    operations: { observation: 0, synthesis: 1 },
    totalCalls: 1,
    estimatedCostCny: 0.75,
    observationDigest: synthesisObservationDigest,
    consumed: { observation: 0, synthesis: 1 }
  }];
  let expiryDb = {
    visualResearchRuns: [expiredObservationRun, expiredSynthesisRun],
    visualAnnotationProjects: [project],
    visualAnnotationSamples: [sample("sample-1", "asset-1")],
    referenceAssets: [{ id: "asset-1", ownerUserId: owner.id }]
  };
  const expiryService = createVisualResearchService({
    readDatabase: async () => expiryDb,
    updateDatabase: async (updater) => { expiryDb = await updater(expiryDb); return expiryDb; },
    createId: (prefix) => `${prefix}-expiry`,
    clock: () => new Date("2026-08-14T00:10:00.000Z"),
    projectService: { getProjectInternal: async () => project },
    resolveVisualResearchProviderContract: ({ researchQuestion }) => canonicalProviderContract(researchQuestion)
  });

  assert.deepEqual(await expiryService.expireStaleClaims({ runId: expiredObservationRun.id }), {
    expiredObservationCount: 1,
    expiredSynthesisCount: 0
  });
  const expiredObservation = await expiryService.getRunInternal(expiredObservationRun.id);
  assert.equal(expiredObservation.samples[0].status, "failed");
  assert.deepEqual(expiredObservation.samples[0].failure, { category: "timeout", retryable: true });
  assert.equal(expiredObservation.samples[0].claim, undefined);
  const observationRetryQuote = await expiryService.getOperationQuote({
    runId: expiredObservationRun.id,
    phase: "observation_retry",
    sampleId: "sample-1",
    actor: owner
  });
  assert.equal(observationRetryQuote.operations.observation, 1);
  assert.equal(observationRetryQuote.confirmedAt, null);
  await assert.rejects(
    () => expiryService.completeObservation({
      runId: expiredObservationRun.id,
      sampleId: "sample-1",
      claimId: "expired-observation-claim",
      observation: observationFor("sample-1")
    }),
    { code: "VISUAL_RESEARCH_CLAIM_STALE" }
  );

  assert.deepEqual(await expiryService.expireStaleClaims({ runId: expiredSynthesisRun.id }), {
    expiredObservationCount: 0,
    expiredSynthesisCount: 1
  });
  const expiredSynthesis = await expiryService.getRunInternal(expiredSynthesisRun.id);
  assert.equal(expiredSynthesis.synthesisWork.status, "failed");
  assert.deepEqual(expiredSynthesis.synthesisWork.failure, { category: "timeout", retryable: true });
  assert.equal(expiredSynthesis.synthesisWork.claim, null);
  const synthesisRetryQuote = await expiryService.getOperationQuote({ runId: expiredSynthesisRun.id, phase: "synthesis_retry", actor: owner });
  assert.equal(synthesisRetryQuote.operations.synthesis, 1);
  assert.equal(synthesisRetryQuote.confirmedAt, null);
  await assert.rejects(
    () => expiryService.completeSynthesis({
      runId: expiredSynthesisRun.id,
      claimId: "expired-synthesis-claim",
      expectedObservationDigest: synthesisObservationDigest,
      synthesis: synthesisFixture({ summary: "Must stay stale.", denominators: { curated: 1, included: 1, ready: 1, failed: 0, excluded: 0 } })
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_CLAIM_STALE" }
  );

  const terminalRun = {
    ...structuredClone(expiredSynthesisRun),
    id: "terminal-contract-run",
    researchQuestion: "Original contract",
    model: canonicalProviderContract("Original contract"),
    status: "awaiting_synthesis",
    synthesisWork: {
      status: "failed",
      observationDigest: synthesisObservationDigest,
      providerContractDigest: canonicalProviderContract("Original contract").contractDigest,
      attempts: 1,
      failure: { category: "invalid_request", retryable: false },
      claim: null,
      updatedAt: "2026-08-14T00:06:00.000Z"
    }
  };
  let replacementDb = {
    visualResearchRuns: [terminalRun],
    visualAnnotationProjects: [project],
    visualAnnotationSamples: [sample("sample-1", "asset-1")],
    referenceAssets: [{ id: "asset-1", ownerUserId: owner.id }]
  };
  const replacementService = createVisualResearchService({
    readDatabase: async () => replacementDb,
    updateDatabase: async (updater) => { replacementDb = await updater(replacementDb); return replacementDb; },
    createId: () => "changed-contract-run",
    clock: () => new Date("2026-08-14T00:10:00.000Z"),
    projectService: { getProjectInternal: async () => project },
    resolveVisualResearchProviderContract: ({ researchQuestion }) => canonicalProviderContract(researchQuestion)
  });
  assert.equal((await replacementService.getRunPublic(terminalRun.id, owner)).status, "synthesis_failed_terminal");
  await assert.rejects(
    () => replacementService.createRun({ projectId: project.id, researchQuestion: "Original contract", actor: owner }),
    { code: "VISUAL_RESEARCH_RUN_ACTIVE" }
  );
  const replacement = await replacementService.createRun({ projectId: project.id, researchQuestion: "Changed contract", actor: owner });
  assert.equal(replacement.id, "changed-contract-run");
  assert.equal(replacementDb.visualResearchRuns.length, 2);
  assert.ok(replacementDb.visualResearchRuns.some(({ id }) => id === terminalRun.id), "the terminal run remains auditable");
}

async function main() {
  try {
    verifyProviderCatalog();
    await verifyJsonNormalization();
    await verifyPersistedProviderCompatibility();
    await verifySynthesisClaims();
    await verifyExpiredClaimsAndTerminalReplacement();
    await verifyOneImageCompletionQuote();
    const result = await verifyLifecycle();
    console.log(JSON.stringify({ ok: true, samples: 3, included: 2, ...result }, null, 2));
  } finally {
    await fs.rm(storageDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
