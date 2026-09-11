const { extractPriceFields, extractTrafficRows } = require("./lingxingResponse");
const { DEFAULT_MAX_PAGES, collectPages } = require("./lingxingPagination");

const MINIMUM_DETAIL_INTERVAL_MS = 4000;
const DETAIL_PAGE_SIZE = 200;
const DEFAULT_MAX_DETAIL_TARGETS = 200;

function text(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function listRecords(payload) {
  return payload?.code === 1 && Array.isArray(payload?.data?.data)
    ? payload.data.data
    : [];
}

function selectDetailRows(payload) {
  if (payload?.code !== 1 || !Array.isArray(payload?.data?.data)) {
    const error = new Error("Lingxing detail request did not return a usable result");
    error.code = "LINGXING_DETAIL_REQUEST_FAILED";
    throw error;
  }
  return payload.data.data;
}

function collectDetailTargets({ pages = [], listRequest = {}, maxTargets = DEFAULT_MAX_DETAIL_TARGETS } = {}) {
  const targets = new Map();
  let recordCount = 0;
  for (const payload of pages) {
    for (const record of listRecords(payload)) {
      recordCount += 1;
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
  }
  if (targets.size > maxTargets) {
    const error = new Error(`Lingxing main list contains ${targets.size} products, above the ${maxTargets} detail limit`);
    error.code = "LINGXING_TARGET_LIMIT_EXCEEDED";
    throw error;
  }
  return { targets: [...targets.values()], recordCount };
}

function extractDetailTargets(payload, listRequest = {}, options = {}) {
  return collectDetailTargets({ pages: [payload], listRequest, ...options }).targets;
}

function buildDetailRequest(target, pageNum = 1, pageSize = DETAIL_PAGE_SIZE) {
  return {
    currency_code: target.currencyCode,
    spu_id: target.platformSpu,
    sids: [target.providerStoreId],
    date_unit: 1,
    start_date: target.startDate,
    end_date: target.endDate,
    page_num: Math.max(1, Number(pageNum) || 1),
    page_size: Math.max(1, Number(pageSize) || DETAIL_PAGE_SIZE),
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
  requestGate,
  maxPages = DEFAULT_MAX_PAGES,
  pageSize = DETAIL_PAGE_SIZE
}) {
  const rows = [];
  const gate = requestGate || createSerialRequestGate({ minimumIntervalMs, now, wait });
  for (const target of targets) {
    const collected = await collectPages({
      requestPage: (pageNum) => requestDetail(buildDetailRequest(target, pageNum, pageSize)),
      selectRows: selectDetailRows,
      pageSize,
      maxPages,
      requestGate: gate
    });
    for (const payload of collected.pages) {
      rows.push(...normalizeDetailResponse(payload, target));
    }
  }
  return rows;
}

module.exports = {
  DEFAULT_MAX_DETAIL_TARGETS,
  DETAIL_PAGE_SIZE,
  MINIMUM_DETAIL_INTERVAL_MS,
  buildDetailRequest,
  collectDetailTargets,
  collectDetailTrafficRows,
  createSerialRequestGate,
  extractDetailTargets,
  normalizeDetailResponse
};
