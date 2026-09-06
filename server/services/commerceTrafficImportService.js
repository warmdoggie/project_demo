const METRIC_FIELDS = [
  "impressions",
  "clicks",
  "visitors",
  "pageViews",
  "addToCartUsers",
  "favoriteUsers",
  "paidOrders",
  "paidUnits",
  "allPaidBuyers",
  "detailPaidBuyers"
];

function validationError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.status = 400;
  return error;
}

function requiredText(value, field) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw validationError("TRAFFIC_IMPORT_INVALID_ROW", `${field} is required`);
  return normalized;
}

function nullableCount(value, field) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw validationError("TRAFFIC_IMPORT_INVALID_METRIC", `${field} must be a non-negative integer or null`);
  }
  return number;
}

function nullablePrice(value, field) {
  if (value === null || value === undefined || value === "") return null;
  const normalized = String(value).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(normalized) || !Number.isFinite(Number(normalized))) {
    throw validationError("TRAFFIC_IMPORT_INVALID_METRIC", `${field} must be a non-negative decimal or null`);
  }
  return normalized;
}

function ratio(numerator, denominator) {
  if (numerator === null || denominator === null || denominator === 0) return null;
  return numerator / denominator;
}

function normalizeSourcePageUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw validationError("TRAFFIC_IMPORT_SOURCE_NOT_ALLOWED", "sourcePageUrl must be a Lingxing HTTPS URL");
  }
  if (url.protocol !== "https:" || (url.hostname !== "lingxing.com" && !url.hostname.endsWith(".lingxing.com"))) {
    throw validationError("TRAFFIC_IMPORT_SOURCE_NOT_ALLOWED", "sourcePageUrl must be a Lingxing HTTPS URL");
  }
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function normalizeDate(value, field) {
  const text = requiredText(value, field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00.000Z`))) {
    throw validationError("TRAFFIC_IMPORT_INVALID_ROW", `${field} must be YYYY-MM-DD`);
  }
  return text;
}

function normalizeTrafficImport(input) {
  if (!Array.isArray(input?.rows) || input.rows.length < 1 || input.rows.length > 5000) {
    throw validationError("TRAFFIC_IMPORT_INVALID_BATCH", "rows must contain between 1 and 5000 records");
  }
  const capturedAt = new Date(input.capturedAt);
  if (Number.isNaN(capturedAt.getTime())) {
    throw validationError("TRAFFIC_IMPORT_INVALID_BATCH", "capturedAt must be a valid timestamp");
  }
  const rows = input.rows.map((inputRow) => {
    const row = {
      providerStoreId: requiredText(inputRow?.providerStoreId, "providerStoreId"),
      providerStoreName: typeof inputRow?.providerStoreName === "string" ? inputRow.providerStoreName.trim() : "",
      siteCode: requiredText(inputRow?.siteCode, "siteCode"),
      platformSpu: requiredText(inputRow?.platformSpu, "platformSpu"),
      productTitle: typeof inputRow?.productTitle === "string" ? inputRow.productTitle.trim() : "",
      sourceDate: normalizeDate(inputRow?.sourceDate, "sourceDate")
    };
    for (const field of METRIC_FIELDS) row[field] = nullableCount(inputRow?.[field], field);
    row.activityPrice = nullablePrice(inputRow?.activityPrice, "activityPrice");
    row.declaredPrice = nullablePrice(inputRow?.declaredPrice, "declaredPrice");
    row.supplyPrice = nullablePrice(inputRow?.supplyPrice, "supplyPrice");
    row.priceCurrency = typeof inputRow?.priceCurrency === "string" ? inputRow.priceCurrency.trim() : "";
    return {
      ...row,
      clickThroughRate: ratio(row.clicks, row.impressions),
      addToCartRate: ratio(row.addToCartUsers, row.visitors),
      visitorConversionRate: ratio(row.allPaidBuyers, row.visitors),
      detailConversionRate: ratio(row.detailPaidBuyers, row.visitors),
      clickOrderConversionRate: ratio(row.paidOrders, row.clicks),
      exposureOrderConversionRate: ratio(row.paidOrders, row.impressions)
    };
  });
  return {
    sourcePageUrl: normalizeSourcePageUrl(input.sourcePageUrl),
    capturedAt: capturedAt.toISOString(),
    rows
  };
}

function createCommerceTrafficImportService({ repository }) {
  if (!repository || typeof repository.importTrafficBatch !== "function") {
    throw new TypeError("A commerce traffic repository is required");
  }
  return {
    async importBatch({ input, actorId }) {
      const normalized = normalizeTrafficImport(input);
      return repository.importTrafficBatch({ ...normalized, actorId });
    }
  };
}

module.exports = {
  METRIC_FIELDS,
  createCommerceTrafficImportService,
  normalizeTrafficImport
};
