const assert = require("node:assert/strict");
require("../config/env");
const {
  createTemporaryPostgresDatabase,
  endPostgresPoolFully
} = require("./postgresTestDatabase");

async function main() {
  const baseDatabaseUrl = process.env.DATABASE_URL
    || "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
  const testDatabase = await createTemporaryPostgresDatabase(
    baseDatabaseUrl,
    "frame_commerce"
  );
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;

  let postgresRepository;
  try {
    postgresRepository = require("../repositories/postgresRepository");
    const { createCommerceRepository } = require("../repositories/commerceRepository");
    await postgresRepository.ensureDatabase();
    const pool = postgresRepository.getPool();
    const repository = createCommerceRepository({
      pool,
      now: () => new Date("2026-08-19T08:00:00.000Z")
    });

    const tables = await pool.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename LIKE 'commerce_%'
      UNION ALL
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename IN (
        'listing_supply_prices', 'listing_daily_snapshots',
        'listing_traffic_daily_snapshots', 'main_image_deployments'
      )
    `);
    assert.deepEqual(
      new Set(tables.rows.map((row) => row.tablename)),
      new Set([
        "commerce_stores",
        "commerce_listings",
        "commerce_listing_variants",
        "commerce_sync_runs",
        "commerce_sync_run_errors",
        "commerce_traffic_import_batches",
        "commerce_traffic_refresh_requests",
        "commerce_user_spus",
        "listing_supply_prices",
        "listing_daily_snapshots",
        "listing_traffic_daily_snapshots",
        "main_image_deployments"
      ]),
      "ensureDatabase must install every commerce relation"
    );

    const sync = await repository.createSyncRun({
      id: "sync-1",
      provider: "lingxing",
      providerMode: "fixture",
      triggerType: "manual",
      scope: "all",
      requestedFrom: "2026-08-17",
      requestedTo: "2026-08-18",
      activeKey: "lingxing:all:2026-08-17:2026-08-18",
      startedBy: "admin-1"
    });
    const duplicateSync = await repository.createSyncRun({
      id: "sync-duplicate",
      provider: "lingxing",
      providerMode: "fixture",
      triggerType: "manual",
      scope: "all",
      requestedFrom: "2026-08-17",
      requestedTo: "2026-08-18",
      activeKey: "lingxing:all:2026-08-17:2026-08-18",
      startedBy: "admin-1"
    });
    assert.equal(duplicateSync.id, sync.id, "the active sync key must prevent duplicate work");

    const [store] = await repository.upsertStores([{
      providerStoreId: "store-semi-1",
      platformCode: "10024",
      name: "Temu US 半托管测试店铺",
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
      platformSkcId: "skc-id-1001",
      platformSkc: "skc-1001",
      merchantSku: "LIP-MSKU-03",
      sellerSku: "LIP-024-03",
      title: "雾感丝绒唇釉 Rose 03",
      sourceImageUrl: "https://example.invalid/temu/spu-1001.jpg",
      status: "active",
      sourceUpdatedAt: null
    }]);
    assert.equal(listing.storeId, store.id);
    assert.equal(listing.siteCode, undefined, "TemuList has no site field, so the catalog must not invent one");
    assert.equal(listing.variants[0].sourceProductId, "temu-row-1001");
    assert.equal(listing.variants[0].sellerSku, "LIP-024-03");

    await repository.upsertSupplyPrices([{
      sourceProductId: "temu-row-1001",
      providerStoreId: "store-semi-1",
      platformSpu: "spu-1001",
      price: "77",
      currency: "¥",
      effectiveFrom: "2026-08-01",
      effectiveTo: null
    }], "sync-1");

    const snapshot = {
      providerStoreId: "store-semi-1",
      siteCode: "US",
      platformSpu: "spu-1001",
      sourceDate: "2026-08-18",
      sourceTimezone: "America/New_York",
      unitSales: 12,
      orderCount: null,
      salesAmount: "155.88",
      currency: "USD",
      salesMetricDefinition: "temu_spu_units",
      orderMetricDefinition: "temu_spu_paid_orders",
      sourceUpdatedAt: null
    };
    await repository.upsertDailySnapshots([snapshot], "sync-1");
    await repository.upsertDailySnapshots([{ ...snapshot, unitSales: 15, orderCount: 0 }], "sync-1");

    await repository.mapListing({
      listingId: listing.id,
      productCardId: "product-card-1",
      productSkuId: "product-sku-1"
    });
    await repository.createMainImageDeployment({
      id: "deployment-1",
      listingId: listing.id,
      sourceType: "frame_generated",
      generatedVersionId: "generated-version-1",
      productImageId: null,
      effectiveFrom: "2026-08-18T01:00:00.000Z",
      confirmedLive: true,
      operatorNote: "first main image",
      createdBy: "admin-1"
    });
    await repository.createMainImageDeployment({
      id: "deployment-2",
      listingId: listing.id,
      sourceType: "user_upload",
      generatedVersionId: null,
      productImageId: "product-image-1",
      effectiveFrom: "2026-08-19T01:00:00.000Z",
      confirmedLive: true,
      operatorNote: null,
      createdBy: "admin-1"
    });

    await repository.appendSyncError("sync-1", {
      storeId: store.id,
      listingId: listing.id,
      errorClass: "upstream",
      errorCode: "LINGXING_RATE_LIMITED",
      safeSummary: "Lingxing request was rate limited",
      retryable: true,
      attempt: 1,
      occurredAt: "2026-08-19T07:00:00.000Z"
    });
    await repository.finishSyncRun("sync-1", {
      status: "partial",
      storeCount: 1,
      successCount: 0,
      failureCount: 1
    });

    const dashboard = await repository.getDashboard({
      listingId: listing.id,
      from: "2026-08-17",
      to: "2026-08-19"
    });
    assert.equal(dashboard.daily.length, 1, "daily UPSERT must preserve one natural-key row");
    assert.equal(dashboard.daily[0].unitSales, 15, "a corrected source fact replaces the previous value");
    assert.equal(dashboard.daily[0].orderCount, 0, "real zero must remain distinct from missing null");
    assert.equal(dashboard.daily[0].salesAmount, "155.880000", "money must round-trip as NUMERIC text");
    assert.equal(dashboard.supplyPrices[0].price, "77.000000", "供货价 must retain decimal precision");
    assert.equal(dashboard.supplyPrices[0].sourceProductId, "temu-row-1001");
    assert.equal(dashboard.deployments.length, 2);
    assert.equal(dashboard.deployments[0].effectiveTo, "2026-08-19T01:00:00.000Z");
    assert.equal(dashboard.deployments[1].effectiveTo, null);

    const mapped = await repository.getListing(listing.id);
    assert.equal(mapped.productCardId, "product-card-1");
    assert.equal(mapped.productSkuId, "product-sku-1");

    const finished = (await repository.listSyncRuns({ limit: 10 }))[0];
    assert.equal(finished.status, "partial");
    assert.equal(finished.failureCount, 1);
    assert.equal(finished.errors[0].safeSummary, "Lingxing request was rate limited");

    console.log(JSON.stringify({ ok: true, cases: 15 }, null, 2));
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
