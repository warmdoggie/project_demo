const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  buildTrafficTrendRows,
  buildProductPerformanceRows,
  calculateTrafficSummary,
  filterProductPerformanceRows,
  indexSpuSubscriptions,
  normalizeSpuInput,
  productPerformanceCellValues,
  productPerformancePath,
  resolveSpuVisibility,
  selectLatestProductPrices,
  shortProductTitle,
  subscriptionLabel,
  trafficRefreshRequestOptions
} = require("../../commerceDashboard");

const trendRows = buildTrafficTrendRows([
  { sourceDate: "2026-08-20", siteCode: "US", impressions: 10, clicks: 1, visitors: 5, addToCartUsers: 1, allPaidBuyers: 1 },
  { sourceDate: "2026-08-27", siteCode: "US", impressions: 100, clicks: 8, visitors: 40, addToCartUsers: 4, allPaidBuyers: 2 },
  { sourceDate: "2026-08-27", siteCode: "CA", impressions: 999, clicks: 999, visitors: 999, addToCartUsers: 999, allPaidBuyers: 999 },
  {
    sourceDate: "2026-09-01", siteCode: "US", impressions: 200, clicks: 20,
    visitors: 50, addToCartUsers: 10, paidOrders: 5, paidUnits: 7,
    allPaidBuyers: 5, detailPaidBuyers: 4
  }
], { siteCode: "US", days: 7, endDate: "2026-09-01" });
assert.deepEqual(trendRows.map((row) => row.sourceDate), ["2026-08-27", "2026-09-01"],
  "seven-day trends must exclude older and other-site data");
assert.deepEqual(trendRows[1], {
  sourceDate: "2026-09-01",
  impressions: 200,
  clickThroughRate: 0.1,
  visitors: 50,
  addToCartRate: 0.2,
  visitorConversionRate: 0.1,
  paidUnits: 7,
  clickOrderConversionRate: 0.25,
  exposureOrderConversionRate: 0.025,
  detailConversionRate: 0.08
});

assert.deepEqual(selectLatestProductPrices([
  { sourceDate: "2026-08-31", siteCode: "US", activityPrice: "19.99", declaredPrice: "22.50", supplyPrice: null, priceCurrency: "USD" },
  { sourceDate: "2026-09-01", siteCode: "CA", activityPrice: "99.99", declaredPrice: "99.99", supplyPrice: "99.99", priceCurrency: "CAD" },
  { sourceDate: "2026-09-01", siteCode: "US", activityPrice: "18.99", declaredPrice: null, supplyPrice: null, priceCurrency: "USD" }
], "US", [
  { price: "12.30", currency: "USD", effectiveFrom: "2026-08-01" },
  { price: "11.80", currency: "USD", effectiveFrom: "2026-09-01" }
]), {
  activityPrice: "18.99",
  declaredPrice: "22.50",
  supplyPrice: "11.80",
  priceCurrency: "USD",
  supplyPriceCurrency: "USD"
}, "title prices must use the selected site and latest non-null value for each price type");

assert.equal(shortProductTitle("一二三四五六七八九十十一"), "一二三四五六七八九十…",
  "long product names must be recognizable without dominating the main table");
assert.equal(shortProductTitle("短商品名"), "短商品名");

assert.deepEqual(normalizeSpuInput(" SPU-1\nSPU-2, SPU-1 "), ["SPU-1", "SPU-2"],
  "the import box must support newline/comma-separated SPUs without duplicates");
const historicalProducts = [{ platformSpu: "SPU-1" }, { platformSpu: "SPU-2" }, { platformSpu: "SPU-3" }];
assert.deepEqual(filterProductPerformanceRows(historicalProducts, {
  savedSpus: ["SPU-2", "SPU-1"],
  draftInput: ""
}), [
  { platformSpu: "SPU-1" },
  { platformSpu: "SPU-2" }
], "clearing the import draft must not hide persisted SPUs");
assert.deepEqual(filterProductPerformanceRows(historicalProducts, {
  savedSpus: [],
  draftInput: "SPU-1"
}), [], "a draft SPU must not appear before it is imported");

assert.equal(resolveSpuVisibility(true), "shared",
  "a checked share switch must import team-wide");
assert.equal(resolveSpuVisibility(undefined), "shared",
  "a missing share switch must fall back to team-wide, never to silent isolation");
assert.equal(resolveSpuVisibility(false), "private",
  "unchecking the switch must keep the import visible only to its owner");

const subscriptions = indexSpuSubscriptions([
  { platformSpu: "SPU-1", visibility: "shared", isMine: true },
  { platformSpu: "SPU-2", visibility: "shared", isMine: false },
  { platformSpu: "SPU-3", visibility: "private", isMine: true }
]);
assert.deepEqual([...subscriptions.keys()], ["SPU-1", "SPU-2", "SPU-3"],
  "every subscription must reach the product table filter");
assert.equal(subscriptionLabel(subscriptions.get("SPU-1")).text, "共享中");
assert.equal(subscriptionLabel(subscriptions.get("SPU-2")).text, "他人共享");
assert.equal(subscriptionLabel(subscriptions.get("SPU-3")), null,
  "an owner's private import needs no table badge");
assert.equal(subscriptionLabel(undefined), null,
  "an unknown subscription must not render a misleading badge");
assert.deepEqual(filterProductPerformanceRows(historicalProducts, {
  savedSpus: [...indexSpuSubscriptions([
    { platformSpu: "SPU-2", visibility: "shared", isMine: false }
  ]).keys()]
}), [{ platformSpu: "SPU-2" }],
  "an SPU imported and shared by another user must be visible to everyone");
