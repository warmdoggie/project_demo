const assert = require("node:assert/strict");
const express = require("express");
const { isDeepStrictEqual } = require("node:util");
const { createHttpError } = require("../utils/errors");
const { sendError } = require("../utils/response");

const CANONICAL_PREFIX = "/api/visual-annotations/projects/project-http/development-prefill";
const REPORT_LABELS = [
  "Development validation",
  "AI prefill",
  "Single human review",
  "Not a blind A/B experiment"
];

function jsonOptions(method, body, role) {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(role ? { "X-Test-Role": role } : {})
    },
    body: method === "GET" ? undefined : JSON.stringify(body)
  };
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  return { response, payload: await response.json() };
}

function actorFor(role) {
  return role ? { id: `${role}-http`, role, name: `${role} HTTP` } : null;
}

function attachTestActor(req, res, next) {
  req.currentUser = actorFor(req.get("X-Test-Role"));
  next();
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve({
      server,
      baseUrl: `http://127.0.0.1:${server.address().port}`
    }));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function createFakeService() {
  const calls = [];
  const modelValues = [{
    fieldId: "surface_finish",
    state: "observed",
    value: "matte",
    confidence: 0.93,
    evidenceRegions: [],
    note: "Model-visible finish note"
  }];
  const applicableFields = [{
    fieldId: "surface_finish",
    domainId: "appearance",
    nameZh: "表面处理",
    dataType: "enum",
    allowedValues: ["matte", "glossy"],
    evidenceType: "observation",
    errorSeverity: "critical",
    privatePromptRule: "must-not-leak"
  }];
  const batch = {
    id: "batch-http",
    projectId: "project-http",
    ontologyVersion: "visual-ontology-v2",
    smokeSampleId: "sample-smoke",
    totalImageCount: 2,
    maxProviderCallsPerImage: 2,
    smokeMaxProviderCallCount: 2,
    projectedRemainingImageCount: 1,
    projectedRemainingProviderCallCount: 2,
    projectedRemainingCallCount: 2,
    samples: [
      { sampleId: "sample-smoke", state: "pending", attemptCount: 0, applicableFields },
      { sampleId: "sample-retry", state: "failed", attemptCount: 1, failure: { category: "timeout", retryable: true } }
    ],
    apiKey: "must-not-leak",
    diagnostic: { rawResponse: "must-not-leak" }
  };
  let report = null;

  return {
    calls,
    markSmokeReady() {
      batch.samples[0] = {
        ...batch.samples[0],
        state: "ready",
        modelResult: {
          values: modelValues,
          repaired: true,
          provenance: {
            providerCallCount: 2,
            providerLatencyMs: 25,
            usage: { available: true, promptTokens: 8, completionTokens: 3, totalTokens: 11 },
            attempts: [{
              attemptNumber: 1,
              status: "failed",
              validationIssues: [{ field: "values[0].note", issueType: "missing", expected: "string", actual: "undefined", secret: "omit" }]
            }, { attemptNumber: 2, status: "succeeded", validationIssues: [] }]
          }
        },
        reviewFlags: []
      };
    },
    markSmokeRunning() {
      batch.samples[0] = {
        ...batch.samples[0],
        state: "running",
        claimId: "claim-ownership-token-must-not-leak",
        leaseExpiresAt: "2026-08-14T00:05:00.000Z",
        workerState: { rawResponse: "internal-worker-response" }
      };
    },
    async startSmoke(input) {
      calls.push(["startSmoke", input]);
      return batch;
    },
    async approveRemaining(input) {
      calls.push(["approveRemaining", input]);
      if (batch.samples[0].state !== "ready" && batch.samples[0].state !== "confirmed") {
        throw createHttpError(409, "DEVELOPMENT_VISUAL_SMOKE_NOT_READY", "A successful smoke result is required before approving remaining samples");
      }
      batch.remainingApprovedAt = "2026-08-14T00:00:00.000Z";
      return batch;
    },
    async getBatch(input) {
      calls.push(["getBatch", input]);
      return report ? { ...batch, report } : batch;
    },
    async retrySample(input) {
      calls.push(["retrySample", input]);
      batch.samples[1] = { ...batch.samples[1], state: "pending" };
      return batch;
    },
    async confirmSample(input) {
      calls.push(["confirmSample", input]);
      batch.samples[0] = {
        ...batch.samples[0],
        state: "confirmed",
        finalValues: input.values,
        changedFieldIds: isDeepStrictEqual(input.values, modelValues) ? [] : modelValues.map((entry) => entry.fieldId)
      };
      return batch;
    },
    async bulkConfirmZeroException(input) {
      calls.push(["bulkConfirmZeroException", input]);
      return batch;
    },
    async createReport(input) {
      calls.push(["createReport", input]);
      report = {
        id: "report-http",
        projectId: input.projectId,
        labels: REPORT_LABELS,
        totalProviderCallCount: 2,
        perImageMetrics: [{
          sampleId: "sample-smoke",
          providerCallCount: 2,
          latencyMs: 25,
          usage: { available: true, promptTokens: 8, completionTokens: 3, totalTokens: 11 },
          privateUrl: "must-not-leak"
        }],
        apiKey: "must-not-leak",
        providerTrace: { rawResponse: "must-not-leak" }
      };
      return report;
    }
  };
}

