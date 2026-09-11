const assert = require("node:assert/strict");
require("../config/env");
const {
  createTemporaryPostgresDatabase,
  endPostgresPoolFully
} = require("./postgresTestDatabase");
const { normalizeTrafficImport } = require("../services/commerceTrafficImportService");

async function main() {
  const baseDatabaseUrl = process.env.DATABASE_URL
    || "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
  const testDatabase = await createTemporaryPostgresDatabase(baseDatabaseUrl, "frame_traffic");
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;

  let postgresRepository;
  try {
    postgresRepository = require("../repositories/postgresRepository");
    const { createCommerceRepository } = require("../repositories/commerceRepository");
    await postgresRepository.ensureDatabase();
    const pool = postgresRepository.getPool();
    let clock = new Date("2026-08-20T10:00:00.000Z");
    const repository = createCommerceRepository({
      pool,
      now: () => new Date(clock),
      idGenerator: (() => {
        let value = 0;
        return () => `traffic-test-${++value}`;
      })()
    });

    const tables = await pool.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname='public' AND tablename IN (
        'commerce_traffic_import_batches', 'commerce_traffic_refresh_requests',
        'listing_traffic_daily_snapshots'
      ) ORDER BY tablename
    `);
    assert.deepEqual(tables.rows.map((row) => row.tablename), [
      "commerce_traffic_import_batches",
      "commerce_traffic_refresh_requests",
      "listing_traffic_daily_snapshots"
    ]);

    const requested = await repository.createTrafficRefreshRequest({
      requestedBy: "designer-1",
      platformSpus: ["spu-1001", "spu-1002"],
      requestedFrom: "2026-08-19",
      requestedTo: "2026-08-20"
    });
    assert.equal(requested.status, "queued");
    assert.equal(requested.requestedBy, "designer-1");
    assert.deepEqual(requested.platformSpus, ["spu-1001", "spu-1002"]);
    assert.equal(requested.requestedFrom, "2026-08-19");
    assert.equal(requested.requestedTo, "2026-08-20");
    assert.equal((await repository.getTrafficRefreshRequest(requested.id)).id, requested.id);
    const duplicateRequest = await repository.createTrafficRefreshRequest({ requestedBy: "reviewer-1" });
    assert.equal(duplicateRequest.id, requested.id, "only one active refresh request may be queued");

    const claimed = await repository.claimTrafficRefreshRequest({
      collectorId: "collector-fixed-pc",
      claimedBy: "operator-1",
      leaseMilliseconds: 300000
    });
    assert.equal(claimed.id, requested.id);
    assert.equal(claimed.status, "claimed");
    assert.equal(claimed.collectorId, "collector-fixed-pc");
    assert.equal(await repository.claimTrafficRefreshRequest({
      collectorId: "collector-second-pc",
      claimedBy: "operator-2",
      leaseMilliseconds: 300000
    }), null, "an active collector lease must exclude a second collector");

    await repository.upsertStores([{
      providerStoreId: "store-semi-1",
      name: "Temu US",
      region: "US",
      timezone: null,
      fulfillmentMode: "semi_managed",
      status: "active",
      sourceUpdatedAt: null
    }]);
    const [listing] = await repository.upsertListings([{
      sourceProductId: "temu-row-1001",
      providerStoreId: "store-semi-1",
      platformSpu: "spu-1001",
      title: "Test product",
      sourceImageUrl: null,
      status: "active",
      sourceUpdatedAt: null
    }]);

    const normalized = normalizeTrafficImport({
      sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis?token=discard-me",
      capturedAt: "2026-08-20T09:00:00.000Z",
      rows: [{
        providerStoreId: "store-semi-1",
        siteCode: "US",
        platformSpu: "spu-1001",
        sourceDate: "2026-08-19",
        impressions: 1000,
        clicks: 100,
        visitors: 80,
        pageViews: 120,
        addToCartUsers: 16,
        favoriteUsers: null,
        paidOrders: 8,
        paidUnits: 9,
        allPaidBuyers: 8,
        detailPaidBuyers: 6,
        activityPrice: "19.99",
        declaredPrice: "22.50",
        supplyPrice: "12.30",
        priceCurrency: "USD"
      }]
    });
    const atomic = await repository.importTrafficBatchForRefresh({
      requestId: requested.id,
      collectorId: "collector-fixed-pc",
      claimedBy: "operator-1",
      input: { ...normalized, actorId: "operator-1" }
    });
    const first = atomic.batch;
    assert.equal(first.importedCount, 1);
    assert.equal(first.unchangedCount, 0);

    const completed = atomic.request;
    assert.equal(completed.status, "succeeded");
    assert.equal(completed.importBatchId, first.id);

    const expiring = await repository.createTrafficRefreshRequest({ requestedBy: "designer-2" });
    await repository.claimTrafficRefreshRequest({
      collectorId: "collector-fixed-pc",
      claimedBy: "operator-1",
      leaseMilliseconds: 300000
    });
    clock = new Date("2026-08-20T10:06:00.000Z");
    const batchCountBeforeExpiry = await pool.query("SELECT COUNT(*)::int AS count FROM commerce_traffic_import_batches");
    await assert.rejects(
      () => repository.importTrafficBatchForRefresh({
        requestId: expiring.id,
        collectorId: "collector-fixed-pc",
        claimedBy: "operator-1",
        input: { ...normalized, actorId: "operator-1" }
      }),
      (error) => error.code === "TRAFFIC_REFRESH_CLAIM_INVALID"
    );
    const batchCountAfterExpiry = await pool.query("SELECT COUNT(*)::int AS count FROM commerce_traffic_import_batches");
    assert.equal(batchCountAfterExpiry.rows[0].count, batchCountBeforeExpiry.rows[0].count,
      "expired refresh import must roll back without creating a batch");
    clock = new Date("2026-08-20T10:07:00.000Z");

    const reclaimed = await repository.claimTrafficRefreshRequest({
      collectorId: "collector-fixed-pc",
      claimedBy: "operator-1",
      leaseMilliseconds: 300000
    });
    assert.equal(reclaimed.id, expiring.id,
      "an expired claim must be reclaimable by the same collector");
    clock = new Date("2026-08-20T10:11:00.000Z");
    await assert.rejects(
      () => repository.renewTrafficRefreshRequestClaim({
        requestId: reclaimed.id,
        collectorId: "collector-second-pc",
        claimedBy: "operator-1",
        leaseMilliseconds: 300000
      }),
      (error) => error.code === "TRAFFIC_REFRESH_CLAIM_INVALID",
      "only the collector holding the claim may renew it"
    );
    const renewed = await repository.renewTrafficRefreshRequestClaim({
      requestId: reclaimed.id,
      collectorId: "collector-fixed-pc",
      claimedBy: "operator-1",
      leaseMilliseconds: 300000
    });
    assert.equal(renewed.status, "claimed");
    assert.ok(new Date(renewed.claimExpiresAt) > new Date(reclaimed.claimExpiresAt),
      "renewing must extend the claim beyond the original lease");
    clock = new Date("2026-08-20T10:13:00.000Z");
    const renewedImport = await repository.importTrafficBatchForRefresh({
      requestId: reclaimed.id,
      collectorId: "collector-fixed-pc",
      claimedBy: "operator-1",
      input: { ...normalized, actorId: "operator-1" }
    });
    assert.equal(renewedImport.request.status, "succeeded",
      "a renewed claim must let a long collection import after the original lease would have expired");
    await assert.rejects(
      () => repository.renewTrafficRefreshRequestClaim({
        requestId: reclaimed.id,
        collectorId: "collector-fixed-pc",
        claimedBy: "operator-1",
        leaseMilliseconds: 300000
      }),
      (error) => error.code === "TRAFFIC_REFRESH_CLAIM_INVALID",
      "a completed refresh request must not be renewable"
    );
    clock = new Date("2026-08-20T10:14:00.000Z");

    const duplicate = await repository.importTrafficBatch({ ...normalized, actorId: "operator-1" });
    assert.equal(duplicate.importedCount, 0, "identical recapture must not rewrite the fact");
    assert.equal(duplicate.unchangedCount, 1);

    const corrected = normalizeTrafficImport({
      ...normalized,
      capturedAt: "2026-08-20T10:00:00.000Z",
      rows: [{ ...normalized.rows[0], clicks: 125, paidUnits: null }]
    });
    const correction = await repository.importTrafficBatch({ ...corrected, actorId: "operator-1" });
    assert.equal(correction.importedCount, 1);

    const dashboard = await repository.getDashboard({
      listingId: listing.id,
      from: "2026-08-19",
      to: "2026-08-19"
    });
    assert.equal(dashboard.traffic.length, 1);
    assert.equal(dashboard.traffic[0].sourceDate, "2026-08-19",
      "daily traffic dates must be JSON-safe YYYY-MM-DD strings for trend charts");
    assert.equal(dashboard.traffic[0].clicks, 125);
    assert.equal(dashboard.traffic[0].paidUnits, null, "a corrected missing value must stay null");
    assert.equal(dashboard.traffic[0].clickThroughRate, 0.125);
    assert.equal(dashboard.traffic[0].addToCartRate, 0.2);
    assert.equal(dashboard.traffic[0].visitorConversionRate, 0.1);
    assert.equal(dashboard.traffic[0].detailConversionRate, 0.075);
    assert.equal(dashboard.traffic[0].clickOrderConversionRate, 0.064);
    assert.equal(dashboard.traffic[0].exposureOrderConversionRate, 0.008);
    assert.equal(dashboard.traffic[0].activityPrice, "19.990000");
    assert.equal(dashboard.traffic[0].declaredPrice, "22.500000");
    assert.equal(dashboard.traffic[0].supplyPrice, "12.300000");
    assert.equal(dashboard.traffic[0].priceCurrency, "USD");

    const persistedUrl = await pool.query("SELECT source_page_url FROM commerce_traffic_import_batches LIMIT 1");
    assert.equal(persistedUrl.rows[0].source_page_url.includes("token="), false);

    const pageOnly = normalizeTrafficImport({
      sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
      capturedAt: "2026-08-20T11:00:00.000Z",
      rows: [{
        providerStoreId: "store-page-only",
        providerStoreName: "Temu UK",
        siteCode: "UK",
        platformSpu: "spu-page-only",
        productTitle: "Page-only product",
        sourceDate: "2026-08-19",
        impressions: 25,
        clicks: 5,
        visitors: 4
      }]
    });
    await repository.importTrafficBatch({ ...pageOnly, actorId: "operator-1" });
    const pageStores = await repository.listStores();
    const pageStore = pageStores.find((store) => store.providerStoreId === "store-page-only");
    assert.equal(pageStore.name, "Temu UK", "page-only import must create a usable store identity");
    const pageListings = await repository.listListings({ storeId: pageStore.id });
    assert.equal(pageListings[0].platformSpu, "spu-page-only");
    assert.equal(pageListings[0].title, "Page-only product");
    const performance = await repository.listProductPerformance({
      from: "2026-08-19",
      to: "2026-08-19"
    });
    const performanceRow = performance.find((row) => row.platformSpu === "spu-1001");
    assert.equal(performanceRow.storeName, "Temu US");
    assert.equal(performanceRow.siteCode, "US");
    assert.equal(performanceRow.impressions, 1000);
    assert.equal(performanceRow.clicks, 125);
    assert.equal(performanceRow.visitors, 80);
    assert.equal(performanceRow.lastCapturedAt, "2026-08-20T10:00:00.000Z");

    console.log(JSON.stringify({ ok: true, cases: 51 }, null, 2));
  } finally {
    if (postgresRepository) {
      await endPostgresPoolFully(postgresRepository.getPool()).catch(() => undefined);
    }
    await testDatabase.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
