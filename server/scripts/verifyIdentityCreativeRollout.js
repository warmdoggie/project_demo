const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  assessRolloutGate,
  canCreateNewPlan,
  meetsGate,
  simulateRollback
} = require("../services/identityCreativeRolloutGate");
const { validateRuntimeConfig: validateRuntimeConfigRaw } = require("../config/validateRuntimeConfig");
const {
  assertPaidEvaluationAuthorized,
  loadEvaluationSet,
  parseEvaluationCliArgs,
  runOfflineEvaluation
} = require("../services/promptPipelineEvaluationService");
const { assertPipelineCreationEnabled, getPromptPipeline, resolvePipelineVersion } = require("../services/promptPipelineRegistry");

const TEST_DATABASE_URL = "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
const fixturePath = path.join(__dirname, "..", "fixtures", "identityCreativeEvaluationSet.json");
const externalNetworkGuardPath = path.join(__dirname, "externalNetworkGuardPreload.js");
const OFFLINE_CONTRACT_VERIFIERS = Object.freeze([
  "verifyIdentityCreativeClaimGate.js",
  "verifyIdentityCreativeTempCleanup.js",
  "verifyPromptCompiler.js",
  "verifyPromptVisualIr.js",
  "verifyPromptSuiteDiversity.js",
  "verifyPromptOptimization.js",
  "verifyPromptSuiteGeneration.js",
  "verifyProviderContracts.js",
  "verifyFidelityProvider.js",
  "verifyIdentityFidelityRepair.js",
  "verifyIdentityFidelityReportFlow.js",
  "verifyPausedFidelityRepair.js",
  "verifyMultiImageUpload.js",
  "verifyGenerationAdoptionMetrics.js",
  "verifyIdentityCreativeEvaluation.js"
]);
let cases = 0;

function check(condition, message) {
  cases += 1;
  assert.ok(condition, message);
}

function validateRuntimeConfig(env = {}) {
  return validateRuntimeConfigRaw({
    NODE_ENV: "development",
    STORAGE_DRIVER: "postgres",
    DATABASE_URL: TEST_DATABASE_URL,
    AI_PROVIDER: "apimart",
    ...env
  });
}

async function expectCode(action, code, message) {
  cases += 1;
  await assert.rejects(action, (error) => error?.code === code, message);
}

