const assert = require("node:assert/strict");
const { createLingxingFixtureProvider } = require("../providers/lingxingFixtureProvider");
const adapter = require("../services/lingxingCommerceAdapter");
const { initialBackfillWindow, rollingWindow } = require("../services/commerceSyncWindow");
const { createCommerceSyncService } = require("../services/commerceSyncService");
const { createCommerceSyncScheduler } = require("../services/commerceSyncScheduler");

function createMemoryRepository() {
  const state = {
    runs: [],
    stores: [],
    listings: [],
    prices: [],
    snapshots: [],
    errors: []
  };
  return {
    state,
    async createSyncRun(input) {
      const run = { ...input, status: "running" };
      state.runs.push(run);
      return run;
    },
    async finishSyncRun(id, result) {
      const run = state.runs.find((item) => item.id === id);
      Object.assign(run, result);
      return run;
    },
    async appendSyncError(syncRunId, error) {
      state.errors.push({ syncRunId, ...error });
    },
    async upsertStores(rows) {
      state.stores = rows.map((row, index) => ({ id: `store-${index + 1}`, ...row }));
      return state.stores;
    },
    async upsertListings(rows) {
      state.listings = rows;
      return rows.map((row, index) => ({ id: `listing-${index + 1}`, ...row }));
    },
    async upsertSupplyPrices(rows) {
      state.prices.push(...rows);
      return rows;
    },
    async listStores() {
      return state.stores;
    },
    async upsertDailySnapshots(rows) {
      for (const row of rows) {
        const key = `${row.providerStoreId}|${row.siteCode}|${row.platformSpu}|${row.sourceDate}`;
        const existing = state.snapshots.findIndex((item) => item.key === key);
        const record = { key, ...row };
        if (existing === -1) state.snapshots.push(record);
        else state.snapshots[existing] = { ...state.snapshots[existing], ...record };
      }
      return rows;
    }
  };
}

