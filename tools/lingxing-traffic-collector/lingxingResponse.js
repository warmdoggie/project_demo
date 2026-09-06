const FIELD_ALIASES = {
  providerStoreId: ["providerStoreId", "storeId", "shopId", "sellerId", "店铺ID"],
  providerStoreName: ["providerStoreName", "storeName", "shopName", "sellerName", "店铺名称", "店铺"],
  siteCode: ["siteCode", "countryCode", "site", "country", "站点", "国家"],
  platformSpu: ["platformSpu", "spuId", "spu", "parentProductId", "平台SPU"],
  productTitle: ["productTitle", "productName", "goodsName", "title", "商品名称", "商品标题", "品名/SKU"],
  sourceDate: ["sourceDate", "statDate", "dataDate", "date", "日期", "统计日期", "统计时间"],
  impressions: ["impressions", "goodsImpressionCnt", "productImpressions", "商品曝光量", "曝光量"],
  clicks: ["clicks", "goodsClickCnt", "productClicks", "商品点击量", "点击量"],
  visitors: ["visitors", "goodsVisitorCnt", "productVisitors", "商品访客数"],
  pageViews: ["pageViews", "goodsViewCnt", "productPageViews", "商品浏览量"],
  addToCartUsers: ["addToCartUsers", "goodsCartUserCnt", "cartUserCnt", "商品加购人数", "加购人数"],
  favoriteUsers: ["favoriteUsers", "goodsFavoriteUserCnt", "favoriteUserCnt", "商品收藏人数"],
  paidOrders: ["paidOrders", "payOrderCnt", "paidOrderCnt", "支付订单数", "支付单量"],
  paidUnits: ["paidUnits", "payPieceCnt", "paidPieceCnt", "支付件数"],
  allPaidBuyers: ["allPaidBuyers", "payBuyerCnt", "paidBuyerCnt", "全部支付买家数"],
  detailPaidBuyers: ["detailPaidBuyers", "detailPayBuyerCnt", "goodsDetailPayBuyerCnt", "商详支付买家数"],
  activityPrice: ["activityPrice", "activity_price", "promotionPrice", "promotion_price", "salePrice", "sale_price", "活动价"],
  declaredPrice: ["declaredPrice", "declared_price", "declare_price", "declarationPrice", "declaration_price", "supply_price", "申报价"],
  supplyPrice: ["supplyPrice", "supply_price_amount", "供货价"],
  priceCurrency: ["priceCurrency", "currencyCode", "currency_code", "currency", "币种"]
};

const LINGXING_DETAIL_ALIASES = {
  sourceDate: ["date_time"],
  impressions: ["exposure_count"],
  clicks: ["click_count"],
  visitors: ["product_visitor_count"],
  pageViews: ["product_view_count"],
  addToCartUsers: ["add_cart_count"],
  favoriteUsers: ["favorite_count"],
  paidOrders: ["pay_order_count"],
  paidUnits: ["pay_item_count"],
  allPaidBuyers: ["all_pay_buyer_count"],
  detailPaidBuyers: ["detail_pay_buyer_count"]
};
for (const [field, aliases] of Object.entries(LINGXING_DETAIL_ALIASES)) {
  FIELD_ALIASES[field].unshift(...aliases);
}

function compactKey(value) {
  return String(value).replace(/[\s_\-./()[\]（）]/g, "").toLowerCase();
}

function read(record, aliases) {
  const keys = new Map(Object.keys(record).map((key) => [compactKey(key), key]));
  for (const alias of aliases) {
    const key = keys.get(compactKey(alias));
    if (key !== undefined) return record[key];
  }
  return undefined;
}

function readExact(record, aliases) {
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(record, alias)) return record[alias];
  }
  return undefined;
}

function identity(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function date(value) {
  const match = String(value || "").trim().match(/^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
}

function count(value) {
  if (value === undefined || value === null || value === "" || value === "-") return null;
  const normalized = String(value).replace(/,/g, "").trim();
  if (!/^\d+$/.test(normalized)) return null;
  const result = Number(normalized);
  return Number.isSafeInteger(result) ? result : null;
}

function price(value) {
  if (Array.isArray(value)) return price(value[0]?.price);
  if (value && typeof value === "object") return price(value.price);
  if (value === undefined || value === null || value === "" || value === "-") return null;
  const normalized = String(value).replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(normalized) || !Number.isFinite(Number(normalized))) return null;
  return normalized;
}

function extractPriceFields(record) {
  return {
    activityPrice: price(readExact(record, FIELD_ALIASES.activityPrice)),
    declaredPrice: price(readExact(record, FIELD_ALIASES.declaredPrice)),
    supplyPrice: price(readExact(record, FIELD_ALIASES.supplyPrice)),
    priceCurrency: identity(read(record, FIELD_ALIASES.priceCurrency))
  };
}

function normalizeRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const normalized = {
    providerStoreId: identity(read(record, FIELD_ALIASES.providerStoreId)),
    providerStoreName: identity(read(record, FIELD_ALIASES.providerStoreName)),
    siteCode: identity(read(record, FIELD_ALIASES.siteCode)),
    platformSpu: identity(read(record, FIELD_ALIASES.platformSpu)),
    productTitle: identity(read(record, FIELD_ALIASES.productTitle)),
    sourceDate: date(read(record, FIELD_ALIASES.sourceDate))
  };
  if (!normalized.providerStoreId || !normalized.siteCode || !normalized.platformSpu || !normalized.sourceDate) {
    return null;
  }
  for (const field of [
    "impressions", "clicks", "visitors", "pageViews", "addToCartUsers",
    "favoriteUsers", "paidOrders", "paidUnits", "allPaidBuyers", "detailPaidBuyers"
  ]) {
    normalized[field] = count(read(record, FIELD_ALIASES[field]));
  }
  Object.assign(normalized, extractPriceFields(record));
  if (normalized.impressions === null && normalized.clicks === null && normalized.visitors === null) return null;
  return normalized;
}

function extractTrafficRows(payload) {
  const output = new Map();
  const seen = new Set();
  function visit(value) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (!Array.isArray(value)) {
      const row = normalizeRecord(value);
      if (row) {
        output.set(`${row.providerStoreId}\u0000${row.siteCode}\u0000${row.platformSpu}\u0000${row.sourceDate}`, row);
        return;
      }
    }
    for (const child of Array.isArray(value) ? value : Object.values(value)) visit(child);
  }
  visit(payload);
  return [...output.values()];
}

function isEligibleJsonResponse(value, contentType) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:" || url.hostname !== "gw.lingxingerp.com") return false;
    const normalized = String(contentType || "").toLowerCase();
    return !normalized
      || normalized.includes("json")
      || normalized.includes("text/plain")
      || normalized.includes("application/octet-stream");
  } catch {
    return false;
  }
}

function safeReportUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.origin !== "https://erp.lingxing.com") return null;
    if (!/^\/erp\/(?:mmulti\/TemuProductAnalysis|temu\/product-analysis)\/?$/i.test(url.pathname)) return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

module.exports = { extractPriceFields, extractTrafficRows, isEligibleJsonResponse, safeReportUrl };