function verifyRolloutMetrics() {
  const fixedSamples = [
    ["transparent_reflective_bottle", "hero"],
    ["transparent_reflective_bottle", "product_detail"],
    ["transparent_reflective_bottle", "usage_scene"],
    ["dual_head_device", "hero"],
    ["dual_head_device", "product_detail"],
    ["dual_head_device", "usage_scene"],
    ["multi_sku_packaging", "hero"],
    ["multi_sku_packaging", "product_detail"],
    ["multi_sku_packaging", "usage_scene"],
    ["multi_style_reference", "hero"],
    ["multi_style_reference", "product_detail"],
    ["multi_style_reference", "usage_scene"]
  ];
  const resultFor = (pipelineVersion, model, [caseId, slotType]) => ({
    caseId,
    slotType,
    outputCount: 1,
    outputSha256s: [crypto.createHash("sha256").update(`${pipelineVersion}:${model}:${caseId}:${slotType}`).digest("hex")]
  });
  const paidBatchResult = {
    datasetVersion: "identity-creative-eval-v1",
    rubricVersion: "identity-creative-static-rubric-v1",
    batchId: "identity-creative-fixed-ab-v1",
    armResults: [
      {
        arm: { pipelineVersion: "legacy_v5", model: "gpt-image-1" },
        result: { sampleCount: fixedSamples.length, results: fixedSamples.map((sample) => resultFor("legacy_v5", "gpt-image-1", sample)) }
      },
      {
        arm: { pipelineVersion: "identity_creative_v1", model: "nano-banana-pro" },
        result: { sampleCount: fixedSamples.length, results: fixedSamples.map((sample) => resultFor("identity_creative_v1", "nano-banana-pro", sample)) }
      }
    ]
  };
  const reviews = paidBatchResult.armResults.flatMap(({ arm, result }) => result.results.map((sample, index) => ({
    pipelineVersion: arm.pipelineVersion,
    model: arm.model,
    caseId: sample.caseId,
    slotType: sample.slotType,
    outputSha256s: sample.outputSha256s,
    requiredAnchorsPassed: arm.pipelineVersion === "identity_creative_v1" ? (index === fixedSamples.length - 1 ? 4 : 10) : 0,
    requiredAnchorCount: arm.pipelineVersion === "identity_creative_v1" ? 10 : 0,
    obviousRepetition: arm.pipelineVersion === "identity_creative_v1" && index === 0,
    fallbackCopy: false,
    adopted: arm.pipelineVersion === "identity_creative_v1" || index < fixedSamples.length - 1,
    retryCount: arm.pipelineVersion === "legacy_v5" && index === fixedSamples.length - 1 ? 1 : 0
  })));
  const reviewArtifact = {
    kind: "controlled_paid_human_review_v1",
    datasetVersion: paidBatchResult.datasetVersion,
    batchId: paidBatchResult.batchId,
    batchResultSha256: crypto.createHash("sha256").update(JSON.stringify(paidBatchResult)).digest("hex"),
    humanReviewComplete: true,
    reviews
  };
  const accepted = {
    evidenceKind: "controlled_paid_human_review",
    evidence: { paidBatchResult, reviewArtifact }
  };
  check(meetsGate(accepted) === true, "The exact inclusive quality boundaries pass with real review evidence");
  const acceptedAssessment = assessRolloutGate(accepted);
  check(JSON.stringify(acceptedAssessment.metrics) === JSON.stringify({
    anchorPass: 0.95,
    repetition: 1 / 12,
    fallbackCopy: 0,
    adoptionLift: 1 - 11 / 12,
    retryDelta: -1 / 12
  }), "Rollout metrics are derived from the batch-bound complete review artifact");
  check(meetsGate({ ...accepted, evidenceKind: "offline_static_quality_proxy" }) === false,
    "Offline evidence cannot pass the production gate");
  const favorableSubsetBatch = {
    ...paidBatchResult,
    armResults: paidBatchResult.armResults.map((entry, index) => ({
      arm: entry.arm,
      result: { sampleCount: 1, results: [entry.result.results[index === 0 ? 11 : 1]] }
    }))
  };
  const favorableKeys = new Set(favorableSubsetBatch.armResults.flatMap(({ arm, result }) => result.results.map((sample) => (
    [arm.pipelineVersion, arm.model, sample.caseId, sample.slotType].join(":")
  ))));
  const favorableSubsetReview = {
    ...reviewArtifact,
    batchResultSha256: crypto.createHash("sha256").update(JSON.stringify(favorableSubsetBatch)).digest("hex"),
    reviews: reviewArtifact.reviews.filter((review) => favorableKeys.has(
      [review.pipelineVersion, review.model, review.caseId, review.slotType].join(":")
    ))
  };
  check(meetsGate({
    ...accepted,
    evidence: { paidBatchResult: favorableSubsetBatch, reviewArtifact: favorableSubsetReview }
  }) === false, "A favorable subset cannot masquerade as the complete fixed evaluation batch");
  const evidenceMutations = [
    { ...reviewArtifact, reviews: [] },
    { ...reviewArtifact, humanReviewComplete: false },
    { ...reviewArtifact, batchResultSha256: "a".repeat(64) },
    { ...reviewArtifact, batchId: "other-batch" },
    { ...reviewArtifact, reviews: reviewArtifact.reviews.slice(0, 23) },
    { ...reviewArtifact, reviews: reviewArtifact.reviews.map((review, index) => index === 23
      ? { ...review, outputSha256s: ["5".repeat(64)] } : review) }
  ];
  for (const mutation of evidenceMutations) {
    check(meetsGate({ ...accepted, evidence: { paidBatchResult, reviewArtifact: mutation } }) === false,
      "Rollout gate rejects incomplete, unbound, or tampered review evidence");
  }
  const metricMutations = [
    { requiredAnchorsPassed: 3 },
    { obviousRepetition: true },
    { fallbackCopy: true },
    { adopted: false },
    { retryCount: 2 }
  ];
  for (const [index, mutation] of metricMutations.entries()) {
    const reviews = reviewArtifact.reviews.map((review, reviewIndex) => reviewIndex === 23 ? { ...review, ...mutation } : review);
    check(meetsGate({
      ...accepted,
      anchorPass: 1, repetition: 0, fallbackCopy: 0, adoptionLift: 1, retryDelta: -1,
      evidence: { paidBatchResult, reviewArtifact: { ...reviewArtifact, reviews } }
    }) === false,
      `Rollout gate derives and rejects failed review metric ${index + 1}`);
  }
  const assessment = assessRolloutGate({ ...accepted, evidenceKind: "offline_static_quality_proxy" });
  check(assessment.passed === false && assessment.reason === "REAL_OUTCOME_EVIDENCE_REQUIRED",
    "Offline request quality never masquerades as the production adoption/cost gate");
}

