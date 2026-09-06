const assert = require("node:assert/strict");
const {
  normalizeTrafficImport,
  createCommerceTrafficImportService
} = require("../services/commerceTrafficImportService");

async function main() {
  const normalized = normalizeTrafficImport({
    sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: [{
      providerStoreId: "store-semi-1",
      siteCode: "US",
      platformSpu: "spu-1001",
      sourceDate: "2026-08-19",
      impressions: 1000,
      clicks: 125,
      visitors: 100,
      addToCartUsers: 20,
      paidOrders: 8,
      paidUnits: null,
      allPaidBuyers: 10,
      detailPaidBuyers: 6,
      activityPrice: "19.99",
      declaredPrice: "22.50",
      supplyPrice: "12.30",
      priceCurrency: "USD"
    }]
  });

  assert.equal(normalized.rows[0].clickThroughRate, 0.125);
  assert.equal(normalized.rows[0].addToCartRate, 0.2);
  assert.equal(normalized.rows[0].visitorConversionRate, 0.1);
  assert.equal(normalized.rows[0].detailConversionRate, 0.06);
  assert.equal(normalized.rows[0].clickOrderConversionRate, 0.064);
  assert.equal(normalized.rows[0].exposureOrderConversionRate, 0.008);
  assert.equal(normalized.rows[0].activityPrice, "19.99");
  assert.equal(normalized.rows[0].declaredPrice, "22.50");
  assert.equal(normalized.rows[0].supplyPrice, "12.30");
  assert.equal(normalized.rows[0].priceCurrency, "USD");
  assert.equal(normalized.rows[0].paidUnits, null, "missing metrics must remain null");

  const zeroDenominators = normalizeTrafficImport({
    sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: [{
      providerStoreId: "store-semi-1",
      siteCode: "US",
      platformSpu: "spu-1002",
      sourceDate: "2026-08-19",
      impressions: 0,
      clicks: 0,
      visitors: 0,
      addToCartUsers: 0,
      paidOrders: null,
      paidUnits: null,
      allPaidBuyers: 0,
      detailPaidBuyers: 0
    }]
  });
  assert.equal(zeroDenominators.rows[0].clickThroughRate, null);
  assert.equal(zeroDenominators.rows[0].addToCartRate, null);
  assert.equal(zeroDenominators.rows[0].visitorConversionRate, null);
  assert.equal(zeroDenominators.rows[0].detailConversionRate, null);
  assert.equal(zeroDenominators.rows[0].clickOrderConversionRate, null);
  assert.equal(zeroDenominators.rows[0].exposureOrderConversionRate, null);

  assert.throws(() => normalizeTrafficImport({
    sourcePageUrl: "https://evil.example/capture",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: normalized.rows
  }), (error) => error.code === "TRAFFIC_IMPORT_SOURCE_NOT_ALLOWED");

  assert.throws(() => normalizeTrafficImport({
    sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: [{ ...normalized.rows[0], impressions: -1 }]
  }), (error) => error.code === "TRAFFIC_IMPORT_INVALID_METRIC");

  assert.throws(() => normalizeTrafficImport({
    sourcePageUrl: "https://erp.lingxing.com/erp/temu/product-analysis",
    capturedAt: "2026-08-20T10:00:00.000Z",
    rows: [{ ...normalized.rows[0], supplyPrice: "-0.01" }]
  }), (error) => error.code === "TRAFFIC_IMPORT_INVALID_METRIC");

  const calls = [];
  const service = createCommerceTrafficImportService({
    repository: {
      async importTrafficBatch(batch) {
        calls.push(batch);
        return { id: "traffic-batch-1", importedCount: batch.rows.length, unchangedCount: 0 };
      }
    }
  });
  const result = await service.importBatch({
    input: {
      sourcePageUrl: normalized.sourcePageUrl,
      capturedAt: normalized.capturedAt,
      rows: normalized.rows
    },
    actorId: "operator-1"
  });
  assert.equal(result.importedCount, 1);
  assert.equal(calls[0].actorId, "operator-1");
  assert.equal(calls[0].rows[0].platformSpu, "spu-1001");

  console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
