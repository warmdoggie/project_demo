const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Pool } = require("pg");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { providerContract: buildProviderContract, quoteDigest, quotePayload } = require("../visualResearch/providerQuote");

const NOW = "2026-08-07T01:00:00.000Z";

function project(id, overrides = {}) {
  return {
    id,
    name: id,
    status: "draft",
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:00:00.000Z",
    ...overrides
  };
}

function finalization(activeProject, sampleCount = 3) {
  const digest = `digest-${activeProject.id}`;
  return {
    project: {
      ...activeProject,
      status: "prepared",
      preparedManifest: { payloadDigest: digest },
      preparedManifestDigest: digest,
      updatedAt: NOW
    },
    samples: Array.from({ length: sampleCount }, (_, index) => ({
      id: `${activeProject.id}-sample-${index + 1}`,
      projectId: activeProject.id,
      sampleId: `sample-${index + 1}`,
      createdAt: NOW
    })),
    auditLog: {
      id: `${activeProject.id}-audit`,
      action: "visual_annotation_samples.activated",
      entityType: "visualAnnotationProject",
      entityId: activeProject.id,
      createdAt: NOW
    },
    preparedManifestDigest: digest
  };
}

function persistedCompatibilityFixture(suffix) {
  const projectId = `compatibility-project-${suffix}`;
  const manifestDigest = "8".repeat(64);
  const researchQuestion = "Block a duplicate across repository implementations.";
  const modelInputs = {
    provider: "mock",
    requestedModel: "vision-test",
    observationCostCny: 0,
    synthesisCostCny: 0
  };
  const binding = {
    manifestDigest,
    ontologyVersion: VISUAL_ONTOLOGY_VERSION,
    analysisContractVersion: "visual-research-observation-v1",
    researchQuestion
  };
  const legacyDigest = contentDigest({ ...modelInputs, ...binding });
  const canonicalModel = {
    ...modelInputs,
    primaryRequestsPerObservation: 1,
    maximumRepairRequestsPerObservation: 1,
    maximumProviderRequestsPerObservation: 2
  };
  canonicalModel.contractDigest = contentDigest({ ...canonicalModel, ...binding });
  return {
    project: {
      id: projectId,
      ownerUserId: "owner-compatibility",
      status: "prepared",
      preparedManifestDigest: manifestDigest,
      preparedManifest: { payloadDigest: manifestDigest }
    },
    sample: {
      id: `compatibility-sample-${suffix}`,
      projectId,
      sampleId: `manifest-compatibility-${suffix}`,
      referenceAssetId: `compatibility-asset-${suffix}`,
      manifestSample: { normalizedCategory: "face", slot: "hero" },
      contextFlags: {}
    },
    asset: { id: `compatibility-asset-${suffix}`, ownerUserId: "owner-compatibility" },
    canonicalModel,
    legacyDigest,
    run: {
      id: `compatibility-run-${suffix}`,
      projectId,
      ownerUserId: "owner-compatibility",
      researchQuestion,
      status: "awaiting_smoke_approval",
      manifestDigest,
      model: { ...modelInputs, contractDigest: legacyDigest },
      approvals: { smoke: null, remaining: null },
      quotes: [],
      samples: [{
        sampleId: `compatibility-sample-${suffix}`,
        manifestSampleId: `manifest-compatibility-${suffix}`,
        referenceAssetId: `compatibility-asset-${suffix}`,
        status: "waiting",
        attempts: 0
      }],
      synthesis: null,
      decisions: [],
      createdBy: "owner-compatibility",
      createdAt: NOW,
      updatedAt: NOW
    }
  };
}