function verifyConfiguration() {
  const enabledEnv = {
    PROMPT_PIPELINE_DEFAULT: "legacy_v5",
    PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "true",
    AI_PROVIDER: "apimart",
    APIMART_API_KEY: "test-key",
    APIMART_BASE_URL: "https://apimart.invalid/v1",
    APIMART_IMAGE_MODEL: "nano-banana-pro",
    VISUAL_ANALYZER_PROVIDER: "mock",
    CREATIVE_CONCEPT_PLANNER_PROVIDER: "mock",
    LAYOUT_PLANNER_PROVIDER: "mock",
    COPY_AGENT_PROVIDER: "mock"
  };
  check(validateRuntimeConfig({}).errors.length === 0, "Runtime defaults remain classic-only legacy_v5/disabled");
  check(validateRuntimeConfig({
    PROMPT_PIPELINE_DEFAULT: "identity_creative_v1",
    PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false"
  }).errors.some((message) => message.includes("cannot be identity_creative_v1")),
  "An identity default cannot bypass the closed feature switch");
  check(validateRuntimeConfig({ PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "yes" }).errors.some((message) => (
    message.includes("PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED")
  )), "Unsupported feature-switch values fail closed");
  check(assertPipelineCreationEnabled("identity_creative_v1", {
    PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: " TRUE "
  }) === "identity_creative_v1", "Runtime gate and startup validation normalize the enabled switch identically");
  assert.throws(() => assertPipelineCreationEnabled("identity_creative_v1", {
    PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: " false "
  }), (error) => error?.code === "PIPELINE_DISABLED");
  cases += 1;
  check(validateRuntimeConfig({
    CREATIVE_CONCEPT_PLANNER_PROVIDER: "invalid provider",
    LAYOUT_PLANNER_PROVIDER: "invalid provider"
  }).errors.length === 0, "Disabled classic-only deployments ignore optional identity-only role configuration");
  check(validateRuntimeConfig(enabledEnv).errors.length === 0, "A complete mock-role identity rollout configuration is valid offline");
  check(validateRuntimeConfig({ ...enabledEnv, AI_PROVIDER: "openai", OPENAI_API_KEY: "test" }).errors.some((message) => (
    message.includes("AI_PROVIDER=apimart")
  )), "Enabled identity execution is pinned to APIMart");
  check(validateRuntimeConfig({ ...enabledEnv, APIMART_IMAGE_MODEL: "other-model" }).errors.some((message) => (
    message.includes("Nano Banana Pro")
  )), "Enabled identity execution rejects an unverified image model");
  check(validateRuntimeConfig({ ...enabledEnv, CREATIVE_CONCEPT_PLANNER_PROVIDER: "" }).errors.some((message) => (
    message.includes("CREATIVE_CONCEPT_PLANNER_PROVIDER")
  )), "Enabled identity planning requires its concept role");
  check(validateRuntimeConfig({
    ...enabledEnv,
    VISUAL_ANALYZER_PROVIDER: "openai",
    VISUAL_ANALYZER_MODEL: "gpt-5.6-sol",
    PROMPT_PROVIDER_OPENAI_BASE_URL: "https://openai.invalid/v1",
    PROMPT_PROVIDER_OPENAI_API_KEY: "test-key"
  }).errors.some((message) => message.includes("Responses adapter")),
  "Enabled identity roles reject a model whose required API style is unsupported");
  check(validateRuntimeConfig({ ...enabledEnv, NODE_ENV: "production" }).errors.some((message) => (
    message.includes("must use a real Provider in production")
  )), "Production identity rollout rejects Mock prompt roles");
}

