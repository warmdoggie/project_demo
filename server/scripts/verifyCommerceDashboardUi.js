const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const source = fs.readFileSync(path.join(root, "commerceDashboard.js"), "utf8");
const {
  canTriggerSync,
  createLatestRequestGate,
  formatMetric,
  priceLabel,
  statusCopy
} = require("../../commerceDashboard");

assert.match(html, /data-view="commerce"/, "sidebar must link to the commerce dashboard");
assert.match(html, /id="commerceView"/, "commerce view landmark must exist");
for (const landmark of [
  "commerceStoreFilter",
  "commerceListingFilter",
  "commerceFromFilter",
  "commerceToFilter",
  "commerceSyncStatus",
  "commerceTrendChart",
  "commerceMainImageTimeline"
]) {
  assert.equal(html.includes(`id="${landmark}"`), true, `${landmark} must be present`);
}
for (const label of ["当前供货价", "近 30 天销量", "订单量", "销售额", "主图使用历史"]) {
  assert.equal(html.includes(label), true, `${label} must be visible`);
}
assert.equal(html.includes("公开 OpenAPI 暂不提供曝光、点击、访客、加购和转化数据"), true);
assert.equal(html.includes("测试数据"), true, "fixture mode needs an explicit test-data banner");
assert.equal(html.includes("已在 Temu 后台完成主图更换"), true, "deployment form needs explicit live confirmation");
assert.equal(source.includes("活动价"), false, "Temu supply price must never be labeled as activity price");

assert.equal(formatMetric(null), "—");
assert.equal(formatMetric(0), "0");
assert.equal(statusCopy("permission_missing"), "缺少接口权限");
assert.equal(priceLabel({ metricDefinition: "temu_supply_price" }), "当前供货价");
assert.equal(canTriggerSync({ role: "designer" }), false);
assert.equal(canTriggerSync({ role: "admin" }), true);

const gate = createLatestRequestGate();
const first = gate.next();
const second = gate.next();
assert.equal(gate.isCurrent(first), false, "older filter responses must be suppressed");
assert.equal(gate.isCurrent(second), true);

console.log(JSON.stringify({ ok: true, cases: 20 }, null, 2));
