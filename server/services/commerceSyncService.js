const crypto = require("node:crypto");
const { assertSalesWindow, initialBackfillWindow } = require("./commerceSyncWindow");

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function fatalProviderError(error) {
  return ["LINGXING_AUTH_FAILED", "LINGXING_CONFIGURATION_ERROR"].includes(error?.code);
}

function safeErrorRecord(error, attempt = 1) {
  return {
    errorClass: fatalProviderError(error) ? "authentication" : "upstream",
    errorCode: error?.code || "LINGXING_REQUEST_FAILED",
    safeSummary: error?.safeSummary || "Lingxing business request failed",
    retryable: error?.retryable === true,
    attempt,
    occurredAt: new Date().toISOString()
  };
}

function createCommerceSyncService({
  provider,
  adapter,
  repository,
  now = () => new Date(),
  idGenerator = () => crypto.randomUUID(),
  pageLength = 200
}) {
  if (!provider) throw new TypeError("A commerce provider is required");
  if (!adapter || !repository) throw new TypeError("Commerce adapter and repository are required");
  const safePageLength = Math.max(1, Math.min(200, Number(pageLength) || 200));

  async function beginRun({ scope, from, to, actorId, triggerType }) {
    const id = idGenerator();
    const run = await repository.createSyncRun({
      id,
      provider: "lingxing",
      providerMode: provider.mode || "unknown",
      triggerType,
      scope,
      requestedFrom: from || null,
      requestedTo: to || null,
      activeKey: `lingxing:${scope}:${from || "catalog"}:${to || "current"}`,
      startedBy: actorId || null
    });
    return { run, ownsRun: run.id === id };
  }

  async function allStores() {
    const rows = [];
    let offset = 0;
    while (true) {
      const response = await provider.listStores({
        offset,
        length: safePageLength,
        platform_code: [10024],
        is_sync: 1,
        status: 1
      });
      const page = Array.isArray(response?.data?.list) ? response.data.list : [];
      rows.push(...page);
      offset += page.length;
      const total = number(response?.data?.total);
      if (!page.length || offset >= total) break;
    }
    return rows;
  }

  async function allTemuProducts(storeIds) {
    const rows = [];
    let offset = 0;
    while (true) {
      const response = await provider.listTemuProducts({
        offset,
        length: Math.min(1000, safePageLength),
        storeIds,
        status: 2,
        searchField: "9"
      });
      const page = Array.isArray(response?.data?.list) ? response.data.list : [];
      rows.push(...page);
      offset += page.length;
      const total = number(response?.data?.count);
      if (!page.length || offset >= total) break;
    }
    return rows;
  }

  async function syncCatalog({ actorId = null, triggerType = "manual" } = {}) {
    const { run, ownsRun } = await beginRun({ scope: "catalog", actorId, triggerType });
    if (!ownsRun) return { ...run, skipped: true };
    try {
      const storeRows = await allStores();
      const stores = storeRows.map(adapter.normalizeStore);
      await repository.upsertStores(stores);
      const listingRows = await allTemuProducts(stores.map((store) => store.providerStoreId));
      const listings = listingRows.map(adapter.normalizeTemuListing);
      await repository.upsertListings(listings);
      const prices = listings.flatMap((listing) => listing.supplyPrices.map((price) => ({
        sourceProductId: listing.sourceProductId,
        providerStoreId: listing.providerStoreId,
        platformSpu: listing.platformSpu,
        ...price
      })));
      await repository.upsertSupplyPrices(prices, run.id);
      return repository.finishSyncRun(run.id, {
        status: "success",
        storeCount: stores.length,
        successCount: stores.length,
        failureCount: 0
      });
    } catch (error) {
      await repository.appendSyncError(run.id, safeErrorRecord(error));
      await repository.finishSyncRun(run.id, {
        status: "failed",
        storeCount: 0,
        successCount: 0,
        failureCount: 1
      });
      throw error;
    }
  }

  async function salesRowsForType({ storeId, from, to, resultType }) {
    const rows = [];
    let page = 1;
    while (true) {
      const response = await provider.listSalesStats({
        start_date: from,
        end_date: to,
        result_type: resultType,
        date_unit: "4",
        data_type: "5",
        page,
        length: safePageLength,
        sids: [storeId]
      });
      const chunk = Array.isArray(response?.data) ? response.data : [];
      rows.push(...chunk);
      const total = number(response?.total);
      if (!chunk.length || rows.length >= total) break;
      page += 1;
    }
    return rows;
  }

  async function syncSales({ from, to, actorId = null, triggerType = "manual" }) {
    const window = assertSalesWindow(from, to);
    const { run, ownsRun } = await beginRun({
      scope: "sales",
      from: window.from,
      to: window.to,
      actorId,
      triggerType
    });
    if (!ownsRun) return { ...run, skipped: true };

    const stores = await repository.listStores();
    let successCount = 0;
    let failureCount = 0;
    try {
      for (const store of stores) {
        const rowsByResultType = {};
        let storePartial = false;
        for (const resultType of ["1", "2", "3"]) {
          try {
            rowsByResultType[resultType] = await salesRowsForType({
              storeId: store.providerStoreId,
              from: window.from,
              to: window.to,
              resultType
            });
          } catch (error) {
            if (fatalProviderError(error)) throw error;
            storePartial = true;
            await repository.appendSyncError(run.id, {
              storeId: store.id,
              ...safeErrorRecord(error)
            });
          }
        }
        const normalized = adapter.normalizeSalesRows({ rowsByResultType });
        if (normalized.diagnostics.length) storePartial = true;
        await repository.upsertDailySnapshots(normalized.map((row) => ({
          ...row,
          sourceTimezone: null,
          salesMetricDefinition: "temu_spu_units",
          orderMetricDefinition: "temu_spu_paid_orders",
          sourceUpdatedAt: null
        })), run.id);
        if (storePartial) failureCount += 1;
        else successCount += 1;
      }
      const status = failureCount ? "partial" : "success";
      return repository.finishSyncRun(run.id, {
        status,
        storeCount: stores.length,
        successCount,
        failureCount
      });
    } catch (error) {
      await repository.appendSyncError(run.id, safeErrorRecord(error));
      await repository.finishSyncRun(run.id, {
        status: "failed",
        storeCount: stores.length,
        successCount,
        failureCount: Math.max(1, stores.length - successCount)
      });
      throw error;
    }
  }

  async function syncAll({ from, to, actorId = null, triggerType = "manual" } = {}) {
    const today = now().toISOString().slice(0, 10);
    const window = from && to ? { from, to } : initialBackfillWindow(today);
    const catalog = await syncCatalog({ actorId, triggerType });
    const sales = await syncSales({ ...window, actorId, triggerType });
    return { catalog, sales };
  }

  return { syncAll, syncCatalog, syncSales };
}

module.exports = {
  createCommerceSyncService
};