async function verifyOfflineEvaluationAndPaidAuthorization() {
  const dataset = loadEvaluationSet(fixturePath);
  const batchId = dataset.batches[0].id;
  const offline = await runOfflineEvaluation(dataset, batchId);
  check(offline.measurementKind === "offline_static_quality_proxy" && offline.providerCalls === 0,
    "Offline fixed-set evaluation proves request quality only and reports zero Provider calls");
  check(meetsGate({
    evidenceKind: offline.measurementKind,
    anchorPass: 1,
    repetition: 0,
    fallbackCopy: 0,
    adoptionLift: 1,
    retryDelta: -1
  }) === false, "A perfect offline proxy cannot pass the production rollout gate");
  check(assertPaidEvaluationAuthorized({ paid: false, batchId, env: {
    ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true"
  }, dataset }) === false, "ALLOW_PAID alone never authorizes an evaluation");
  assert.throws(() => assertPaidEvaluationAuthorized({ paid: true, batchId: "", env: {
    ALLOW_PAID_IDENTITY_CREATIVE_EVAL: "true"
  }, dataset }), /--batch/);
  cases += 1;
  assert.throws(() => assertPaidEvaluationAuthorized({ paid: true, batchId, env: {}, dataset }), /ALLOW_PAID/);
  cases += 1;
  check(parseEvaluationCliArgs(["--paid", "--batch", batchId]).paid === true,
    "Paid mode requires the explicit CLI marker and fixed batch ID together");
}