async function verifyPersistedCompatibility(repository, suffix) {
  const fixture = persistedCompatibilityFixture(suffix);
  await repository.writeDatabase({
    visualAnnotationProjects: [fixture.project],
    visualAnnotationSamples: [fixture.sample],
    referenceAssets: [fixture.asset],
    visualResearchRuns: [fixture.run],
    visualResearchKnowledgeSnapshots: []
  });
  const { createVisualResearchService } = require("../services/visualResearchService");
  const service = createVisualResearchService({
    readDatabase: repository.readDatabase,
    updateDatabase: repository.updateDatabase,
    createId: () => `unexpected-created-run-${suffix}`,
    clock: () => new Date(NOW),
    projectService: { getProjectInternal: async () => fixture.project },
    resolveVisualResearchProviderContract: () => fixture.canonicalModel
  });
  const projected = await service.getRunInternal(fixture.run.id);
  assert.equal(projected.model.contractDigest, fixture.canonicalModel.contractDigest);
  assert.equal((await repository.readDatabase()).visualResearchRuns[0].model.contractDigest, fixture.legacyDigest, `${suffix} reads preserve the legacy stored digest`);
  await assert.rejects(
    () => service.createRun({
      projectId: fixture.project.id,
      researchQuestion: fixture.run.researchQuestion,
      actor: { id: "owner-compatibility", role: "operator" }
    }),
    { code: "VISUAL_RESEARCH_RUN_ACTIVE" },
    `${suffix} canonical duplicate detection normalizes the active legacy run`
  );
}

function runChild(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr || stdout || `Child exited ${code}`));
    });
  });
}

async function runJsonWorker() {
  const repository = require("../repositories/jsonRepository");
  const action = process.argv[3];
  if (action === "init") {
    await repository.writeDatabase({ auditLogs: [] });
    return;
  }
  if (action === "update") {
    const recordId = process.argv[4];
    const delayMs = Number(process.argv[5] || 0);
    const markerPath = process.argv[6];
    await repository.updateDatabase(async (db) => {
      if (markerPath) await fs.writeFile(markerPath, "snapshot-read", "utf8");
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { ...db, auditLogs: [{ id: recordId }, ...(db.auditLogs || [])] };
    });
    return;
  }
  if (action === "read") {
    process.stdout.write(JSON.stringify(await repository.readDatabase()));
    return;
  }
  if (action === "finalize") {
    await repository.writeDatabase({ visualAnnotationProjects: [project("json-project")] });
    await repository.claimVisualAnnotationProject("json-project", {
      claimId: "json-token", now: NOW, leaseExpiresAt: "2026-08-07T01:05:00.000Z"
    });
    assert.equal(
      await repository.finalizeVisualAnnotationProject(
        "json-project",
        { claimId: "wrong-token", now: NOW },
        async (_db, activeProject) => finalization(activeProject)
      ),
      null
    );
    assert.equal(
      await repository.releaseVisualAnnotationProject("json-project", { claimId: "wrong-token", now: NOW }),
      null
    );
    const finalized = await repository.finalizeVisualAnnotationProject(
      "json-project",
      { claimId: "json-token", now: NOW },
      async (_db, activeProject) => finalization(activeProject, 2)
    );
    assert.equal(finalized.samples.length, 2);
    assert.equal(Object.hasOwn(finalized.project, "activationLeaseExpiresAt"), false);
    return;
  }
  if (action === "compatibility") {
    await verifyPersistedCompatibility(repository, "json");
    return;
  }
  throw new Error(`Unknown JSON worker action: ${action}`);
}

async function runPostgresWorker() {
  const repository = require("../repositories/postgresRepository");
  try {
    const action = process.argv[3];
    if (action === "claim") {
      const claimed = await repository.claimVisualAnnotationProject(process.argv[4], {
        claimId: process.argv[5],
        now: NOW,
        leaseExpiresAt: "2026-08-07T01:05:00.000Z"
      });
      process.stdout.write(JSON.stringify(claimed));
      return;
    }
    throw new Error(`Unknown PostgreSQL worker action: ${action}`);
  } finally {
    await repository.getPool().end();
  }
}

async function waitForFile(filePath) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      await fs.access(filePath);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error(`Timed out waiting for worker marker: ${filePath}`);
}

async function verifyJsonInterprocessMutationLock() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "visual-annotation-json-concurrency-"));
  const env = { STORAGE_DIR: storageDir, STORAGE_DRIVER: "json" };
  try {
    await runChild(["json-worker", "compatibility"], env);
    await runChild(["json-worker", "init"], env);
    await runChild(["json-worker", "finalize"], env);
    const markerPath = path.join(storageDir, "worker-a-read");
    const workerA = runChild(["json-worker", "update", "json-worker-a", "120", markerPath], env);
    await waitForFile(markerPath);
    const workerB = runChild(["json-worker", "update", "json-worker-b", "0"], env);
    await Promise.all([workerA, workerB]);
    const db = JSON.parse(await runChild(["json-worker", "read"], env));
    assert.deepEqual(
      new Set(db.auditLogs.map((record) => record.id)),
      new Set(["json-project-audit", "json-worker-a", "json-worker-b"]),
      "JSON updates from separate processes must not overwrite each other"
    );
    assert.equal(db.visualAnnotationProjects[0].status, "prepared");
    assert.equal(db.visualAnnotationSamples.length, 2);
  } finally {
    await fs.rm(storageDir, { recursive: true, force: true });
  }
}

