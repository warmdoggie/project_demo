(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingTrafficExtractor = api;
})(typeof globalThis === "object" ? globalThis : this, function buildExtractor() {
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

  function resolveLeafHeaders(headerRows) {
    const grid = [];
    for (let rowIndex = 0; rowIndex < (headerRows || []).length; rowIndex += 1) {
      grid[rowIndex] ||= [];
      let columnIndex = 0;
      for (const cell of headerRows[rowIndex] || []) {
        while (grid[rowIndex][columnIndex] !== undefined) columnIndex += 1;
        const rowSpan = Math.max(1, Number.parseInt(cell.rowSpan, 10) || 1);
        const colSpan = Math.max(1, Number.parseInt(cell.colSpan, 10) || 1);
        const text = String(cell.text || "").trim();
        for (let rowOffset = 0; rowOffset < rowSpan; rowOffset += 1) {
          grid[rowIndex + rowOffset] ||= [];
          for (let columnOffset = 0; columnOffset < colSpan; columnOffset += 1) {
            grid[rowIndex + rowOffset][columnIndex + columnOffset] = text;
          }
        }
        columnIndex += colSpan;
      }
    }
    return grid.at(-1) || [];
  }

  function compositeStoreRegion(record) {
    const raw = identity(read(record, ["店铺/区域", "店铺 / 区域"]));
    if (!raw) return null;
    const parts = raw.split(/\r?\n|\s+\/\s+|\s*\|\s*/).map(identity).filter(Boolean);
    if (parts.length < 2) return null;
    return { storeName: parts[0], siteCode: parts.at(-1) };
  }

  function normalizeRecord(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const composite = compositeStoreRegion(record);
    const directStoreId = identity(read(record, FIELD_ALIASES.providerStoreId));
    const normalized = {
      providerStoreId: directStoreId || (composite ? `page:${composite.storeName}` : ""),
      providerStoreName: identity(read(record, FIELD_ALIASES.providerStoreName)) || composite?.storeName || "",
      siteCode: identity(read(record, FIELD_ALIASES.siteCode)) || composite?.siteCode || "",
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

  return { extractTrafficRows, normalizeRecord, resolveLeafHeaders };
});
