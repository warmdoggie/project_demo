(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingTrafficExtractor = api;
})(typeof globalThis === "object" ? globalThis : this, function buildExtractor() {
  const FIELD_ALIASES = {
    providerStoreId: ["providerStoreId", "storeId", "shopId", "sellerId", "店铺ID"],
    siteCode: ["siteCode", "countryCode", "site", "country", "站点", "国家"],
    platformSpu: ["platformSpu", "spuId", "spu", "parentProductId", "平台SPU"],
    sourceDate: ["sourceDate", "statDate", "dataDate", "date", "日期", "统计日期"],
    impressions: ["impressions", "goodsImpressionCnt", "productImpressions", "商品曝光量", "曝光量"],
    clicks: ["clicks", "goodsClickCnt", "productClicks", "商品点击量", "点击量"],
    visitors: ["visitors", "goodsVisitorCnt", "productVisitors", "商品访客数"],
    pageViews: ["pageViews", "goodsViewCnt", "productPageViews", "商品浏览量"],
    addToCartUsers: ["addToCartUsers", "goodsCartUserCnt", "cartUserCnt", "商品加购人数", "加购人数"],
    favoriteUsers: ["favoriteUsers", "goodsFavoriteUserCnt", "favoriteUserCnt", "商品收藏人数"],
    paidOrders: ["paidOrders", "payOrderCnt", "paidOrderCnt", "支付订单数", "支付单量"],
    paidUnits: ["paidUnits", "payPieceCnt", "paidPieceCnt", "支付件数"],
    allPaidBuyers: ["allPaidBuyers", "payBuyerCnt", "paidBuyerCnt", "全部支付买家数"],
    detailPaidBuyers: ["detailPaidBuyers", "detailPayBuyerCnt", "goodsDetailPayBuyerCnt", "商详支付买家数"]
  };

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

  function identity(value) {
    if (value === undefined || value === null) return "";
    return String(value).trim();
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

  function normalizeRecord(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const normalized = {
      providerStoreId: identity(read(record, FIELD_ALIASES.providerStoreId)),
      siteCode: identity(read(record, FIELD_ALIASES.siteCode)),
      platformSpu: identity(read(record, FIELD_ALIASES.platformSpu)),
      sourceDate: date(read(record, FIELD_ALIASES.sourceDate))
    };
    if (!normalized.providerStoreId || !normalized.siteCode || !normalized.platformSpu || !normalized.sourceDate) {
      return null;
    }
    for (const field of Object.keys(FIELD_ALIASES).slice(4)) {
      normalized[field] = count(read(record, FIELD_ALIASES[field]));
    }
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

  return { extractTrafficRows, normalizeRecord };
});
