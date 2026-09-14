const assert = require("node:assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");
const { createCommerceRouter } = require("../routes/commerce");
const { createCommerceTrafficRefreshService } = require("../services/commerceTrafficRefreshService");

function buildApp(router) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const role = req.get("X-Test-Role");
    req.currentUser = role ? { id: `${role}-http`, role } : null;
    next();
  });
  app.use("/api/commerce", router);
  app.use((error, req, res, next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message);
  });
  return app;
}

async function request(baseUrl, path, { role, method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Test-Role": role },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: response.status, body: await response.json() };
}

async function main() {
  process.env.AUTH_REQUIRED = "true";
  const calls = [];
  const refreshCalls = [];
  const targetedRequestCalls = [];
  const targetedService = createCommerceTrafficRefreshService({
    repository: {
      async createTrafficRefreshRequest(input) {
        targetedRequestCalls.push(input);
        return { id: "targeted-refresh", status: "queued", ...input };
      },
      async importTrafficBatchForRefresh() {}
    }
  });
  const targeted = await targetedService.request({
    requestedBy: "designer-http",
    platformSpus: [" 601099000001 ", "601099000001", "SPU-SECOND"],
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  });
  assert.deepEqual(targeted.platformSpus, ["601099000001", "SPU-SECOND"],
    "targeted refresh must trim and deduplicate SPUs before persistence");
  assert.deepEqual(targetedRequestCalls[0], {
    requestedBy: "designer-http",
    platformSpus: ["601099000001", "SPU-SECOND"],
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  });
  assert.throws(() => targetedService.request({
    requestedBy: "designer-http",
    platformSpus: [],
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  }), (error) => error.code === "VALIDATION_ERROR",
  "an empty targeted refresh must be rejected before it can become a full collection");
  assert.throws(() => targetedService.request({
    requestedBy: "designer-http",
    platformSpus: Array.from({ length: 21 }, (_, index) => `SPU-${index}`),
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  }), (error) => error.code === "VALIDATION_ERROR",
  "one manual refresh must be limited to twenty SPUs");
  assert.throws(() => targetedService.request({
    requestedBy: "designer-http",
    platformSpus: ["SPU-1"],
    requestedFrom: "2026-09-01",
    requestedTo: "2026-08-25"
  }), (error) => error.code === "VALIDATION_ERROR",
  "the requested date range must reject an inverted interval");
  const router = createCommerceRouter({
    env: { COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "synthetic-fixed-collector-token-123456" },
    providerState: { mode: "disabled", isTestData: false },
    repository: {
      async listStores() { return []; },
      async listListings() { return []; },
      async listSyncRuns() { return []; },
      async listProductPerformance(input) {
        calls.push({ type: "performance", input });
        return [{ listingId: "listing-1", platformSpu: "SPU-1", impressions: 100 }];
      },
      async listUserSpus(userId) {
        calls.push({ type: "list-spus", userId });
        return [{ platformSpu: "SPU-1", visibility: "shared", isMine: true }];
      },
      async saveUserSpus(userId, spus, options) {
        calls.push({ type: "save-spus", userId, spus, options });
        return spus.map((platformSpu) => ({
          platformSpu,
          visibility: options?.visibility ?? null,
          isMine: true
        }));
      },
      async deleteUserSpu(userId, platformSpu) {
        calls.push({ type: "delete-spu", userId, platformSpu });
        return { platformSpu };
      }
    },
    trafficImportService: {
      async importBatch(input) {
        calls.push(input);
        return { id: "traffic-batch-1", rowCount: 1, importedCount: 1, unchangedCount: 0 };
      }
    },
    trafficRefreshService: {
      async request(input) {
        return targetedService.request(input);
      },
      async latest() {
        return {
          id: "refresh-1",
          status: "claimed",
          requestedBy: "designer-http",
          claimedBy: "operator-http",
          collectorId: "collector-fixed-pc"
        };
      },
      async get(input) {
        refreshCalls.push({ type: "get", input });
        return { id: input.requestId, status: "succeeded", collectorId: "collector-fixed-pc" };
      },
      async claim(input) {
        refreshCalls.push({ type: "claim", input });
        return { id: "refresh-1", status: "claimed", collectorId: input.collectorId };
      },
      async importClaimed(input) {
        refreshCalls.push({ type: "import", input });
        return {
          request: { id: input.requestId, status: "succeeded" },
          batch: { id: "traffic-batch-1", importedCount: 1, unchangedCount: 0 }
        };
      },
      async fail(input) {
        refreshCalls.push({ type: "fail", input });
        return { id: input.requestId, status: "failed", errorCode: input.errorCode };
      },
      async renew(input) {
        refreshCalls.push({ type: "renew", input });
        return { id: input.requestId, status: "claimed", collectorId: input.collectorId };
      }
    }
  });
  const server = await new Promise((resolve) => {
    const value = buildApp(router).listen(0, "127.0.0.1", () => resolve(value));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const savedSpus = await request(baseUrl, "/api/commerce/my-spus", { role: "designer" });
  assert.deepEqual(savedSpus.body.data.spus, [{ platformSpu: "SPU-1", visibility: "shared", isMine: true }],
    "the subscription list must carry ownership so the table can tell mine from someone else's");
  const saved = await request(baseUrl, "/api/commerce/my-spus", {
    role: "designer", method: "POST", body: { platformSpus: [" SPU-2 ", "SPU-2"] }
  });
  assert.deepEqual(saved.body.data.spus, [{ platformSpu: "SPU-2", visibility: "shared", isMine: true }],
    "an import without an explicit visibility must default to team-wide sharing");
  const privateSaved = await request(baseUrl, "/api/commerce/my-spus", {
    role: "designer", method: "POST", body: { platformSpus: ["SPU-3"], visibility: "private" }
  });
  assert.deepEqual(privateSaved.body.data.spus, [{ platformSpu: "SPU-3", visibility: "private", isMine: true }],
    "an explicit private import must stay private");
  const rejectedVisibility = await request(baseUrl, "/api/commerce/my-spus", {
    role: "designer", method: "POST", body: { platformSpus: ["SPU-4"], visibility: "team" }
  });
  assert.equal(rejectedVisibility.status, 400);
  assert.equal(rejectedVisibility.body.error.code, "VALIDATION_ERROR");
  await request(baseUrl, "/api/commerce/my-spus/SPU-2", { role: "designer", method: "DELETE" });
  assert.deepEqual(calls.filter((call) => call.type === "save-spus"), [
    { type: "save-spus", userId: "designer-http", spus: ["SPU-2"], options: { visibility: "shared" } },
    { type: "save-spus", userId: "designer-http", spus: ["SPU-3"], options: { visibility: "private" } }
  ]);
  assert.deepEqual(calls.at(-1), { type: "delete-spu", userId: "designer-http", platformSpu: "SPU-2" },
    "deleting must only remove the caller's own subscription row");
  const body = {
    sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: [{ providerStoreId: "store-1", siteCode: "US", platformSpu: "spu-1", sourceDate: "2026-08-19" }]
  };
  try {
    const status = await fetch(`${baseUrl}/api/commerce/status`, { headers: { "X-Test-Role": "designer" } });
    const statusPayload = await status.json();
    assert.equal(statusPayload.data.capabilities.trafficMetrics.available, true);
    assert.equal(statusPayload.data.capabilities.trafficMetrics.mode, "local_collector");

    const performance = await fetch(`${baseUrl}/api/commerce/product-performance?from=2026-08-25&to=2026-09-01`, {
      headers: { "X-Test-Role": "designer" }
    });
    const performancePayload = await performance.json();
    assert.equal(performance.status, 200);
    assert.equal(performancePayload.data.rows[0].platformSpu, "SPU-1");
    assert.deepEqual(calls.find((call) => call.type === "performance"), {
      type: "performance",
      input: { from: "2026-08-25", to: "2026-09-01" }
    });

    const forbidden = await fetch(`${baseUrl}/api/commerce/traffic-import/batches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "designer" },
      body: JSON.stringify(body)
    });
    assert.equal(forbidden.status, 403);

    const accepted = await fetch(`${baseUrl}/api/commerce/traffic-import/batches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "operator" },
      body: JSON.stringify(body)
    });
    const acceptedPayload = await accepted.json();
    assert.equal(accepted.status, 201);
    assert.equal(acceptedPayload.data.batch.importedCount, 1);
    const importedCall = calls.find((call) => call.actorId === "operator-http");
    assert.equal(importedCall.actorId, "operator-http");
    assert.deepEqual(importedCall.input, body);

    const emptyRequest = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "designer" },
      body: "{}"
    });
    const emptyRequestPayload = await emptyRequest.json();
    assert.equal(emptyRequest.status, 400);
    assert.equal(emptyRequestPayload.error.code, "VALIDATION_ERROR");
    assert.equal(targetedRequestCalls.length, 1,
      "an empty HTTP request must not create a collector task");

    const requested = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "designer" },
      body: JSON.stringify({ platformSpus: ["SPU-1"] })
    });
    const requestedPayload = await requested.json();
    assert.equal(requested.status, 202);
    assert.equal(requestedPayload.data.refreshRequest.status, "queued");
    assert.equal(targetedRequestCalls.length, 2);
    assert.equal(targetedRequestCalls[1].requestedBy, "designer-http");

    const latest = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/latest`, {
      headers: { "X-Test-Role": "reviewer" }
    });
    assert.equal(latest.status, 200);
    const latestPayload = await latest.json();
    assert.equal("requestedBy" in latestPayload.data.refreshRequest, false);
    assert.equal("claimedBy" in latestPayload.data.refreshRequest, false);
    assert.equal("collectorId" in latestPayload.data.refreshRequest, false);

    const specific = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1`, {
      headers: { "X-Test-Role": "reviewer" }
    });
    const specificPayload = await specific.json();
    assert.equal(specific.status, 200);
    assert.equal(specificPayload.data.refreshRequest.id, "refresh-1");
    assert.equal("collectorId" in specificPayload.data.refreshRequest, false);

    const forbiddenClaim = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "designer" },
      body: JSON.stringify({ collectorId: "collector-fixed-pc" })
    });
    assert.equal(forbiddenClaim.status, 403);

    const unregisteredCollector = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "operator" },
      body: JSON.stringify({ collectorId: "collector-fixed-pc" })
    });
    assert.equal(unregisteredCollector.status, 403);

    const claimed = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/claim`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-Role": "operator",
        "X-Frame-Collector-Token": "synthetic-fixed-collector-token-123456"
      },
      body: JSON.stringify({ collectorId: "collector-fixed-pc" })
    });
    assert.equal(claimed.status, 200);
    assert.equal(refreshCalls.at(-1).input.claimedBy, "operator-http");

    const forbiddenRenew = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/renew`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-Role": "designer",
        "X-Frame-Collector-Token": "synthetic-fixed-collector-token-123456"
      },
      body: JSON.stringify({ collectorId: "collector-fixed-pc" })
    });
    assert.equal(forbiddenRenew.status, 403,
      "a viewer role must not be able to extend a collector claim");

    const unregisteredRenew = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/renew`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "operator" },
      body: JSON.stringify({ collectorId: "collector-fixed-pc" })
    });
    assert.equal(unregisteredRenew.status, 403,
      "renewing a claim must require the collector device token");

    const renewed = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/renew`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-Role": "operator",
        "X-Frame-Collector-Token": "synthetic-fixed-collector-token-123456"
      },
      body: JSON.stringify({ collectorId: "collector-fixed-pc" })
    });
    const renewedPayload = await renewed.json();
    assert.equal(renewed.status, 200);
    assert.equal(renewedPayload.data.refreshRequest.status, "claimed");
    assert.deepEqual(refreshCalls.at(-1), {
      type: "renew",
      input: {
        requestId: "refresh-1",
        collectorId: "collector-fixed-pc",
        actorId: "operator-http"
      }
    });

    const imported = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-Role": "operator",
        "X-Frame-Collector-Token": "synthetic-fixed-collector-token-123456"
      },
      body: JSON.stringify({ collectorId: "collector-fixed-pc", batch: body })
    });
    const importedPayload = await imported.json();
    assert.equal(imported.status, 201);
    assert.equal(importedPayload.data.refreshRequest.status, "succeeded");
    assert.equal(refreshCalls.at(-1).input.actorId, "operator-http");

    const forbiddenFail = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/fail`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-Role": "designer",
        "X-Frame-Collector-Token": "synthetic-fixed-collector-token-123456"
      },
      body: JSON.stringify({ collectorId: "collector-fixed-pc", errorCode: "LINGXING_LOGIN_REQUIRED" })
    });
    assert.equal(forbiddenFail.status, 403);

    const unregisteredFail = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/fail`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-Role": "operator" },
      body: JSON.stringify({ collectorId: "collector-fixed-pc", errorCode: "LINGXING_LOGIN_REQUIRED" })
    });
    assert.equal(unregisteredFail.status, 403);

    const acceptedFail = await fetch(`${baseUrl}/api/commerce/traffic-refresh-requests/refresh-1/fail`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-Role": "operator",
        "X-Frame-Collector-Token": "synthetic-fixed-collector-token-123456"
      },
      body: JSON.stringify({ collectorId: "collector-fixed-pc", errorCode: "LINGXING_LOGIN_REQUIRED" })
    });
    const acceptedFailPayload = await acceptedFail.json();
    assert.equal(acceptedFail.status, 200);
    assert.equal(acceptedFailPayload.data.refreshRequest.status, "failed");
    assert.deepEqual(refreshCalls.at(-1), {
      type: "fail",
      input: {
        requestId: "refresh-1",
        collectorId: "collector-fixed-pc",
        actorId: "operator-http",
        errorCode: "LINGXING_LOGIN_REQUIRED"
      }
    });

    console.log(JSON.stringify({ ok: true, cases: 54 }, null, 2));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