async function verifyCanonicalMount() {
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = "postgresql://frame:unused@127.0.0.1:5432/frame";
  process.env.OBJECT_STORAGE_DRIVER = "local";
  process.env.AUTH_REQUIRED = "true";
  process.env.SESSION_SECRET = "development-prefill-http-session-secret";

  const service = createFakeService();
  const runnerCalls = [];
  const auth = require("../middleware/auth");
  const storage = require("../repositories/storageRepository");
  const authService = require("../services/authService");
  const generationRunner = require("../services/generationRunner");
  const imageProcessingRunner = require("../services/imageProcessingRunner");
  const runnerModule = require("../services/developmentVisualPrefillRunner");
  const serviceModule = require("../services/developmentVisualPrefillService");

  auth.attachCurrentUser = attachTestActor;
  auth.requireAuth = (req, res, next) => next();
  storage.ensureDatabase = async () => ({});
  authService.ensureDefaultUser = async () => ({});
  generationRunner.recoverInterruptedJobs = async () => [];
  imageProcessingRunner.recoverInterruptedJobs = async () => [];
  runnerModule.developmentVisualPrefillRunner.recoverInterruptedBatches = async () => [];
  runnerModule.developmentVisualPrefillRunner.wake = (projectId) => {
    runnerCalls.push(projectId);
    return new Promise(() => {});
  };
  serviceModule.createDevelopmentVisualPrefillService = () => service;

  const { app, ready } = require("../index");
  await ready;
  const listening = await listen(app);
  try {
    const smoke = await request(listening.baseUrl, `${CANONICAL_PREFIX}/smoke`, jsonOptions("POST", {
      confirmPaidCall: true
    }, "admin"));
    assert.equal(smoke.response.status, 202, `canonical development prefill endpoint returned ${smoke.response.status}`);
    assert.deepEqual(runnerCalls, ["project-http"]);
  } finally {
    await close(listening.server);
    await require("../repositories/postgresRepository").getPool().end();
  }
}

function buildTestApp(router) {
  const app = express();
  app.use(express.json());
  app.use(attachTestActor);
  app.use("/api/visual-annotations/projects/:projectId/development-prefill", router);
  app.use((req, res) => sendError(res, 404, "NOT_FOUND", "Not found"));
  app.use((error, req, res, next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message || "Unexpected error");
  });
  return app;
}

function assertNoClaimOwnership(payload, label) {
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes("claim-ownership-token-must-not-leak"), false, `${label} omits the claim ownership token`);
  assert.equal(serialized.includes("claimId"), false, `${label} omits the claim ownership field`);
  assert.equal(serialized.includes("leaseExpiresAt"), false, `${label} omits lease ownership state`);
  assert.equal(serialized.includes("workerState"), false, `${label} omits unknown worker state`);
}