async function verifyPostgresConcurrency() {
  require("../config/env");
  const testDatabase = await createTemporaryPostgresDatabase(
    process.env.DATABASE_URL,
    "frame_visual_annotation_concurrency"
  );
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;
  const repository = require("../repositories/postgresRepository");
  const observerPool = new Pool({ connectionString: testDatabase.connectionString });

  try {
    await repository.ensureDatabase();
    await repository.writeDatabase({
      visualAnnotationProjects: [
        project("project-claim"),
        project("project-atomic"),
        project("project-stale"),
        project("project-failure"),
        project("project-expired", {
          status: "activating",
          activationClaimId: "expired-token",
          activationClaimedAt: "2026-08-07T00:00:00.000Z",
          activationLeaseExpiresAt: "2026-08-07T00:05:00.000Z"
        })
      ],
      tasks: [{ id: "unrelated-task", title: "must survive", createdAt: NOW, updatedAt: NOW }]
    });
    await verifyPersistedCompatibility(repository, "postgres");
    await repository.writeDatabase({
      visualAnnotationProjects: [
        project("project-claim"),
        project("project-atomic"),
        project("project-stale"),
        project("project-failure"),
        project("project-expired", {
          status: "activating",
          activationClaimId: "expired-token",
          activationClaimedAt: "2026-08-07T00:00:00.000Z",
          activationLeaseExpiresAt: "2026-08-07T00:05:00.000Z"
        })
      ],
      tasks: [{ id: "unrelated-task", title: "must survive", createdAt: NOW, updatedAt: NOW }]
    });

    const postgresWorkerEnv = {
      STORAGE_DRIVER: "postgres",
      DATABASE_URL: testDatabase.connectionString
    };
    const claims = (await Promise.all([
      runChild(["postgres-worker", "claim", "project-claim", "claim-a"], postgresWorkerEnv),
      runChild(["postgres-worker", "claim", "project-claim", "claim-b"], postgresWorkerEnv)
    ])).map((output) => JSON.parse(output));
    const winner = claims.find(Boolean);
    assert.equal(claims.filter(Boolean).length, 1, "Two PostgreSQL claims must produce one winner");

    const wrongFinalization = await repository.finalizeVisualAnnotationProject(
      "project-claim",
      { claimId: "wrong-token", now: NOW },
      async (_db, activeProject) => finalization(activeProject)
    );
    assert.equal(wrongFinalization, null, "A wrong token must not finalize a project");
    assert.equal(
      await repository.releaseVisualAnnotationProject("project-claim", { claimId: "wrong-token", now: NOW }),
      null,
      "A wrong token must not release a project"
    );

    const claimFinalization = await repository.finalizeVisualAnnotationProject(
      "project-claim",
      { claimId: winner.activationClaimId, now: NOW },
      async (_db, activeProject) => finalization(activeProject)
    );
    assert.equal(claimFinalization.samples.length, 3);
    const claimedSnapshot = await repository.readDatabase();
    const preparedClaim = claimedSnapshot.visualAnnotationProjects.find(({ id }) => id === "project-claim");
    assert.equal(preparedClaim.status, "prepared");
    assert.equal(Object.hasOwn(preparedClaim, "activationClaimId"), false);
    assert.equal(Object.hasOwn(preparedClaim, "activationClaimedAt"), false);
    assert.equal(Object.hasOwn(preparedClaim, "activationLeaseExpiresAt"), false);
    assert.equal(claimedSnapshot.visualAnnotationSamples.filter(({ projectId }) => projectId === "project-claim").length, 3);

    const recovered = await repository.claimVisualAnnotationProject("project-expired", {
      claimId: "recovered-token",
      now: NOW,
      leaseExpiresAt: "2026-08-07T01:05:00.000Z"
    });
    assert.equal(recovered.activationClaimId, "recovered-token", "An expired claim must be recoverable");
    assert.equal(
      await repository.releaseVisualAnnotationProject("project-expired", { claimId: "expired-token", now: NOW }),
      null,
      "The expired token must not release its replacement"
    );
    const released = await repository.releaseVisualAnnotationProject(
      "project-expired",
      { claimId: "recovered-token", now: NOW }
    );
    assert.equal(released.status, "draft");
    assert.equal(Object.hasOwn(released, "activationLeaseExpiresAt"), false);

    await repository.claimVisualAnnotationProject("project-failure", {
      claimId: "failure-token", now: NOW, leaseExpiresAt: "2026-08-07T01:05:00.000Z"
    });
    await assert.rejects(
      repository.finalizeVisualAnnotationProject(
        "project-failure",
        { claimId: "failure-token", now: NOW },
        async () => { throw new Error("prepared manifest signing failed"); }
      ),
      /prepared manifest signing failed/
    );
    const failedSnapshot = await repository.readDatabase();
    assert.equal(failedSnapshot.visualAnnotationProjects.find(({ id }) => id === "project-failure").activationClaimId, "failure-token");
    assert.equal(
      (await repository.releaseVisualAnnotationProject("project-failure", { claimId: "failure-token", now: NOW })).status,
      "draft"
    );

    const atomicClaim = await repository.claimVisualAnnotationProject("project-atomic", {
      claimId: "atomic-token", now: NOW, leaseExpiresAt: "2026-08-07T01:05:00.000Z"
    });
    assert.ok(atomicClaim);
    const observed = [];
    let observing = true;
    const observe = (async () => {
      while (observing) {
        const snapshot = await observerPool.query(
          `SELECT p.data->>'status' AS status,
                  (SELECT COUNT(*)::int FROM records s
                   WHERE s.collection = 'visualAnnotationSamples'
                     AND s.data->>'projectId' = $1) AS sample_count
             FROM records p
            WHERE p.collection = 'visualAnnotationProjects' AND p.id = $1`,
          ["project-atomic"]
        );
        observed.push([snapshot.rows[0].status, snapshot.rows[0].sample_count]);
      }
    })();
    await repository.finalizeVisualAnnotationProject(
      "project-atomic",
      { claimId: "atomic-token", now: NOW },
      async (_db, activeProject) => finalization(activeProject, 200)
    );
    observing = false;
    await observe;
    const atomicSnapshot = await repository.readDatabase();
    observed.push([
      atomicSnapshot.visualAnnotationProjects.find(({ id }) => id === "project-atomic").status,
      atomicSnapshot.visualAnnotationSamples.filter(({ projectId }) => projectId === "project-atomic").length
    ]);
    assert.ok(observed.some(([status, count]) => status === "prepared" && count === 200));
    assert.ok(
      observed.every(([status, count]) => (status === "activating" && count === 0) || (status === "prepared" && count === 200)),
      "Readers must see either the active claim or the prepared project with every sample"
    );

    const staleClaim = await repository.claimVisualAnnotationProject("project-stale", {
      claimId: "stale-token", now: NOW, leaseExpiresAt: "2026-08-07T01:05:00.000Z"
    });
    assert.ok(staleClaim);
    let startGenericUpdate;
    const genericStarted = new Promise((resolve) => { startGenericUpdate = resolve; });
    let resumeGenericUpdate;
    const genericGate = new Promise((resolve) => { resumeGenericUpdate = resolve; });
    const genericMutation = repository.updateDatabase(async (db) => {
      startGenericUpdate();
      await genericGate;
      return {
        ...db,
        auditLogs: [{ id: "concurrent-generic-record", createdAt: NOW }, ...(db.auditLogs || [])]
      };
    });
    await genericStarted;
    let finalizationSettled = false;
    const staleFinalization = repository.finalizeVisualAnnotationProject(
      "project-stale",
      { claimId: "stale-token", now: NOW },
      async (_db, activeProject) => finalization(activeProject, 5)
    ).finally(() => { finalizationSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(finalizationSettled, false, "Finalization must share the generic PostgreSQL mutation lock");
    resumeGenericUpdate();
    await Promise.all([genericMutation, staleFinalization]);

    const finalSnapshot = await repository.readDatabase();
    assert.equal(finalSnapshot.visualAnnotationProjects.find(({ id }) => id === "project-stale").status, "prepared");
    assert.equal(finalSnapshot.visualAnnotationSamples.filter(({ projectId }) => projectId === "project-stale").length, 5);
    assert.ok(finalSnapshot.auditLogs.some(({ id }) => id === "concurrent-generic-record"));
    assert.ok(finalSnapshot.tasks.some(({ id }) => id === "unrelated-task"));

    const { createVisualResearchService, visualResearchObservationDigest } = require("../services/visualResearchService");
    const { createVisualResearchRunner } = require("../services/visualResearchRunner");
    const visualRun = {
      id: "postgres-visual-research-run",
      projectId: "postgres-visual-project",
      ownerUserId: "owner-1",
      researchQuestion: "Synthesize once across two processes",
      status: "awaiting_synthesis",
      manifestDigest: "a".repeat(64),
      model: buildProviderContract({
        roleConfig: { provider: "mock", model: "vision-test" },
        observationCostCny: 0,
        synthesisCostCny: 0,
        manifestDigest: "a".repeat(64),
        ontologyVersion: VISUAL_ONTOLOGY_VERSION,
        analysisContractVersion: "visual-research-observation-v1",
        researchQuestion: "Synthesize once across two processes"
      }),
      approvals: {
        smoke: { approvedBy: "owner-1", approvedAt: NOW, provider: "mock", requestedModel: "vision-test" },
        remaining: { approvedBy: "owner-1", approvedAt: NOW, provider: "mock", requestedModel: "vision-test" }
      },
      quotes: [],
      samples: [{
        sampleId: "postgres-visual-sample",
        manifestSampleId: "manifest-postgres-visual-sample",
        referenceAssetId: "postgres-visual-asset",
        status: "ready",
        attempts: 1,
        observation: { sampleId: "postgres-visual-sample", openDescription: "Direct observation.", values: [] }
      }],
      synthesis: null,
      decisions: [],
      createdBy: "owner-1",
      createdAt: NOW,
      updatedAt: NOW
    };
    const visualObservationDigest = visualResearchObservationDigest(visualRun);
    const completionPayload = quotePayload({
      run: visualRun,
      phase: "completion",
      sampleId: null,
      operations: { observation: 0, synthesis: 1 },
      createdAt: NOW,
      expiresAt: "2026-08-07T01:15:00.000Z"
    });
    visualRun.quotes.push({
      id: "postgres-completion-quote",
      ...completionPayload,
      digest: quoteDigest(completionPayload, "postgres-completion-quote"),
      observationDigest: visualObservationDigest,
      confirmedBy: "owner-1",
      confirmedAt: NOW,
      consumed: { observation: 0, synthesis: 0 }
    });
    await repository.updateDatabase((db) => ({
      ...db,
      visualResearchRuns: [visualRun, ...(db.visualResearchRuns || [])],
      visualAnnotationSamples: [{
        id: "postgres-visual-sample",
        projectId: "postgres-visual-project",
        sampleId: "manifest-postgres-visual-sample",
        referenceAssetId: "postgres-visual-asset",
        manifestSample: { normalizedCategory: "face", slot: "hero" },
        contextFlags: {}
      }, ...(db.visualAnnotationSamples || [])]
    }));
    let serviceSequence = 0;
    const serviceDependencies = {
      readDatabase: repository.readDatabase,
      updateDatabase: repository.updateDatabase,
      clock: () => new Date(NOW),
      projectService: { getProjectInternal: async () => null },
      resolveVisualResearchProviderContract: () => visualRun.model
    };
    const serviceA = createVisualResearchService({ ...serviceDependencies, createId: (prefix) => `${prefix}-a-${++serviceSequence}` });
    const serviceB = createVisualResearchService({ ...serviceDependencies, createId: (prefix) => `${prefix}-b-${++serviceSequence}` });
    let fakeSynthesisCalls = 0;
    const synthesizer = {
      async synthesizeVisualResearch() {
        fakeSynthesisCalls += 1;
        await new Promise((resolve) => setImmediate(resolve));
        return {
          schemaVersion: "visual-research-synthesis-v1",
          summary: "One durable PostgreSQL synthesis.",
          clusters: [],
          outliers: [],
          rules: [],
          denominators: { curated: 1, included: 1, ready: 1, failed: 0, excluded: 0 }
        };
      }
    };
    const runnerDependencies = {
      observationAdapter: { analyzeVisualResearchImage: async () => assert.fail("no observation call expected") },
      synthesizer,
      readDatabase: repository.readDatabase,
      assetToDataUrl: async () => assert.fail("no asset resolution expected"),
      providerConfigForRun: () => ({ provider: "mock", model: "vision-test" }),
      clock: () => new Date(NOW)
    };
    const runnerA = createVisualResearchRunner({ ...runnerDependencies, service: serviceA });
    const runnerB = createVisualResearchRunner({ ...runnerDependencies, service: serviceB });
    await Promise.all([runnerA.wake(visualRun.id), runnerB.wake(visualRun.id)]);
    const completedVisualRun = (await repository.readDatabase()).visualResearchRuns.find(({ id }) => id === visualRun.id);
    assert.equal(fakeSynthesisCalls, 1, "two PostgreSQL-backed runners execute one fake synthesis call");
    assert.equal(completedVisualRun.synthesisWork.status, "ready");
    assert.equal(completedVisualRun.synthesis.summary, "One durable PostgreSQL synthesis.");

    const expiredVisualRun = {
      ...structuredClone(visualRun),
      id: "postgres-expired-visual-research-run",
      researchQuestion: "Expire once across two PostgreSQL services",
      model: buildProviderContract({
        roleConfig: { provider: "mock", model: "vision-test" },
        observationCostCny: 0,
        synthesisCostCny: 0,
        manifestDigest: "a".repeat(64),
        ontologyVersion: VISUAL_ONTOLOGY_VERSION,
        analysisContractVersion: "visual-research-observation-v1",
        researchQuestion: "Expire once across two PostgreSQL services"
      }),
      status: "analyzing_smoke",
      quotes: [{
        ...structuredClone(visualRun.quotes[0]),
        id: "postgres-expired-smoke-quote",
        digest: "e".repeat(64),
        phase: "smoke",
        operations: { observation: 1, synthesis: 0 },
        consumed: { observation: 1, synthesis: 0 }
      }],
      samples: [{
        sampleId: "postgres-visual-sample",
        manifestSampleId: "manifest-postgres-visual-sample",
        referenceAssetId: "postgres-visual-asset",
        status: "running",
        attempts: 1,
        claim: {
          claimId: "postgres-expired-observation-claim",
          claimedAt: "2026-08-07T00:00:00.000Z",
          leaseExpiresAt: "2026-08-07T00:05:00.000Z"
        }
      }],
      synthesis: null,
      synthesisWork: undefined,
      updatedAt: "2026-08-07T00:00:00.000Z"
    };
    await repository.updateDatabase((db) => ({ ...db, visualResearchRuns: [expiredVisualRun, ...(db.visualResearchRuns || [])] }));
    const expiryResults = await Promise.all([
      serviceA.expireStaleClaims({ runId: expiredVisualRun.id }),
      serviceB.expireStaleClaims({ runId: expiredVisualRun.id })
    ]);
    assert.equal(expiryResults.reduce((total, result) => total + result.expiredObservationCount, 0), 1, "two PostgreSQL services persist one observation expiry transition");
    assert.equal(expiryResults.reduce((total, result) => total + result.expiredSynthesisCount, 0), 0);
    const expiredPersisted = (await repository.readDatabase()).visualResearchRuns.find(({ id }) => id === expiredVisualRun.id);
    assert.equal(expiredPersisted.samples[0].status, "failed");
    assert.deepEqual(expiredPersisted.samples[0].failure, { category: "timeout", retryable: true });
    assert.equal(fakeSynthesisCalls, 1, "claim expiry makes no fake provider call");
  } finally {
    await observerPool.end();
    await repository.getPool().end();
    await testDatabase.cleanup();
  }
}

async function main() {
  if (process.argv[2] === "json-worker") {
    await runJsonWorker();
    return;
  }
  if (process.argv[2] === "postgres-worker") {
    await runPostgresWorker();
    return;
  }
  await verifyPostgresConcurrency();
  await verifyJsonInterprocessMutationLock();
  console.log(JSON.stringify({ ok: true, postgresCases: 12, jsonCases: 3, expiredProviderCalls: 0 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
