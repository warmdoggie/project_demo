const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");
const { baseWorkspaceDatabase, installStorageFixture } = require("./workspaceIsolationTestHarness");
const { sendError } = require("../utils/response");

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

async function main() {
  const baseDatabaseUrl = process.env.DATABASE_URL
    || "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
  const testDatabase = await createTemporaryPostgresDatabase(baseDatabaseUrl, "frame_commerce_acceptance");
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;
  process.env.AUTH_REQUIRED = "true";

  const database = { current: baseWorkspaceDatabase() };
  database.current.productCards = [{ id: "product-card-1", productName: "Lip Oil", status: "active" }];
  database.current.productSkus = [{ id: "product-sku-1", productCardId: "product-card-1", skuCode: "03", status: "active" }];
  database.current.productImages = [{
    id: "product-image-1",
    productCardId: "product-card-1",
    productSkuId: "product-sku-1",
    status: "active"
  }];
  database.current.assets = [{ id: "asset-adopted", type: "generated_output" }];
  database.current.generatedVersions = [{
    id: "version-adopted",
    assetId: "asset-adopted",
    imageType: "main",
    status: "generated",
    selectionCount: 1,
    isSelected: false
  }];
  const restoreStorage = installStorageFixture(database);
  let postgresRepository;
  let listening;
  try {
    postgresRepository = require("../repositories/postgresRepository");
    await postgresRepository.ensureDatabase();
    const { createCommerceRepository } = require("../repositories/commerceRepository");
    const { createLingxingFixtureProvider } = require("../providers/lingxingFixtureProvider");
    const adapter = require("../services/lingxingCommerceAdapter");
    const { createCommerceSyncService } = require("../services/commerceSyncService");
    const { createCommerceCatalogService } = require("../services/commerceCatalogService");
    const { createMainImageDeploymentService } = require("../services/mainImageDeploymentService");
    const { createCommerceRouter } = require("../routes/commerce");

    const repository = createCommerceRepository({
      pool: postgresRepository.getPool(),
      now: () => new Date("2026-08-19T08:00:00.000Z")
    });
    const provider = createLingxingFixtureProvider();
    let syncIndex = 0;
    const syncService = createCommerceSyncService({
      provider,
      adapter,
      repository,
      now: () => new Date("2026-08-19T08:00:00.000Z"),
      idGenerator: () => `sync-acceptance-${++syncIndex}`
    });
    const catalogService = createCommerceCatalogService({ commerceRepository: repository });
    let deploymentIndex = 0;
    const deploymentService = createMainImageDeploymentService({
      commerceRepository: repository,
      now: () => new Date("2026-08-19T08:00:00.000Z"),
      idGenerator: () => `deployment-acceptance-${++deploymentIndex}`
    });

    const catalog = await syncService.syncCatalog({ actorId: "user_admin", triggerType: "manual" });
    assert.equal(catalog.status, "success");
    const sales = await syncService.syncSales({
      from: "2026-05-22",
      to: "2026-08-18",
      actorId: "user_admin",
      triggerType: "manual"
    });
    assert.equal(sales.status, "success");

    const [listing] = await repository.listListings();
    await catalogService.mapListing({
      listingId: listing.id,
      productCardId: "product-card-1",
      productSkuId: "product-sku-1",
      actor: { id: "user_admin", role: "admin" }
    });
    await deploymentService.deployMainImage({
      listingId: listing.id,
      sourceType: "frame_generated",
      generatedVersionId: "version-adopted",
      effectiveFrom: "2026-08-17T01:00:00.000Z",
      confirmedLive: true,
      actor: { id: "user_admin", role: "admin" }
    });
    await deploymentService.deployMainImage({
      listingId: listing.id,
      sourceType: "user_upload",
      productImageId: "product-image-1",
      effectiveFrom: "2026-08-18T01:00:00.000Z",
      confirmedLive: true,
      actor: { id: "user_admin", role: "admin" }
    });
    await syncService.syncSales({
      from: "2026-05-22",
      to: "2026-08-18",
      actorId: "user_admin",
      triggerType: "manual"
    });

    const counts = await postgresRepository.getPool().query(`
      SELECT
        (SELECT count(*)::int FROM commerce_stores) AS stores,
        (SELECT count(*)::int FROM commerce_listings) AS listings,
        (SELECT count(*)::int FROM commerce_listing_variants) AS variants,
        (SELECT count(*)::int FROM listing_daily_snapshots) AS snapshots,
        (SELECT count(*)::int FROM main_image_deployments) AS deployments
    `);
    assert.deepEqual(counts.rows[0], {
      stores: 1,
      listings: 1,
      variants: 1,
      snapshots: 2,
      deployments: 2
    });
    const dashboard = await deploymentService.getDashboard({
      listingId: listing.id,
      from: "2026-08-17",
      to: "2026-08-18"
    });
    assert.deepEqual(dashboard.transitionDays, ["2026-08-17", "2026-08-18"]);
    assert.equal(dashboard.deployments[0].effectiveTo, "2026-08-18T01:00:00.000Z");
    assert.equal(dashboard.deployments[1].effectiveTo, null);

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.currentUser = { id: "user_admin", role: "admin" };
      next();
    });
    app.use("/api/commerce", createCommerceRouter({
      env: { COMMERCE_SYNC_SCHEDULE_ENABLED: "false" },
      providerState: { mode: "fixture", isTestData: true },
      repository,
      syncService,
      catalogService,
      deploymentService
    }));
    app.use((error, req, res, next) => {
      sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message, error.details);
    });
    listening = await listen(app);
    const statusResponse = await fetch(`${listening.baseUrl}/api/commerce/status`);
    const statusPayload = await statusResponse.json();
    assert.equal(statusPayload.data.isTestData, true);
    assert.equal(statusPayload.data.capabilities.trafficMetrics.available, false);
    assert.equal(Object.prototype.hasOwnProperty.call(statusPayload.data.capabilities.trafficMetrics, "value"), false);

    const documentationPath = path.join(
      __dirname,
      "..",
      "..",
      "docs",
      "verification",
      "lingxing-temu-public-openapi-phase-one.md"
    );
    assert.equal(fs.existsSync(documentationPath), true, "operator verification record must exist");

    const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));
    assert.equal(
      packageJson.scripts.preverify.split(" && ")[0],
      "npm run verify:commerce",
      "root verification must run the complete commerce acceptance suite first"
    );

    console.log(JSON.stringify({ ok: true, cases: 15 }, null, 2));
  } finally {
    if (listening) await close(listening.server);
    if (postgresRepository) await postgresRepository.getPool().end().catch(() => undefined);
    restoreStorage();
    await testDatabase.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
