const { extractPriceFields, extractTrafficRows } = require("./lingxingResponse");

const MINIMUM_DETAIL_INTERVAL_MS = 4000;

function text(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function extractDetailTargets(payload, listRequest = {}) {
  const records = payload?.code === 1 && Array.isArray(payload?.data?.data)
    ? payload.data.data
    : [];
  const targets = new Map();
  for (const record of records.slice(0, 20)) {
    const prices = extractPriceFields(record);
    const target = {
      providerStoreId: text(record?.sid),
      providerStoreName: text(record?.store_name),
      siteCode: text(record?.area || record?.site),
      platformSpu: text(record?.spu_id),
      productTitle: text(record?.platform_product_name),
      currencyCode: text(record?.currency_code),
      ...prices,
      priceCurrency: prices.priceCurrency || text(record?.currency_code),
      startDate: text(listRequest.start_date),
      endDate: text(listRequest.end_date),
      summaryField: Number(listRequest.summary_field) || 1
    };
    if (!target.providerStoreId || !target.platformSpu || !target.siteCode
      || !target.startDate || !target.endDate) continue;
    targets.set(`${target.providerStoreId}\u0000${target.platformSpu}`, target);
  }
  return [...targets.values()];
}

function buildDetailRequest(target) {
  return {
    currency_code: target.currencyCode,
    spu_id: target.platformSpu,
    sids: [target.providerStoreId],
    date_unit: 1,
    start_date: target.startDate,
    end_date: target.endDate,
    page_num: 1,
    page_size: 200,
    summary_field: target.summaryField
  };
}

function normalizeDetailResponse(payload, target) {
  if (payload?.code !== 1 || !Array.isArray(payload?.data?.data)) {
    const error = new Error("Lingxing detail request did not return a usable result");
    error.code = "LINGXING_DETAIL_REQUEST_FAILED";
    throw error;
  }
  return extractTrafficRows(payload.data.data.map((record) => {
    const prices = extractPriceFields(record);
    return {
      ...record,
      providerStoreId: target.providerStoreId,
      providerStoreName: target.providerStoreName,
      siteCode: target.siteCode,
      platformSpu: target.platformSpu,
      productTitle: target.productTitle,
      activityPrice: prices.activityPrice ?? target.activityPrice,
      declaredPrice: prices.declaredPrice ?? target.declaredPrice,
      supplyPrice: prices.supplyPrice ?? target.supplyPrice,
      priceCurrency: prices.priceCurrency || target.priceCurrency
    };
  }));
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createSerialRequestGate({
  minimumIntervalMs = MINIMUM_DETAIL_INTERVAL_MS,
  now = Date.now,
  wait = delay
} = {}) {
  const enforcedIntervalMs = Math.max(MINIMUM_DETAIL_INTERVAL_MS, Number(minimumIntervalMs) || 0);
  let previousRequestStartedAt = null;
  return {
    async run(operation) {
      if (previousRequestStartedAt !== null) {
        const remaining = enforcedIntervalMs - (now() - previousRequestStartedAt);
        if (remaining > 0) await wait(remaining);
      }
      previousRequestStartedAt = now();
      return operation();
    }
  };
}

async function collectDetailTrafficRows({
  targets,
  requestDetail,
  minimumIntervalMs = MINIMUM_DETAIL_INTERVAL_MS,
  now = Date.now,
  wait = delay,
  requestGate
}) {
  const rows = [];
  const gate = requestGate || createSerialRequestGate({ minimumIntervalMs, now, wait });
  for (const target of targets) {
    const payload = await gate.run(() => requestDetail(buildDetailRequest(target)));
    rows.push(...normalizeDetailResponse(payload, target));
  }
  return rows;
}

module.exports = {
  MINIMUM_DETAIL_INTERVAL_MS,
  buildDetailRequest,
  collectDetailTrafficRows,
  createSerialRequestGate,
  extractDetailTargets,
  normalizeDetailResponse
};