async function verifyRollbackExecutionBoundary() {
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-identity-rollout-"));
  process.env.PROMPT_PIPELINE_DEFAULT = "identity_creative_v1";
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
  process.env.AI_PROVIDER = "apimart";

  let fetchCalls = 0;
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCalls += 1;
    throw new Error("Rollout verification forbids fetch");
  };

  const generationProvider = require("../providers/generationProvider");
  const originalGenerate = generationProvider.generate;
  const originalCompileRequest = generationProvider.compileRequest;
  let providerCalls = 0;
  generationProvider.generate = async () => { providerCalls += 1; throw new Error("Provider must remain unreachable"); };
  generationProvider.compileRequest = async () => { providerCalls += 1; throw new Error("Provider compiler must remain unreachable"); };

  try {
    const { ensureDatabase, readDatabase, updateDatabase } = require("../repositories/storageRepository");
    const generationService = require("../services/generationService");
    const generationRunner = require("../services/generationRunner");
    const promptOptimizationService = require("../services/promptOptimizationService");
    const { startPromptSuiteGeneration } = require("../services/promptSuiteGenerationService");
    const actor = { id: "designer_rollout", role: "designer" };
    await ensureDatabase();
    await updateDatabase((db) => ({
      ...db,
      tasks: [{ id: "task_identity", ownerUserId: actor.id, ownershipState: "owned", workflowType: "suite" }],
      promptOptimizationPlans: [
        { id: "plan_identity", taskId: "task_identity", pipelineVersion: "identity_creative_v1", status: "confirmed", suiteSlots: [{ slotInstanceId: "hero:1", slotIndex: 1, slotType: "hero" }] },
        { id: "plan_identity_draft", taskId: "task_identity", pipelineVersion: "identity_creative_v1", status: "draft", factsSnapshot: { sourceAssetIds: [] }, styleReferenceAssetIds: [], selectedSlotIds: [] },
        { id: "plan_historical", taskId: "task_identity", status: "draft" }
      ],
      promptOptimizationItems: [{ id: "item_identity", taskId: "task_identity", planId: "plan_identity", pipelineVersion: "identity_creative_v1", slotInstanceId: "hero:1", slotIndex: 1, slotType: "hero" }],
      generationJobs: [{
        id: "job_identity", taskId: "task_identity", promptOptimizationItemId: "item_identity", pipelineVersion: "identity_creative_v1",
        status: "running", requestedCount: 1, inputAssetIds: [], slots: [{ id: "slot_identity", index: 1, status: "polling", upstreamTaskId: "accepted-task-1", providerStatus: "submitted", attemptCount: 1 }]
      }],
      generatedVersions: [{ id: "version_identity", taskId: "task_identity", jobId: "job_identity", slotId: "slot_identity", promptOptimizationItemId: "item_identity" }]
    }));

    check(resolvePipelineVersion({}, {}) === "legacy_v5", "No selection still resolves to the legacy fallback");
    check(resolvePipelineVersion({ pipelineVersion: "legacy_v5" }, {
      PROMPT_PIPELINE_DEFAULT: "identity_creative_v1",
      PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "true"
    }) === "legacy_v5", "An explicit legacy Plan stays legacy while identity is enabled");
    check(resolvePipelineVersion({}, {
      PROMPT_PIPELINE_DEFAULT: "legacy_v5",
      PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false"
    }) === "legacy_v5", "Rollback resolves new unversioned selection to legacy");
    check(canCreateNewPlan({ defaultVersion: "identity_creative_v1", enabled: false }) === false,
      "Closed identity default cannot create a new Plan");

    const identityRead = await promptOptimizationService.getPromptOptimization("plan_identity", actor);
    const historicalRead = await promptOptimizationService.getPromptOptimization("plan_historical", actor);
    check(identityRead.plan.pipelineVersion === "identity_creative_v1", "Stored identity records remain readable after rollback");
    check(historicalRead.plan.pipelineVersion === "legacy_v5", "Historical missing versions read as legacy without backfill");
    const before = await readDatabase();
    const { databasePath } = require("../repositories/jsonRepository");

    await expectCode(() => promptOptimizationService.createPromptOptimization({
      taskId: "task_identity", pipelineVersion: "identity_creative_v1"
    }, actor), "PIPELINE_DISABLED", "Rollback blocks identity Plan creation");
    await expectCode(() => promptOptimizationService.analyzePromptOptimization("plan_identity_draft", actor),
      "PIPELINE_DISABLED", "Rollback blocks identity analysis execution");
    await expectCode(() => promptOptimizationService.generatePlanItems("plan_identity", actor),
      "PIPELINE_DISABLED", "Rollback blocks identity planning execution");
    await expectCode(() => promptOptimizationService.startItemGeneration("item_identity", {}, actor),
      "PIPELINE_DISABLED", "Rollback blocks identity item generation");
    await expectCode(() => startPromptSuiteGeneration("plan_identity", {}, actor),
      "PIPELINE_DISABLED", "Rollback blocks identity suite generation even when an old Job exists");
    await expectCode(() => generationService.createFidelityRepairJob("version_identity", actor),
      "PIPELINE_DISABLED", "Rollback blocks identity repair before canonical state changes");
    await expectCode(() => generationRunner.retryGenerationSlot("job_identity", "slot_identity", actor),
      "PIPELINE_DISABLED", "Rollback blocks polling an already accepted Provider task");
    await new Promise((resolve) => setTimeout(resolve, 25));
    const storageMtimeBeforeRecovery = (await fs.stat(databasePath)).mtimeMs;
    const recovered = await generationRunner.recoverInterruptedJobs();
    const storageMtimeAfterRecovery = (await fs.stat(databasePath)).mtimeMs;
    check(!recovered.includes("job_identity"), "Startup recovery does not execute or rewrite disabled identity Jobs");
    check(storageMtimeAfterRecovery === storageMtimeBeforeRecovery,
      "Startup recovery performs no storage write when every recoverable Job belongs to a disabled pipeline");
    await new Promise((resolve) => setTimeout(resolve, 25));

    const after = await readDatabase();
    check(JSON.stringify(after) === JSON.stringify(before), "Every rollback-blocked operation leaves stored records byte-for-byte unchanged");
    check(after.generationJobs.length === before.generationJobs.length, "Rollback creates no Generation Job");
    check(after.generationJobs[0].slots[0].upstreamTaskId === "accepted-task-1", "Rollback preserves the accepted Provider task for audit without resubmission");
    check(providerCalls === 0 && fetchCalls === 0, "Dry-run and rollback invoke no Provider compiler, Provider, or fetch boundary");

    const sourceEnv = { PROMPT_PIPELINE_DEFAULT: "identity_creative_v1", PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "true", KEEP: "unchanged" };
    const sourceSnapshot = JSON.stringify(sourceEnv);
    const rollback = simulateRollback(sourceEnv);
    check(JSON.stringify(sourceEnv) === sourceSnapshot, "Rollback dry-run never mutates the supplied environment");
    check(rollback.proposedEnv.PROMPT_PIPELINE_DEFAULT === "legacy_v5"
      && rollback.proposedEnv.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED === "false",
    "Rollback dry-run proposes exactly the two safe environment values");
    check(rollback.sideEffects.deployments === 0 && rollback.sideEffects.deletedRecords === 0
      && rollback.sideEffects.cancelledJobs === 0 && rollback.sideEffects.resubmittedJobs === 0,
    "Rollback simulation has no deployment, deletion, cancellation, or resubmission side effect");
    return { providerCalls, localFetchCalls: fetchCalls };
  } finally {
    generationProvider.generate = originalGenerate;
    generationProvider.compileRequest = originalCompileRequest;
    global.fetch = originalFetch;
  }
}

