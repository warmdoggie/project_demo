const assert = require("node:assert/strict");
const fixture = require("../fixtures/lingxing-temu-public-openapi-v1.json");
const { createLingxingFixtureProvider } = require("../providers/lingxingFixtureProvider");
const {
  normalizeStore,
  normalizeTemuListing,
  normalizeSalesRows
} = require("../services/lingxingCommerceAdapter");

async function main() {
  assert.deepEqual(normalizeStore(fixture.stores.data[0]), {
    providerStoreId: "store-semi-1",
    platformCode: "10024",
    name: "Temu US 半托管测试店铺",
    region: "US",
    timezone: null,
    fulfillmentMode: "semi_managed",
    status: "active",
    sourceUpdatedAt: null
  });

  assert.deepEqual(normalizeTemuListing(fixture.temuProducts.data.list[0]), {
    providerStoreId: "store-semi-1",
    platformCode: "10024",
    platformSpu: "spu-1001",
    platformSkc: "skc-1001",
    merchantSku: "LIP-024-03",
    title: "雾感丝绒唇釉 Rose 03",
    sourceImageUrl: "https://example.invalid/temu/spu-1001.jpg",
    status: "active",
    supplyPrices: [{
      price: "77.00",
      currency: "CNY",
      effectiveFrom: "2026-08-01",
      effectiveTo: null
    }]
  });

  const rowsByResultType = Object.fromEntries(
    fixture.salesStats.map((payload) => [String(payload.result_type), payload.data.list])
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
  assert.equal(firstPage.data.total, fixture.temuProducts.data.list.length);
  assert.equal(provider.mode, "fixture");
  assert.equal(provider.isTestData, true);

  console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
