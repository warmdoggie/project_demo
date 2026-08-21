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
    const repository = createCommerceRepository({
      pool,
      now: () => new Date("2026-08-20T10:00:00.000Z"),
      idGenerator: (() => {
        let value = 0;
        return () => `traffic-test-${++value}`;
      })()
    });

    const tables = await pool.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname='public' AND tablename IN (
        'commerce_traffic_import_batches', 'listing_traffic_daily_snapshots'
      ) ORDER BY tablename
    `);
    assert.deepEqual(tables.rows.map((row) => row.tablename), [
      "commerce_traffic_import_batches",
      "listing_traffic_daily_snapshots"
    ]);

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
        detailPaidBuyers: 6
      }]
    });
    const first = await repository.importTrafficBatch({ ...normalized, actorId: "operator-1" });
    assert.equal(first.importedCount, 1);
    assert.equal(first.unchangedCount, 0);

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
    assert.equal(dashboard.traffic[0].clicks, 125);
    assert.equal(dashboard.traffic[0].paidUnits, null, "a corrected missing value must stay null");
    assert.equal(dashboard.traffic[0].clickThroughRate, 0.125);
    assert.equal(dashboard.traffic[0].addToCartRate, 0.2);
    assert.equal(dashboard.traffic[0].visitorConversionRate, 0.1);
    assert.equal(dashboard.traffic[0].detailConversionRate, 0.075);

    const persistedUrl = await pool.query("SELECT source_page_url FROM commerce_traffic_import_batches LIMIT 1");
    assert.equal(persistedUrl.rows[0].source_page_url.includes("token="), false);

    console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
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
