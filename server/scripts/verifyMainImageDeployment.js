const assert = require("node:assert/strict");
const { createCommerceCatalogService } = require("../services/commerceCatalogService");
const {
  createMainImageDeploymentService,
  addTransitionMarkers
} = require("../services/mainImageDeploymentService");

function fixtureDatabase() {
  return {
    productCards: [
      { id: "product-card-1", productName: "Lip Oil", status: "active" },
      { id: "product-card-2", productName: "Brow Gel", status: "active" }
    ],
    productSkus: [
      { id: "product-sku-1", productCardId: "product-card-1", skuCode: "03", status: "active" },
      { id: "product-sku-2", productCardId: "product-card-2", skuCode: "B01", status: "active" }
    ],
    productImages: [
      { id: "product-image-active", productCardId: "product-card-1", productSkuId: "product-sku-1", status: "active" },
      { id: "product-image-other", productCardId: "product-card-2", productSkuId: "product-sku-2", status: "active" }
    ],
    assets: [
      { id: "asset-adopted", type: "generated_output" },
      { id: "asset-not-selected", type: "generated_output" }
    ],
    generatedVersions: [
      {
        id: "version-adopted",
        assetId: "asset-adopted",
        imageType: "main",
        status: "generated",
        selectionCount: 1,
        isSelected: false
      },
      {
        id: "version-not-selected",
        assetId: "asset-not-selected",
        imageType: "main",
        status: "generated",
        selectionCount: 0,
        isSelected: false
      }
    ],
    auditLogs: []
  };
}

function createCommerceRepositoryFake() {
  const listing = {
    id: "listing-1",
    providerStoreId: "store-semi-1",
    platformSpu: "spu-1001",
    productCardId: null,
    productSkuId: null
  };
  const deployments = [];
  return {
    listing,
    deployments,
    async getListing(id) {
      if (id !== listing.id) {
        const error = new Error("missing listing");
        error.code = "COMMERCE_LISTING_NOT_FOUND";
        throw error;
      }
      return { ...listing };
    },
    async mapListing(input) {
      Object.assign(listing, {
        productCardId: input.productCardId,
        productSkuId: input.productSkuId
      });
      return { ...listing };
    },
    async createMainImageDeployment(input) {
      const current = deployments.find((item) => item.effectiveTo === null);
      if (current) current.effectiveTo = input.effectiveFrom;
      const deployment = { ...input, effectiveTo: null };
      deployments.push(deployment);
      return deployment;
    }
  };
}

async function main() {
  const state = { current: fixtureDatabase() };
  const repository = createCommerceRepositoryFake();
  const readDatabase = async () => structuredClone(state.current);
  const updateDatabase = async (updater) => {
    state.current = structuredClone(await updater(structuredClone(state.current)));
    return structuredClone(state.current);
  };
  const admin = { id: "admin-1", role: "admin" };
  const operator = { id: "operator-1", role: "operator" };
  const designer = { id: "designer-1", role: "designer" };

  const catalogService = createCommerceCatalogService({
    commerceRepository: repository,
    readDatabase,
    updateDatabase,
    now: () => new Date("2026-08-19T08:00:00.000Z")
  });
  await assert.rejects(
    () => catalogService.mapListing({
      listingId: "listing-1",
      productCardId: "product-card-1",
      productSkuId: "product-sku-1",
      actor: designer
    }),
    (error) => error.code === "COMMERCE_WRITE_FORBIDDEN"
  );
  await assert.rejects(
    () => catalogService.mapListing({
      listingId: "listing-1",
      productCardId: "product-card-1",
      productSkuId: "product-sku-2",
      actor: admin
    }),
    (error) => error.code === "PRODUCT_SKU_MISMATCH"
  );
  const mapped = await catalogService.mapListing({
    listingId: "listing-1",
    productCardId: "product-card-1",
    productSkuId: "product-sku-1",
    actor: admin
  });
  assert.equal(mapped.productCardId, "product-card-1");

  const deploymentService = createMainImageDeploymentService({
    commerceRepository: repository,
    readDatabase,
    updateDatabase,
    now: () => new Date("2026-08-19T08:00:00.000Z"),
    idGenerator: () => `deployment-${repository.deployments.length + 1}`
  });
  await assert.rejects(
    () => deploymentService.deployMainImage({
      listingId: "listing-1",
      sourceType: "frame_generated",
      generatedVersionId: "version-not-selected",
      effectiveFrom: "2026-08-18T01:00:00.000Z",
      confirmedLive: true,
      actor: operator
    }),
    (error) => error.code === "IMAGE_NOT_ADOPTED"
  );
  await assert.rejects(
    () => deploymentService.deployMainImage({
      listingId: "listing-1",
      sourceType: "user_upload",
      productImageId: "product-image-active",
      effectiveFrom: "2026-08-18T01:00:00.000Z",
      confirmedLive: false,
      actor: operator
    }),
    (error) => error.code === "MAIN_IMAGE_NOT_CONFIRMED"
  );
  await assert.rejects(
    () => deploymentService.deployMainImage({
      listingId: "listing-1",
      sourceType: "user_upload",
      productImageId: "product-image-other",
      effectiveFrom: "2026-08-18T01:00:00.000Z",
      confirmedLive: true,
      actor: operator
    }),
    (error) => error.code === "PRODUCT_IMAGE_MISMATCH"
  );

  const first = await deploymentService.deployMainImage({
    listingId: "listing-1",
    sourceType: "frame_generated",
    generatedVersionId: "version-adopted",
    effectiveFrom: "2026-08-18T01:00:00.000Z",
    confirmedLive: true,
    operatorNote: "confirmed in Temu",
    actor: operator
  });
  const second = await deploymentService.deployMainImage({
    listingId: "listing-1",
    sourceType: "user_upload",
    productImageId: "product-image-active",
    effectiveFrom: "2026-08-19T01:00:00.000Z",
    confirmedLive: true,
    actor: operator
  });
  assert.equal(first.sourceType, "frame_generated");
  assert.equal(second.sourceType, "user_upload");
  assert.equal(repository.deployments[0].effectiveTo, "2026-08-19T01:00:00.000Z");

  const dashboard = addTransitionMarkers({
    daily: [
      { sourceDate: "2026-08-18", unitSales: 12 },
      { sourceDate: "2026-08-19", unitSales: 15 }
    ],
    deployments: repository.deployments
  });
  assert.equal(dashboard.daily[0].mainImageChanged, true);
  assert.equal(dashboard.daily[1].mainImageChanged, true);
  assert.deepEqual(dashboard.transitionDays, ["2026-08-18", "2026-08-19"]);

  assert.equal(state.current.auditLogs.some((item) => item.action === "commerce_listing.mapped"), true);
  assert.equal(state.current.auditLogs.filter((item) => item.action === "main_image.deployed").length, 2);

  console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