function readNetworkAudit(auditFile) {
  if (!fsSync.existsSync(auditFile)) return [];
  return fsSync.readFileSync(auditFile, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function guardNodeOptions(existing = "") {
  return [String(existing || "").trim(), `--require=${externalNetworkGuardPath}`].filter(Boolean).join(" ");
}

function withTemporaryDirectorySync(prefix, operation) {
  let directory;
  try {
    directory = fsSync.mkdtempSync(path.join(os.tmpdir(), prefix));
    return operation(directory);
  } finally {
    if (directory) fsSync.rmSync(directory, { recursive: true, force: true });
  }
}

function verifyExternalNetworkGuardInDirectory(guardProbeDir) {
  const safetyPreloadPath = path.join(guardProbeDir, "safety-preload.cjs");
  const externalAuditFile = path.join(guardProbeDir, "external.jsonl");
  const tlsAuditFile = path.join(guardProbeDir, "tls.jsonl");
  const localAuditFile = path.join(guardProbeDir, "local.jsonl");
  fsSync.writeFileSync(safetyPreloadPath, `
const originalFetch = global.fetch;
const tls = require("node:tls");
const originalTlsConnect = tls.connect;
global.fetch = async function safetyFetch(input, options) {
  const target = new URL(typeof input === "string" ? input : input.url);
  if (target.hostname === "example.com") {
    const error = new Error("Safety preload blocked an unaudited external request");
    error.code = "SAFETY_PRELOAD_BLOCKED";
    throw error;
  }
  return originalFetch(input, options);
};
tls.connect = function safetyTlsConnect(...args) {
  const options = args.find((value) => value && typeof value === "object") || {};
  if (options.host === "example.com" || options.hostname === "example.com") {
    const error = new Error("Safety preload blocked an unaudited external TLS connection");
    error.code = "SAFETY_PRELOAD_BLOCKED";
    throw error;
  }
  return originalTlsConnect.apply(this, args);
};
`, "utf8");

  const commonArgs = ["--require", safetyPreloadPath, "--require", externalNetworkGuardPath, "-e"];
  const externalProbe = spawnSync(process.execPath, [...commonArgs, `
(async () => {
  try {
    await fetch("https://example.com");
    throw new Error("External fetch unexpectedly completed");
  } catch (error) {
    if (error.code !== "EXTERNAL_NETWORK_BLOCKED") throw error;
    console.log("guard-blocked");
  }
})().catch((error) => { console.error(error); process.exit(1); });
`], {
    cwd: path.resolve(__dirname, "..", ".."),
    encoding: "utf8",
    env: { ...process.env, FRAME_EXTERNAL_NETWORK_AUDIT_FILE: externalAuditFile, FRAME_EXTERNAL_NETWORK_CHILD: "external-fetch-probe" },
    timeout: 10000,
    windowsHide: true
  });
  check(externalProbe.status === 0 && externalProbe.stdout.includes("guard-blocked"),
    `The preload must block the deliberate external fetch before the safety fallback:\n${externalProbe.stdout}\n${externalProbe.stderr}`);
  const externalEvents = readNetworkAudit(externalAuditFile);
  check(externalEvents.filter((event) => event.classification === "external").length === 1,
    "The deliberate external fetch is appended to the dynamic audit exactly once");

  const tlsProbe = spawnSync(process.execPath, [...commonArgs, `
const tls = require("node:tls");
try {
  tls.connect(443, { host: "example.com" });
  throw new Error("External TLS connect unexpectedly returned");
} catch (error) {
  if (error.code !== "EXTERNAL_NETWORK_BLOCKED") throw error;
  console.log("tls-guard-blocked");
}
`], {
    cwd: path.resolve(__dirname, "..", ".."),
    encoding: "utf8",
    env: { ...process.env, FRAME_EXTERNAL_NETWORK_AUDIT_FILE: tlsAuditFile, FRAME_EXTERNAL_NETWORK_CHILD: "external-tls-probe" },
    timeout: 10000,
    windowsHide: true
  });
  check(tlsProbe.status === 0 && tlsProbe.stdout.includes("tls-guard-blocked"),
    `The preload must resolve and block tls.connect(port, { host }):\n${tlsProbe.stdout}\n${tlsProbe.stderr}`);
  const tlsEvents = readNetworkAudit(tlsAuditFile);
  check(tlsEvents.filter((event) => event.classification === "external" && event.transport === "tls.connect").length === 1,
    "The deliberate TLS target is dynamically audited at the TLS boundary");

  const localProbe = spawnSync(process.execPath, [...commonArgs, `
const http = require("node:http");
const server = http.createServer((_request, response) => response.end("loopback-ok"));
server.listen(0, "127.0.0.1", async () => {
  try {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/probe");
    if (await response.text() !== "loopback-ok") throw new Error("Unexpected loopback response");
    console.log("loopback-ok");
  } finally {
    server.close();
  }
});
`], {
    cwd: path.resolve(__dirname, "..", ".."),
    encoding: "utf8",
    env: { ...process.env, FRAME_EXTERNAL_NETWORK_AUDIT_FILE: localAuditFile, FRAME_EXTERNAL_NETWORK_CHILD: "loopback-fetch-probe" },
    timeout: 10000,
    windowsHide: true
  });
  check(localProbe.status === 0 && localProbe.stdout.includes("loopback-ok"),
    `The preload must allow a real loopback HTTP request:\n${localProbe.stdout}\n${localProbe.stderr}`);
  const localEvents = readNetworkAudit(localAuditFile);
  check(localEvents.some((event) => event.classification === "local")
    && localEvents.every((event) => event.classification !== "external"),
  "Loopback requests are audited as local and never misclassified as external");
  return {
    blockedProbeAttempts: externalEvents.filter((event) => event.classification === "external").length
      + tlsEvents.filter((event) => event.classification === "external").length,
    localTestRequests: localEvents.filter((event) => event.classification === "local").length
  };
}

function verifyExternalNetworkGuard() {
  return withTemporaryDirectorySync("frame-network-guard-probe-", verifyExternalNetworkGuardInDirectory);
}

function verifyTaskContractMatrix(auditFile) {
  let reportedProviderCalls = 0;
  let providerReportingChildren = 0;
  let paidCliInvocations = 0;
  for (const fileName of OFFLINE_CONTRACT_VERIFIERS) {
    const childEnv = { ...process.env, NODE_ENV: "test", PROMPT_PIPELINE_DEFAULT: "legacy_v5" };
    delete childEnv.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
    childEnv.FRAME_EXTERNAL_NETWORK_AUDIT_FILE = auditFile;
    childEnv.FRAME_EXTERNAL_NETWORK_CHILD = fileName;
    childEnv.NODE_OPTIONS = guardNodeOptions(childEnv.NODE_OPTIONS);
    const childArgs = [path.join(__dirname, fileName)];
    paidCliInvocations += childArgs.includes("--paid") ? 1 : 0;
    const result = spawnSync(process.execPath, childArgs, {
      cwd: path.resolve(__dirname, "..", ".."),
      encoding: "utf8",
      env: childEnv,
      timeout: 120000,
      windowsHide: true
    });
    check(result.status === 0,
      `${fileName} failed in offline rollout aggregation:\n${result.stdout || ""}\n${result.stderr || ""}`);
    const reported = [...String(result.stdout || "").matchAll(/"providerCalls"\s*:\s*(\d+)/g)]
      .map((match) => Number(match[1]));
    if (reported.length) {
      providerReportingChildren += 1;
      reportedProviderCalls += reported.reduce((sum, value) => sum + value, 0);
    }
    check(readNetworkAudit(auditFile).every((event) => event.classification !== "external"),
      `${fileName} attempted an external network target during offline aggregation`);
  }
  check(providerReportingChildren > 0, "Provider-call totals are derived from explicit child verifier reports");
  check(paidCliInvocations === 0, "The rollout aggregation never invokes a child with --paid");
  const networkEvents = readNetworkAudit(auditFile);
  return {
    reportedProviderCalls,
    providerReportingChildren,
    paidCliInvocations,
    localTestRequests: networkEvents.filter((event) => event.classification === "local").length,
    externalNetworkAttempts: networkEvents.filter((event) => event.classification === "external").length
  };
}

async function main() {
  verifyRolloutMetrics();
  verifyConfiguration();
  await verifyOfflineEvaluationAndPaidAuthorization();
  const rollbackMetrics = await verifyRollbackExecutionBoundary();
  const guardMetrics = verifyExternalNetworkGuard();
  const matrixMetrics = withTemporaryDirectorySync("frame-rollout-network-audit-", (matrixAuditDir) => (
    verifyTaskContractMatrix(path.join(matrixAuditDir, "audit.jsonl"))
  ));
  check(getPromptPipeline("legacy_v5").version === "legacy_v5"
    && getPromptPipeline("identity_creative_v1").version === "identity_creative_v1",
  "Both rollout and fallback pipeline registrations remain available");
  console.log(JSON.stringify({
    ok: true,
    cases,
    providerCalls: rollbackMetrics.providerCalls + matrixMetrics.reportedProviderCalls,
    providerCallScope: `rollback boundary spies + ${matrixMetrics.providerReportingChildren} child report(s)`,
    paidCalls: matrixMetrics.paidCliInvocations,
    paidCallScope: "aggregated child CLI invocations carrying --paid",
    localTestRequests: guardMetrics.localTestRequests + matrixMetrics.localTestRequests,
    externalNetworkAttempts: matrixMetrics.externalNetworkAttempts,
    guardProbeBlockedExternalAttempts: guardMetrics.blockedProbeAttempts
  }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { main, withTemporaryDirectorySync };