async function verifyInjectedRouter() {
  const { createDevelopmentVisualPrefillRouter } = require("../routes/developmentVisualPrefill");
  const service = createFakeService();
  const wakeCalls = [];
  const runner = {
    wake(projectId) {
      wakeCalls.push(projectId);
      return new Promise(() => {});
    }
  };
  const router = createDevelopmentVisualPrefillRouter({ service, runner, env: { NODE_ENV: "development" } });
  const listening = await listen(buildTestApp(router));
  const routes = [
    ["POST", "/smoke", { confirmPaidCall: true }],
    ["POST", "/approve-remaining", { confirmRemainingCalls: true }],
    ["GET", "/", undefined],
    ["POST", "/samples/sample-retry/retry", {}],
    ["PATCH", "/samples/sample-smoke/confirm", { values: [], resolvedFieldIds: [] }],
    ["POST", "/bulk-confirm", { confirm: true, sampleIds: ["sample-smoke"] }],
    ["POST", "/report", {}],
    ["GET", "/report", undefined]
  ];

  try {
    for (const [method, suffix, body] of routes) {
      const anonymous = await request(listening.baseUrl, `${CANONICAL_PREFIX}${suffix}`, jsonOptions(method, body));
      assert.equal(anonymous.response.status, 401, `${method} ${suffix} requires authentication`);
      const operator = await request(listening.baseUrl, `${CANONICAL_PREFIX}${suffix}`, jsonOptions(method, body, "operator"));
      assert.equal(operator.response.status, 403, `${method} ${suffix} requires the administrator role`);
    }
    assert.equal(service.calls.length, 0, "unauthorized requests never reach the service");

    const productionService = createFakeService();
    const productionRouter = createDevelopmentVisualPrefillRouter({
      service: productionService,
      runner,
      env: { NODE_ENV: "production" }
    });
    const production = await listen(buildTestApp(productionRouter));
    try {
      for (const [method, suffix, body] of routes) {
        const denied = await request(production.baseUrl, `${CANONICAL_PREFIX}${suffix}`, jsonOptions(method, body, "admin"));
        assert.equal(denied.response.status, 403, `${method} ${suffix} is disabled outside development`);
      }
      assert.equal(productionService.calls.length, 0, "production requests never reach the service");
    } finally {
      await close(production.server);
    }

    for (const confirmPaidCall of [undefined, false, 1, "true"]) {
      const denied = await request(listening.baseUrl, `${CANONICAL_PREFIX}/smoke`, jsonOptions("POST", { confirmPaidCall }, "admin"));
      assert.equal(denied.response.status, 400, "smoke requires the exact paid-call boolean");
    }
    const smoke = await request(listening.baseUrl, `${CANONICAL_PREFIX}/smoke`, jsonOptions("POST", { confirmPaidCall: true }, "admin"));
    assert.equal(smoke.response.status, 202);
    assert.equal(JSON.stringify(smoke.payload).includes("apiKey"), false);
    assert.equal(JSON.stringify(smoke.payload).includes("rawResponse"), false);
    assert.deepEqual({
      maxProviderCallsPerImage: smoke.payload.data.batch.maxProviderCallsPerImage,
      smokeMaxProviderCallCount: smoke.payload.data.batch.smokeMaxProviderCallCount,
      projectedRemainingImageCount: smoke.payload.data.batch.projectedRemainingImageCount,
      projectedRemainingProviderCallCount: smoke.payload.data.batch.projectedRemainingProviderCallCount,
      projectedRemainingCallCount: smoke.payload.data.batch.projectedRemainingCallCount
    }, {
      maxProviderCallsPerImage: 2,
      smokeMaxProviderCallCount: 2,
      projectedRemainingImageCount: 1,
      projectedRemainingProviderCallCount: 2,
      projectedRemainingCallCount: 2
    }, "HTTP cost projections count and disclose maximum provider completions");

    const earlyBatch = await request(listening.baseUrl, `${CANONICAL_PREFIX}/approve-remaining`, jsonOptions("POST", {
      confirmRemainingCalls: true
    }, "admin"));
    assert.equal(earlyBatch.response.status, 409);
    for (const confirmRemainingCalls of [undefined, false, 1, "true"]) {
      const denied = await request(listening.baseUrl, `${CANONICAL_PREFIX}/approve-remaining`, jsonOptions("POST", { confirmRemainingCalls }, "admin"));
      assert.equal(denied.response.status, 400, "remaining approval requires the exact paid-call boolean");
    }
    service.markSmokeReady();
    const approved = await request(listening.baseUrl, `${CANONICAL_PREFIX}/approve-remaining`, jsonOptions("POST", {
      confirmRemainingCalls: true
    }, "admin"));
    assert.equal(approved.response.status, 202);

    service.markSmokeRunning();
    const batch = await request(listening.baseUrl, `${CANONICAL_PREFIX}/`, jsonOptions("GET", undefined, "admin"));
    assert.equal(batch.response.status, 200);
    assert.equal(JSON.stringify(batch.payload).includes("apiKey"), false);
    assert.equal(JSON.stringify(batch.payload).includes("rawResponse"), false);
    assertNoClaimOwnership(batch.payload, "GET batch projection");
    assert.deepEqual(batch.payload.data.batch.samples[0].applicableFields, [{
      fieldId: "surface_finish",
      domainId: "appearance",
      nameZh: "表面处理",
      dataType: "enum",
      allowedValues: ["matte", "glossy"],
      evidenceType: "observation",
      errorSeverity: "critical"
    }], "GET exposes only the canonical public field metadata needed for schema-compatible controls");
    assert.equal(JSON.stringify(batch.payload).includes("privatePromptRule"), false, "GET omits non-public ontology metadata");

    const retry = await request(listening.baseUrl, `${CANONICAL_PREFIX}/samples/sample-retry/retry`, jsonOptions("POST", {}, "admin"));
    assert.equal(retry.response.status, 200);
    assertNoClaimOwnership(retry.payload, "mutation batch projection");

    service.markSmokeReady();
    const confirmationSource = await request(listening.baseUrl, `${CANONICAL_PREFIX}/`, jsonOptions("GET", undefined, "admin"));
    assert.equal(confirmationSource.response.status, 200);
    const projectedValues = confirmationSource.payload.data.batch.samples[0].modelResult.values;
    assert.equal(projectedValues[0].note, "Model-visible finish note", "GET preserves the complete confirmation note");
    assert.equal(confirmationSource.payload.data.batch.samples[0].modelResult.provenance.providerCallCount, 2);
    assert.deepEqual(confirmationSource.payload.data.batch.samples[0].modelResult.provenance.attempts[0].validationIssues, [{
      field: "values[0].note", issueType: "missing", expected: "string", actual: "undefined"
    }], "HTTP preserves bounded structured validation diagnostics without leaking arbitrary fields");
    const confirmed = await request(listening.baseUrl, `${CANONICAL_PREFIX}/samples/sample-smoke/confirm`, jsonOptions("PATCH", {
      values: projectedValues, resolvedFieldIds: []
    }, "admin"));
    assert.equal(confirmed.response.status, 200);
    assert.deepEqual(confirmed.payload.data.batch.samples[0].changedFieldIds, [], "unchanged projected values remain unchanged on confirmation");

    for (const confirm of [undefined, false, 1, "true"]) {
      const denied = await request(listening.baseUrl, `${CANONICAL_PREFIX}/bulk-confirm`, jsonOptions("POST", {
        confirm, sampleIds: ["sample-smoke"]
      }, "admin"));
      assert.equal(denied.response.status, 400, "bulk confirmation requires the exact confirmation boolean");
    }
    const bulk = await request(listening.baseUrl, `${CANONICAL_PREFIX}/bulk-confirm`, jsonOptions("POST", {
      confirm: true, sampleIds: ["sample-smoke"]
    }, "admin"));
    assert.equal(bulk.response.status, 200);

    const createdReport = await request(listening.baseUrl, `${CANONICAL_PREFIX}/report`, jsonOptions("POST", {}, "admin"));
    assert.equal(createdReport.response.status, 200);
    const report = await request(listening.baseUrl, `${CANONICAL_PREFIX}/report`, jsonOptions("GET", undefined, "admin"));
    assert.equal(report.response.status, 200);
    assert.deepEqual(report.payload.data.report.labels, REPORT_LABELS);
    assert.equal(report.payload.data.report.totalProviderCallCount, 2);
    assert.deepEqual(report.payload.data.report.perImageMetrics, [{
      sampleId: "sample-smoke",
      providerCallCount: 2,
      latencyMs: 25,
      usage: { available: true, promptTokens: 8, completionTokens: 3, totalTokens: 11 }
    }], "HTTP report projection includes per-image provider calls, latency, and usage only");
    assert.equal(JSON.stringify(report.payload).includes("apiKey"), false);
    assert.equal(JSON.stringify(report.payload).includes("rawResponse"), false);

    assert.deepEqual(wakeCalls, ["project-http", "project-http", "project-http"]);
    const retryCall = service.calls.find(([name]) => name === "retrySample")[1];
    assert.deepEqual(retryCall, {
      projectId: "project-http",
      sampleId: "sample-retry",
      actor: actorFor("admin")
    });
    const confirmCall = service.calls.find(([name]) => name === "confirmSample")[1];
    assert.deepEqual(confirmCall, {
      projectId: "project-http",
      sampleId: "sample-smoke",
      actor: actorFor("admin"),
      values: [{
        fieldId: "surface_finish",
        state: "observed",
        value: "matte",
        confidence: 0.93,
        evidenceRegions: [],
        note: "Model-visible finish note"
      }],
      resolvedFieldIds: []
    });
  } finally {
    await close(listening.server);
  }
}

async function main() {
  await verifyCanonicalMount();
  await verifyInjectedRouter();
  console.log(JSON.stringify({
    ok: true,
    cases: 79,
    authorization: true,
    lifecycle: true,
    providerCalls: 0
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
