function text(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function optionalText(value) {
  return text(value) || null;
}

function one(value, fieldName) {
  if (!Array.isArray(value)) return value;
  if (value.length === 1) return value[0];
  if (value.length === 0) return null;
  throw adapterError("LINGXING_AMBIGUOUS_GROUP_IDENTITY", `${fieldName} contains multiple identities`);
}

function adapterError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizedStatus(value) {
  const status = text(value).toLowerCase();
  if (["active", "online", "1", "2"].includes(status)) return "active";
  if (["inactive", "offline", "0"].includes(status)) return "inactive";
  return status || "unknown";
}

function fulfillmentMode(platformCode) {
  if (text(platformCode) === "10024") return "semi_managed";
  return "unknown";
}

function normalizeStore(row = {}) {
  const providerStoreId = text(row.store_id);
  if (!providerStoreId) throw adapterError("LINGXING_INVALID_STORE_IDENTITY", "Lingxing store row is missing store_id");
  const platformCode = text(row.platform_code);
  return {
    providerStoreId,
    platformCode,
    name: text(row.store_name) || providerStoreId,
    region: null,
    timezone: null,
    fulfillmentMode: fulfillmentMode(platformCode),
    status: Number(row.status) === 1 && Number(row.is_sync) === 1 ? "active" : "inactive",
    sourceUpdatedAt: null
  };
}

function normalizeSupplyPrice(row = {}) {
  const price = text(row.price);
  const currency = text(row.currency);
  const effectiveFrom = text(row.beginStr);
  if (!price || !currency || !effectiveFrom) {
    throw adapterError("LINGXING_INVALID_SUPPLY_PRICE", "Temu supply price is missing price, currency, or start date");
  }
  return {
    price,
    currency,
    effectiveFrom,
    effectiveTo: optionalText(row.endStr)
  };
}

function normalizeTemuListing(row = {}) {
  const sourceProductId = text(row.id);
  const providerStoreId = text(row.storeId);
  const platformSpu = text(row.spuId);
  if (!sourceProductId || !providerStoreId || !platformSpu) {
    throw adapterError("LINGXING_INVALID_LISTING_IDENTITY", "Temu listing requires id, storeId, and spuId");
  }
  return {
    sourceProductId,
    providerStoreId,
    platformCode: text(row.platformCode),
    platformSpu,
    platformSkcId: optionalText(row.skcId),
    platformSkc: optionalText(row.skc),
    merchantSku: optionalText(row.msku),
    sellerSku: optionalText(row.sku),
    title: text(row.title) || platformSpu,
    sourceImageUrl: optionalText(row.imgUrl),
    status: normalizedStatus(row.status),
    supplyPrices: Array.isArray(row.supplyPriceList)
      ? row.supplyPriceList.map(normalizeSupplyPrice)
      : []
  };
}

function parseDateCollect(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (cause) {
    throw adapterError("LINGXING_INVALID_DATE_COLLECT", "Sales date_collect is not valid JSON");
  }
}

function decimalParts(value) {
  const raw = text(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) {
    throw adapterError("LINGXING_INVALID_METRIC", "Sales metric is not numeric");
  }
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;
  const [whole, fraction = ""] = unsigned.split(".");
  const units = BigInt(`${negative ? "-" : ""}${whole}${fraction}`);
  return { units, scale: fraction.length };
}

function addDecimal(left, right) {
  if (left === null) return text(right);
  const a = decimalParts(left);
  const b = decimalParts(right);
  const scale = Math.max(a.scale, b.scale);
  const total = a.units * (10n ** BigInt(scale - a.scale)) + b.units * (10n ** BigInt(scale - b.scale));
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  if (scale === 0) return `${negative ? "-" : ""}${digits}`;
  return `${negative ? "-" : ""}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

const RESULT_TYPES = {
  "1": { metric: "unitSales", kind: "integer" },
  "2": { metric: "orderCount", kind: "integer" },
  "3": { metric: "salesAmount", kind: "decimal" }
};

function normalizeSalesRows({ rowsByResultType = {} } = {}) {
  const merged = new Map();
  const diagnostics = [];

  for (const [resultType, definition] of Object.entries(RESULT_TYPES)) {
    const rows = rowsByResultType[resultType];
    if (!Array.isArray(rows)) {
      diagnostics.push({
        status: "partial",
        code: "MISSING_RESULT_TYPE",
        resultType,
        metric: definition.metric
      });
      continue;
    }
    for (const row of rows) {
      const providerStoreId = text(one(row.sid, "sid"));
      const siteCode = text(one(row.site_code, "site_code"));
      const platformSpu = text(one(row.spu, "spu"));
      if (!providerStoreId || !siteCode || !platformSpu) {
        throw adapterError("LINGXING_INVALID_SALES_IDENTITY", "Sales row requires sid, site_code, and spu");
      }
      for (const [sourceDate, rawMetric] of Object.entries(parseDateCollect(row.date_collect))) {
        const key = [providerStoreId, siteCode, platformSpu, sourceDate].join("\u0000");
        const current = merged.get(key) || {
          providerStoreId,
          siteCode,
          platformSpu,
          sourceDate,
          unitSales: null,
          orderCount: null,
          salesAmount: null,
          currency: optionalText(row.currency_code)
        };
        if (!current.currency) current.currency = optionalText(row.currency_code);
        if (definition.kind === "integer") {
          const number = Number(rawMetric);
          if (!Number.isSafeInteger(number)) {
            throw adapterError("LINGXING_INVALID_METRIC", `${definition.metric} must be an integer`);
          }
          current[definition.metric] = (current[definition.metric] || 0) + number;
        } else {
          current[definition.metric] = addDecimal(current[definition.metric], rawMetric);
        }
        merged.set(key, current);
      }
    }
  }

  const result = Array.from(merged.values()).sort((left, right) => {
    const leftKey = [left.providerStoreId, left.siteCode, left.platformSpu, left.sourceDate].join("\u0000");
    const rightKey = [right.providerStoreId, right.siteCode, right.platformSpu, right.sourceDate].join("\u0000");
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  Object.defineProperty(result, "diagnostics", { value: diagnostics, enumerable: false });
  return result;
}

module.exports = {
  fulfillmentMode,
  normalizeStore,
  normalizeTemuListing,
  normalizeSalesRows
};
