const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { calculateTrafficSummary } = require("../../commerceDashboard");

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
for (const id of [
  "commerceKpiImpressions",
  "commerceKpiClickRate",
  "commerceKpiCartRate",
  "commerceKpiConversionRate"
]) {
  assert.equal(html.includes(`id="${id}"`), true, `${id} must be visible in the dashboard`);
}
assert.equal(html.includes("流量数据尚未接入"), false);
assert.equal(html.includes("竞品数据尚未接入"), true);

console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
