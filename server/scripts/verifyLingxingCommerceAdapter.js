const assert = require("node:assert/strict");
const fixture = require("../fixtures/lingxing-temu-public-openapi-v1.json");
const { createLingxingFixtureProvider } = require("../providers/lingxingFixtureProvider");
const {
  normalizeStore,
  normalizeTemuListing,
  normalizeSalesRows
} = require("../services/lingxingCommerceAdapter");

async function main() {
  assert.deepEqual(normalizeStore({
    store_id: "store-semi-1",
    sid: "",
    store_name: "Temu US 半托管测试店铺",
    platform_code: "10024",
    platform_name: "Temu半托管",
    currency: "USD",
    is_sync: 1,
    status: 1
  }), {
    providerStoreId: "store-semi-1",
    platformCode: "10024",
    name: "Temu US 半托管测试店铺",
    region: null,
    timezone: null,
    fulfillmentMode: "semi_managed",
    status: "active",
    sourceUpdatedAt: null
  });

  assert.deepEqual(normalizeTemuListing({
    id: "temu-row-1001",
    storeId: "store-semi-1",
    platformCode: "10024",
    spuId: "spu-1001",
    skcId: "skc-id-1001",
    skc: "skc-1001",
    msku: "LIP-MSKU-03",
    sku: "LIP-024-03",
    title: "雾感丝绒唇釉 Rose 03",
    imgUrl: "https://example.invalid/temu/spu-1001.jpg",
    status: 2,
    supplyPriceList: [{ price: 77, currency: "¥", beginStr: "2026-08-01", endStr: null }]
  }), {
    sourceProductId: "temu-row-1001",
    providerStoreId: "store-semi-1",
    platformCode: "10024",
    platformSpu: "spu-1001",
    platformSkcId: "skc-id-1001",
    platformSkc: "skc-1001",
    merchantSku: "LIP-MSKU-03",
    sellerSku: "LIP-024-03",
    title: "雾感丝绒唇釉 Rose 03",
    sourceImageUrl: "https://example.invalid/temu/spu-1001.jpg",
    status: "active",
    supplyPrices: [{
      price: "77",
      currency: "¥",
      effectiveFrom: "2026-08-01",
      effectiveTo: null
    }]
  });

  const rowsByResultType = Object.fromEntries(
    Object.entries(fixture.salesStatsByResultType).map(([resultType, payload]) => [resultType, payload.data])
  );
  const normalized = normalizeSalesRows({ rowsByResultType });
  assert.deepEqual(normalized.find((row) => row.sourceDate === "2026-08-18"), {
    providerStoreId: "store-semi-1",
    siteCode: "US",
    platformSpu: "spu-1001",
    sourceDate: "2026-08-18",
    unitSales: 12,
    orderCount: 10,
    salesAmount: "155.88",
    currency: "USD"
  });
  assert.deepEqual(
    normalized.map((row) => row.sourceDate),
    ["2026-08-17", "2026-08-18"],
    "date_collect JSON must be parsed and sorted deterministically"
  );
  assert.equal(normalized[0].unitSales, 8, "duplicate sales rows must merge by summing the same metric");

  const partial = normalizeSalesRows({
    rowsByResultType: {
      1: rowsByResultType[1],
      3: rowsByResultType[3]
    }
  });
  assert.equal(partial[0].orderCount, null, "missing order metrics must remain unknown, not zero");
  assert.deepEqual(partial.diagnostics, [{
    status: "partial",
    code: "MISSING_RESULT_TYPE",
    resultType: "2",
    metric: "orderCount"
  }]);

  assert.throws(
    () => normalizeTemuListing({ spuId: "spu-without-store" }),
    (error) => error.code === "LINGXING_INVALID_LISTING_IDENTITY",
    "listing identity must require a provider store and SPU"
  );

  const provider = createLingxingFixtureProvider();
  const firstPage = await provider.listTemuProducts({ offset: 0, length: 1 });
  assert.equal(firstPage.data.list.length, 1);
  assert.equal(firstPage.data.count, fixture.temuProducts.data.list.length);
  const storePage = await provider.listStores({ offset: 0, length: 1 });
  assert.equal(storePage.data.list[0].store_id, "store-semi-1");
  const salesPage = await provider.listSalesStats({ result_type: "1", page: 1, length: 1 });
  assert.equal(Array.isArray(salesPage.data), true);
  assert.equal(salesPage.data.length, 1);
  assert.equal(provider.mode, "fixture");
  assert.equal(provider.isTestData, true);

  console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