async function main() {
  assert.deepEqual(initialBackfillWindow("2026-08-19"), {
    from: "2026-05-22",
    to: "2026-08-18"
  });
  assert.deepEqual(rollingWindow("2026-08-19"), {
    from: "2026-08-16",
    to: "2026-08-18"
  });

  const fixtureProvider = createLingxingFixtureProvider();
  const providerCalls = [];
  const provider = {
    mode: fixtureProvider.mode,
    async listStores(body) {
      providerCalls.push({ method: "stores", body });
      return fixtureProvider.listStores(body);
    },
    async listTemuProducts(body) {
      providerCalls.push({ method: "products", body });
      return fixtureProvider.listTemuProducts(body);
    },
    async listSalesStats(body) {
      providerCalls.push({ method: "sales", body });
      return fixtureProvider.listSalesStats(body);
    }
  };
  const repository = createMemoryRepository();
  let nextId = 1;
  const service = createCommerceSyncService({
    provider,
    adapter,
    repository,
    now: () => new Date("2026-08-19T08:00:00.000Z"),
    idGenerator: () => `sync-${nextId++}`,
    pageLength: 20
  });

  const catalog = await service.syncCatalog({ actorId: "admin-1", triggerType: "manual" });
  assert.equal(catalog.status, "success");
  assert.equal(repository.state.stores.length, 1);
  assert.equal(repository.state.listings[0].sourceProductId, "temu-row-1001");
  assert.deepEqual(repository.state.prices[0], {
    sourceProductId: "temu-row-1001",
    providerStoreId: "store-semi-1",
    platformSpu: "spu-1001",
    price: "77",
    currency: "¥",
    effectiveFrom: "2026-08-01",
    effectiveTo: null
  });
  assert.deepEqual(providerCalls.find((call) => call.method === "stores").body.platform_code, [10024]);

  providerCalls.length = 0;
  const sales = await service.syncSales({
    from: "2026-08-17",
    to: "2026-08-18",
    actorId: "admin-1",
    triggerType: "manual"
  });
  assert.equal(sales.status, "success");
  assert.deepEqual(
    providerCalls.filter((call) => call.method === "sales").map((call) => call.body.result_type),
    ["1", "2", "3"]
  );
  for (const call of providerCalls.filter((item) => item.method === "sales")) {
    assert.equal(call.body.data_type, "5");
    assert.equal(call.body.date_unit, "4");
    assert.deepEqual(call.body.sids, ["store-semi-1"]);
  }
  assert.equal(repository.state.snapshots.length, 2);
  assert.equal(repository.state.snapshots[1].unitSales, 12);
  assert.equal(repository.state.snapshots[1].orderCount, 10);
  assert.equal(repository.state.snapshots[1].salesAmount, "155.88");

  const partialRepository = createMemoryRepository();
  await partialRepository.upsertStores(repository.state.stores);
  const partialProvider = {
    ...fixtureProvider,
    async listSalesStats(body) {
      if (String(body.result_type) === "2") {
        const error = new Error("rate limited");
        error.code = "LINGXING_RATE_LIMITED";
        error.safeSummary = "Lingxing business request failed";
        error.retryable = true;
        throw error;
      }
      return fixtureProvider.listSalesStats(body);
    }
  };
  const partialService = createCommerceSyncService({
    provider: partialProvider,
    adapter,
    repository: partialRepository,
    now: () => new Date("2026-08-19T08:00:00.000Z"),
    idGenerator: () => "sync-partial",
    pageLength: 20
  });
  const partial = await partialService.syncSales({
    from: "2026-08-17",
    to: "2026-08-18",
    actorId: "admin-1",
    triggerType: "manual"
  });
  assert.equal(partial.status, "partial");
  assert.equal(partialRepository.state.snapshots[0].orderCount, null);
  assert.equal(partialRepository.state.snapshots[0].unitSales, 8);
  assert.equal(partialRepository.state.snapshots[0].salesAmount, "100.00");
  assert.equal(partialRepository.state.errors[0].errorCode, "LINGXING_RATE_LIMITED");
  assert.equal(partialRepository.state.errors[0].retryable, true);

  const authRepository = createMemoryRepository();
  await authRepository.upsertStores(repository.state.stores);
  let authCalls = 0;
  const authService = createCommerceSyncService({
    provider: {
      mode: "live",
      async listSalesStats() {
        authCalls += 1;
        const error = new Error("authentication failed");
        error.code = "LINGXING_AUTH_FAILED";
        error.safeSummary = "Lingxing token request failed";
        error.retryable = false;
        throw error;
      }
    },
    adapter,
    repository: authRepository,
    idGenerator: () => "sync-auth-failed"
  });
  await assert.rejects(
    () => authService.syncSales({
      from: "2026-08-17",
      to: "2026-08-18",
      actorId: "admin-1",
      triggerType: "manual"
    }),
    (error) => error.code === "LINGXING_AUTH_FAILED"
  );
  assert.equal(authCalls, 1, "authentication failure must stop before other result types or stores");
  assert.equal(authRepository.state.snapshots.length, 0);
  assert.equal(authRepository.state.runs[0].status, "failed");

  const scheduled = [];
  const scheduler = createCommerceSyncScheduler({
    env: {
      COMMERCE_SYNC_SCHEDULE_ENABLED: "true",
      COMMERCE_CATALOG_SYNC_INTERVAL_MS: "21600000",
      COMMERCE_SALES_SYNC_INTERVAL_MS: "86400000"
    },
    providerMode: "live",
    syncService: { syncCatalog() {}, syncSales() {} },
    setIntervalImpl(handler, interval) {
      const timer = { handler, interval, unrefCalled: false, unref() { this.unrefCalled = true; } };
      scheduled.push(timer);
      return timer;
    }
  });
  assert.equal(scheduler.started, true);
  assert.deepEqual(scheduled.map((timer) => timer.interval), [21600000, 86400000]);
  assert.equal(scheduled.every((timer) => timer.unrefCalled), true);
  assert.equal(createCommerceSyncScheduler({
    env: { COMMERCE_SYNC_SCHEDULE_ENABLED: "true" },
    providerMode: "fixture",
    syncService: {}
  }).started, false, "fixture mode must never start production timers");

  console.log(JSON.stringify({ ok: true, cases: 22 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