assert.deepEqual(trafficRefreshRequestOptions({
  spusText: "SPU-1\nSPU-2",
  from: "2026-08-25",
  to: "2026-09-01"
}), {
  method: "POST",
  body: {
    platformSpus: ["SPU-1", "SPU-2"],
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  }
});
assert.equal(productPerformancePath("2026-08-25", "2026-09-01"),
  "/api/commerce/product-performance?from=2026-08-25&to=2026-09-01");
const [productRow] = buildProductPerformanceRows([{
  listingId: "listing-1",
  platformSpu: "SPU-1",
  title: "Product one",
  storeName: "Temu US",
  siteCode: "US",
  unitSales: 12,
  orderCount: 10,
  salesAmount: 125.5,
  currency: "USD",
  impressions: 1000,
  clicks: 80,
  visitors: 70,
  addToCartUsers: 7,
  allPaidBuyers: 5,
  lastCapturedAt: "2026-09-01T07:17:21.000Z"
}]);
assert.equal(productRow.clickThroughRate, 0.08);
assert.equal(productRow.addToCartRate, 0.1);
assert.equal(productRow.visitorConversionRate, 5 / 70);
assert.deepEqual(productPerformanceCellValues({ ...productRow, lastCapturedAt: null }), [
  "SPU-1",
  "Product on…",
  "Temu US / US",
  "1,000",
  "8%",
  "70",
  "10%",
  "7.14%",
  "—"
], "the visible product table must omit unavailable sales, order, and amount cells");

const summary = calculateTrafficSummary([
  { impressions: 100, clicks: 10, visitors: 8, addToCartUsers: 2, allPaidBuyers: 1 },
  { impressions: 300, clicks: 30, visitors: 32, addToCartUsers: 6, allPaidBuyers: 3 }
]);
assert.equal(summary.impressions, 400);
assert.equal(summary.clickThroughRate, 0.1);
assert.equal(summary.addToCartRate, 0.2);
assert.equal(summary.visitorConversionRate, 0.1);

const missing = calculateTrafficSummary([
  { impressions: 0, clicks: 0, visitors: null, addToCartUsers: null, allPaidBuyers: null }
]);
assert.equal(missing.clickThroughRate, null);
assert.equal(missing.addToCartRate, null);
assert.equal(missing.visitorConversionRate, null);

const html = fs.readFileSync(path.join(__dirname, "../../index.html"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "../../styles.css"), "utf8");
for (const id of [
  "commerceKpiImpressions",
  "commerceKpiClickRate",
  "commerceKpiCartRate",
  "commerceKpiConversionRate"
]) {
  assert.equal(html.includes(`id="${id}"`), false,
    `${id} must not show a misleading cross-product summary before a product is selected`);
}
for (const id of ["commerceSpuInput", "commerceProductTableBody"]) {
  assert.equal(html.includes(`id="${id}"`), true, `${id} must be visible in the dashboard`);
}
assert.equal(html.includes('id="commerceSpuShare"'), true,
  "the import area must expose the team-wide sharing switch");
assert.match(html, /id="commerceSpuShare"[^>]*checked/,
  "the sharing switch must be on by default so an import reaches every user");
assert.match(css, /\.commerce-product-shared\s*\{/,
  "shared and other-owned rows must be marked in the product table");
for (const id of ["commerceTrendDetail", "commerceTrendMetric", "commerceTrendChart", "commerceTrendPrices"]) {
  assert.equal(html.includes(`id="${id}"`), true, `${id} must support the selected product trend`);
}
for (const metric of [
  "impressions", "clickThroughRate", "visitors", "addToCartRate", "visitorConversionRate",
  "paidUnits", "clickOrderConversionRate", "exposureOrderConversionRate", "detailConversionRate"
]) {
  assert.equal(html.includes(`data-commerce-trend-metric="${metric}"`), true,
    `${metric} must be selectable in the trend chart`);
}
for (const days of [7, 30]) {
  assert.equal(html.includes(`data-commerce-trend-days="${days}"`), true,
    `${days}-day trend switching must be available`);
}
assert.equal(html.indexOf("commerceProductTableBody") < html.indexOf("commerceTrendDetail"), true,
  "the product table must remain the primary content before product details");
for (const id of ["commerceKpiPrice", "commerceKpiUnits", "commerceKpiOrders", "commerceKpiAmount"]) {
  assert.equal(html.includes(`id="${id}"`), false,
    `${id} must stay hidden until its data source is connected`);
}
assert.equal(html.includes("流量数据尚未接入"), false);
assert.equal(html.includes("竞品数据尚未接入"), true);

assert.match(css, /body\[data-view="commerce"\]\s+\.main\s*\{[^}]*padding-right:\s*clamp\(18px,\s*1\.5vw,\s*32px\);[^}]*padding-left:\s*clamp\(18px,\s*1\.5vw,\s*32px\);/s,
  "the commerce workspace must use the available widescreen area");
assert.match(css, /\.commerce-heading h2\s*\{[^}]*font-size:\s*clamp\(28px,\s*2vw,\s*34px\);/s,
  "the primary commerce heading must remain comfortably readable");
assert.match(css, /\.commerce-product-table th,\s*\.commerce-product-table td\s*\{[^}]*padding:\s*15px 18px;[^}]*font-size:\s*14px;/s,
  "the primary product table must use larger readable cells");
assert.match(css, /\.commerce-table-scroll\s*\{[^}]*max-height:\s*640px;/s,
  "the primary product table must use more of a large screen vertically");

console.log(JSON.stringify({ ok: true, cases: 33 }, null, 2));
