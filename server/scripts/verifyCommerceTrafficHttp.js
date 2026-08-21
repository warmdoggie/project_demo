const assert = require("node:assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");
const { createCommerceRouter } = require("../routes/commerce");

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

async function main() {
  process.env.AUTH_REQUIRED = "true";
  const calls = [];
  const router = createCommerceRouter({
    env: {},
    providerState: { mode: "disabled", isTestData: false },
    repository: {
      async listStores() { return []; },
      async listListings() { return []; },
      async listSyncRuns() { return []; }
    },
    trafficImportService: {
      async importBatch(input) {
        calls.push(input);
        return { id: "traffic-batch-1", rowCount: 1, importedCount: 1, unchangedCount: 0 };
      }
    }
  });
  const server = await new Promise((resolve) => {
    const value = buildApp(router).listen(0, "127.0.0.1", () => resolve(value));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const body = {
    sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: [{ providerStoreId: "store-1", siteCode: "US", platformSpu: "spu-1", sourceDate: "2026-08-19" }]
  };
  try {
    const status = await fetch(`${baseUrl}/api/commerce/status`, { headers: { "X-Test-Role": "designer" } });
    const statusPayload = await status.json();
    assert.equal(statusPayload.data.capabilities.trafficMetrics.available, true);
    assert.equal(statusPayload.data.capabilities.trafficMetrics.mode, "browser_import");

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
    assert.equal(calls[0].actorId, "operator-http");
    assert.deepEqual(calls[0].input, body);

    console.log(JSON.stringify({ ok: true, cases: 6 }, null, 2));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
