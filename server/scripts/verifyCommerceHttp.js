const assert = require("node:assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");
const { createCommerceRouter } = require("../routes/commerce");

function actorFor(role) {
  return role ? { id: `${role}-http`, role, name: `${role} HTTP` } : null;
}

function buildApp(router) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = actorFor(req.get("X-Test-Role"));
    next();
  });
  app.use("/api/commerce", router);
  app.use((error, req, res, next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message, error.details);
  });
  return app;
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

async function request(baseUrl, path, { method = "GET", role, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(role ? { "X-Test-Role": role } : {}),
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, payload: await response.json() };
}

async function main() {
  process.env.AUTH_REQUIRED = "true";
  const calls = [];
  const repository = {
    async listStores() {
      return [{ id: "store-1", name: "Temu Test", accessToken: "must-not-leak" }];
    },
    async listListings() {
      return [{ id: "listing-1", platformSpu: "spu-1001", cookie: "must-not-leak" }];
    },
    async listSyncRuns() {
      return [{ id: "sync-1", status: "success", authorization: "must-not-leak" }];
    }
  };
  const router = createCommerceRouter({
    env: { COMMERCE_SYNC_SCHEDULE_ENABLED: "false" },
    providerState: { mode: "fixture", isTestData: true },
    repository,
    syncService: {
      async syncCatalog(input) { calls.push(["syncCatalog", input]); return { id: "sync-catalog", status: "success" }; },
      async syncSales(input) { calls.push(["syncSales", input]); return { id: "sync-sales", status: "success" }; },
      async syncAll(input) { calls.push(["syncAll", input]); return { catalog: {}, sales: {} }; }
    },
    catalogService: {
      async mapListing(input) { calls.push(["mapListing", input]); return { id: input.listingId, productCardId: input.productCardId }; }
    },
    deploymentService: {
      async deployMainImage(input) { calls.push(["deployMainImage", input]); return { id: "deployment-1", ...input }; },
      async getDashboard() {
        return { daily: [], deployments: [], apiSecret: "must-not-leak" };
      }
    }
  });
  const listening = await listen(buildApp(router));
  try {
    const anonymous = await request(listening.baseUrl, "/api/commerce/status");
    assert.equal(anonymous.response.status, 401);

    const status = await request(listening.baseUrl, "/api/commerce/status", { role: "designer" });
    assert.equal(status.response.status, 200);
    assert.equal(status.payload.data.mode, "fixture");
    assert.equal(status.payload.data.isTestData, true);
    assert.equal(status.payload.data.capabilities.trafficMetrics.available, false);

    const stores = await request(listening.baseUrl, "/api/commerce/stores", { role: "designer" });
    assert.equal(stores.response.status, 200);
    assert.equal(JSON.stringify(stores.payload).includes("must-not-leak"), false);
    assert.equal(/secret|token|authorization|cookie/i.test(JSON.stringify(stores.payload)), false);

    const forbiddenSync = await request(listening.baseUrl, "/api/commerce/sync-runs", {
      method: "POST",
      role: "designer",
      body: { scope: "catalog" }
    });
    assert.equal(forbiddenSync.response.status, 403);

    const sync = await request(listening.baseUrl, "/api/commerce/sync-runs", {
      method: "POST",
      role: "admin",
      body: { scope: "sales", from: "2026-08-17", to: "2026-08-18" }
    });
    assert.equal(sync.response.status, 202);
    assert.equal(calls[0][0], "syncSales");
    assert.equal(calls[0][1].actorId, "admin-http");

    const mapped = await request(listening.baseUrl, "/api/commerce/listings/listing-1/mapping", {
      method: "PATCH",
      role: "operator",
      body: { productCardId: "product-card-1", productSkuId: "product-sku-1" }
    });
    assert.equal(mapped.response.status, 200);
    assert.equal(calls[1][0], "mapListing");

    const unconfirmed = await request(listening.baseUrl, "/api/commerce/listings/listing-1/main-image-deployments", {
      method: "POST",
      role: "operator",
      body: {
        sourceType: "user_upload",
        productImageId: "product-image-1",
        effectiveFrom: "2026-08-19T01:00:00.000Z",
        confirmedLive: false
      }
    });
    assert.equal(unconfirmed.response.status, 400);

    const deployed = await request(listening.baseUrl, "/api/commerce/listings/listing-1/main-image-deployments", {
      method: "POST",
      role: "operator",
      body: {
        sourceType: "user_upload",
        productImageId: "product-image-1",
        effectiveFrom: "2026-08-19T01:00:00.000Z",
        confirmedLive: true
      }
    });
    assert.equal(deployed.response.status, 201);
    assert.equal(calls[2][0], "deployMainImage");

    const dashboard = await request(
      listening.baseUrl,
      "/api/commerce/listings/listing-1/dashboard?from=2026-08-17&to=2026-08-19",
      { role: "designer" }
    );
    assert.equal(dashboard.response.status, 200);
    assert.equal(/secret|token|authorization|cookie/i.test(JSON.stringify(dashboard.payload)), false);

    console.log(JSON.stringify({ ok: true, cases: 13 }, null, 2));
  } finally {
    await close(listening.server);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
